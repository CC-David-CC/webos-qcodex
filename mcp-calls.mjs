// Match a guest request to a completed call on this terminal's authenticated
// Responses stream. No event, argument, ID or operation is logged or stored.
const appPattern=/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const localPattern=/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;
const callPattern=/^[A-Za-z0-9_.:-]{1,256}$/;
const confirmationTimeout=5000;
// The provider can echo the full tool menu in each response envelope.
// This matches the guest, bridge and relay stream ceiling. A large response
// never increases the size of a permissible command or its arguments.
const streamLimit=32<<20,callLimit=65536;
const envelopes=new Set(['response.created','response.in_progress','response.completed',
  'response.incomplete','response.failed','response.cancelled']);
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

// An added item can still be provisional. Index the streamed records without
// granting access. Require the same complete call at item.done and completed,
// including any fragments that were visible to the native client.
function events(onProvisional,onConfirmed,cancel) {
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const slots=new Map();
  let part='',lines=[],size=0,received=0,closed=false,responseId;
  const check=ok=>{if (!ok) throw Error('Inconsistent app call');};
  const identity=(a,b,provisional=false)=>['type','id','call_id','name','namespace']
    .every(k=>a[k]===b[k]||provisional&&a[k]===undefined);
  const underway=status=>status===undefined||status==='in_progress'||status==='completed';
  function record(event) {
    const {type,item,output_index:index,response}=event;
    if (type==='response.created') {
      check(!responseId&&typeof response?.id==='string'&&response.id.length);
      responseId=response.id;
    } else if (type==='response.completed') {
      check(response?.status==='completed'&&(!responseId||response.id===responseId)&&Array.isArray(response.output));
      const ids=new Set(),calls=new Set(),accepted=[];
      for (const [i,final] of response.output.entries()) {
        const prior=slots.get(i)?.done;
        if (!prior&&final?.type!=='function_call') continue;
        check(prior&&identity(prior,final)&&prior.arguments===final.arguments&&
          (final.status===undefined||final.status==='completed')&&!ids.has(final.id)&&!calls.has(final.call_id));
        ids.add(final.id);
        calls.add(final.call_id);
        accepted.push(final);
      }
      check(accepted.length===slots.size);
      closed=true;
      for (const call of accepted) onConfirmed(call.call_id);
    } else if (['response.failed','response.incomplete','response.cancelled','error'].includes(type)) {
      closed=true;cancel();
    } else if (type==='response.function_call_arguments.delta'||type==='response.function_call_arguments.done') {
      const slot=slots.get(index);
      check(slot&&!slot.done&&!slot.sealed&&event.item_id===slot.added?.id&&underway(event.status));
      for (const key of ['name','namespace','call_id']) {
        if (event[key]===undefined) continue;
        check(slot.added[key]===undefined||slot.added[key]===event[key]);
        slot.added[key]=event[key];
      }
      if (type.endsWith('.delta')) {
        check(typeof event.delta==='string'&&slot.args.length+event.delta.length<=callLimit);
        slot.args+=event.delta;
      } else {
        check(typeof event.arguments==='string'&&event.arguments.length<=callLimit&&(!slot.args||slot.args===event.arguments));
        slot.args=event.arguments;
        slot.sealed=true;
      }
    } else if (type==='response.output_item.added'||type==='response.output_item.done') {
      if (item?.type!=='function_call') return;
      if (item.arguments!==undefined) check(typeof item.arguments==='string'&&item.arguments.length<=callLimit);
      check(Number.isSafeInteger(index)&&index>=0&&typeof item.id==='string'&&item.id.length);
      const slot=slots.get(index);
      if (type.endsWith('.added')) {
        check(!slot&&underway(item.status)&&(item.arguments===undefined||typeof item.arguments==='string'));
        slots.set(index,{added:item,args:item.arguments??''});
      } else {
        check(typeof item.call_id==='string'&&callPattern.test(item.call_id)&&typeof item.name==='string'&&item.name.length&&
          typeof item.arguments==='string'&&(item.status===undefined||item.status==='completed')&&
          (!slot||!slot.done&&identity(slot.added,item,true)&&(!slot.args&&!slot.sealed||slot.args===item.arguments)));
        slots.set(index,{done:item});
        onProvisional(item);
      }
    }
  }
  return chunk=>{
    if (closed) return;
    try {
      received+=chunk.byteLength;
      check(received<=streamLimit);
      // Scan each chunk once, even when a large data line spans many reads.
      const text=decoder.decode(chunk,{stream:true});
      for (let start=0;start<text.length&&!closed;) {
        const end=text.indexOf('\n',start);
        if (end<0) {
          part+=text.slice(start);
          break;
        }
        const line=(part+text.slice(start,end)).replace(/\r$/,'');
        part='';
        start=end+1;
        if (line) {
          size+=line.length+1;
          if (line.startsWith('event:')||line.startsWith('data:')) lines.push(line);
          continue;
        }
        const fields=lines,length=size;
        lines=[];
        size=0;
        const data=fields.filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
        if (!data) continue;
        const event=JSON.parse(data);
        check(length<=callLimit||envelopes.has(event.type));
        check(fields.every(s=>!s.startsWith('event:')||s.slice(6).trim()===event.type));
        record(event);
      }
    } catch { closed=true;cancel(); }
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
  function start(tools,transport) {
    stop();
    const controller=new AbortController(),pending=new Map(),offered=new Map();
    run={controller,pending,offered,transport};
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
      // Reserve the identity, never dispatch it from output_item.done alone.
      pending.set(id,{key,args,listing,confirmed:false});
    },id=>{
      const slot=pending.get(id);
      if (!slot||controller.signal.aborted||slot.listing.controller.signal.aborted||transport?.aborted) return;
      slot.confirmed=true;
      slot.expires=performance.now()+130000;
      slot.wake?.();
    },cancel):()=>{};
    return {push,cancel};
  }
  // A cancellation can arrive before the command has finished reading its
  // frame. Retire any unclaimed calls on this one stdio connection.
  function interrupt(app) {
    const listed=providers.get(app)?.listing;
    if (!run) return;
    for (const [key,slot] of run.offered)
      if (slot.listing===listed) run.offered.delete(key);
    for (const [id,slot] of run.pending)
      if (slot.listing===listed) {
        run.pending.delete(id);
        slot.wake?.();
      }
  }
  // The guest starts tools/call at output_item.done. A slow final record must
  // neither lose the request nor grant access before the full match. Wait only
  // for the exact item of a live stream, with one claimant and a short limit.
  async function take(app,packet,signal) {
    const {request,providerCall,listing,params}=packet;
    const key=providers.get(app)?.keys.get(params?.name);
    const current=run, selected=current?.pending.get(providerCall);
    if (!selected||!key||key!==selected.key||listing!==selected.listing.id||
        !request||request.tool!==key||Object.keys(request).length!==2||
        typeof request.operation!=='string'||!/^op_[a-f0-9]{32}$/.test(request.operation)||
        operations.has(request.operation)||selected.wake||
        !same(selected.args,params.arguments===undefined?{}:params.arguments)) return;
    const active=AbortSignal.any([signal,lifetime,current.controller.signal,selected.listing.controller.signal]);
    if (active.aborted) return;
    if (!selected.confirmed) {
      if (!current.transport||current.transport.aborted) return;
      const waiting=AbortSignal.any([active,current.transport]);
      const deadline=performance.now()+confirmationTimeout;
      await new Promise(resolve=>{
        const wake=()=>{
          clearTimeout(timer);
          waiting.removeEventListener('abort',wake);
          resolve();
        };
        const timer=setTimeout(wake,confirmationTimeout);
        selected.wake=wake;
        waiting.addEventListener('abort',wake,{once:true});
      });
      if (performance.now()>=deadline||!selected.confirmed) {
        current.pending.delete(providerCall);
        return;
      }
    }
    if (current!==run||active.aborted||current.pending.get(providerCall)!==selected||
        performance.now()>=selected.expires||operations.has(request.operation)) return;
    current.pending.delete(providerCall);
    operations.add(request.operation);
    return active;
  }
  return {list,start,take,reset,interrupt};
}
