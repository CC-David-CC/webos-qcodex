// Match a guest request to a completed call on this terminal's authenticated
// Responses stream. No event, argument, ID or operation is logged or stored.
const appPattern=/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const localPattern=/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;
const callPattern=/^[A-Za-z0-9_.:-]{1,256}$/;
export function qualified(app,name) {
  const key='mcp__'+app+'__'+name;
  if (typeof app!=='string'||!appPattern.test(app)||typeof name!=='string'||!localPattern.test(name)||key.length>64)
    throw Error('Invalid MCP tool name');
  return key;
}

function same(a,b,depth=0) {
  if (a===b) return true;
  if (depth>=32||!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k],depth+1));
}

// Inspect only complete SSE records. Partial argument deltas, prose, a final
// text message, unknown formats and oversized records cannot create a call.
function events(onItem,cancel) {
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='',skip=false,closed=false;
  return chunk=>{
    if (closed) return;
    try { buffer+=decoder.decode(chunk,{stream:true}); }
    catch { closed=true;cancel();return; }
    const records=buffer.split(/\r?\n\r?\n/);
    buffer=records.pop();
    for (const raw of records) {
      if (skip||raw.length>65536) { skip=false;continue; }
      if (!raw.includes('response.')) continue;
      const data=raw.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
      let event;
      try { event=JSON.parse(data); } catch { continue; }
      if (event?.type==='response.output_item.done') onItem(event.item);
      else if (event?.type==='response.completed') { closed=true;return; }
      else if (['response.failed','response.incomplete','error'].includes(event?.type)) {
        closed=true;cancel();return;
      }
    }
    if (buffer.length>65536) { skip=true;buffer=buffer.slice(-3); }
  };
}

export function appCalls(registrations,lifetime) {
  const providers=new Map(),spent=new Set(),operations=new Set();
  let run;
  for (const {app,tools} of registrations) {
    const keys=new Map(tools.map(t=>[t.name,qualified(app,t.name)]));
    if (keys.size!==tools.length||providers.has(app)) throw Error('Duplicate MCP registration');
    providers.set(app,{keys});
  }
  function stop() {
    run?.controller.abort();
    run=undefined;
  }
  function reset() {
    stop();
    for (const provider of providers.values()) provider.listing=undefined;
  }
  lifetime.addEventListener('abort',reset,{once:true});
  function list(app) {
    const provider=providers.get(app);
    provider.listing?.controller.abort();
    provider.listing={id:crypto.randomUUID(),controller:new AbortController()};
    return provider.listing.id;
  }
  // Opening another non-title request retires unused selections. A new
  // tools/list cannot inherit a pending call from another CLI connection.
  function start(tools) {
    stop();
    const controller=new AbortController(),pending=new Map(),offered=new Map();
    run={controller,pending};
    for (const group of tools??[]) {
      if (group?.type!=='namespace'||!Array.isArray(group.tools)) continue;
      for (const [app,provider] of providers) {
        if (group.name!=='mcp__'+app||!provider.listing) continue;
        for (const tool of group.tools)
          if (tool?.type==='function'&&provider.keys.has(tool.name))
            offered.set(provider.keys.get(tool.name),{namespace:group.name,listing:provider.listing});
      }
    }
    const cancel=()=>controller.abort();
    const push=offered.size?events(item=>{
      if (controller.signal.aborted||item?.type!=='function_call'||typeof item.call_id!=='string'||
          !callPattern.test(item.call_id)||typeof item.arguments!=='string'||
          (item.status!==undefined&&item.status!=='completed')) return;
      const {call_id:id,name,namespace}=item;
      if (typeof namespace!=='string'||typeof name!=='string') return;
      const key=namespace+'__'+name;
      const match=offered.get(key);
      if (!match||match.namespace!==namespace||match.listing.controller.signal.aborted) return;
      const {listing}=match;
      if (spent.has(id)||spent.size>=65536) { pending.delete(id);return; }
      let args;
      try { args=JSON.parse(item.arguments); } catch { return; }
      if (!args||Array.isArray(args)||typeof args!=='object') return;
      spent.add(id);
      pending.set(id,{key,args,listing,expires:performance.now()+130000});
    },cancel):()=>{};
    return {push,cancel};
  }
  // A cancellation can arrive before the command has finished reading its
  // frame. Retire any unclaimed calls on this one stdio connection.
  function interrupt(app) {
    const listed=providers.get(app)?.listing;
    if (run) for (const [id,slot] of run.pending)
      if (slot.listing===listed) run.pending.delete(id);
  }
  function take(app,packet,signal) {
    const {request,providerCall,listing,params}=packet;
    const key=providers.get(app)?.keys.get(params?.name);
    const selected=run?.pending.get(providerCall);
    if (!selected||!key||key!==selected.key||listing!==selected.listing.id||
        !request||request.tool!==key||Object.keys(request).length!==2||
        typeof request.operation!=='string'||!/^op_[a-f0-9]{32}$/.test(request.operation)||
        operations.has(request.operation)||performance.now()>=selected.expires||
        !same(selected.args,params.arguments===undefined?{}:params.arguments)) return;
    const active=AbortSignal.any([signal,lifetime,run.controller.signal,selected.listing.controller.signal]);
    if (active.aborted) return;
    run.pending.delete(providerCall);
    operations.add(request.operation);
    return active;
  }
  return {list,start,take,reset,interrupt};
}
