import {appWarnings} from './tool-warnings.mjs';
import {appCalls} from './mcp-calls.mjs';
import {commandTimeout} from './app-transport.mjs';

// Standalone stdio callers and the shared browser transport both dispatch
// through the same per-app guest commands.
// The host selects providers before the VM starts. A tool call cannot switch apps.
const stdio = String.raw`
import json, secrets, subprocess, sys, threading

app = sys.argv[1]
lock = threading.Lock()
pending = None
link = None
listing = None

def reply(id, **body):
    print(json.dumps(dict(jsonrpc="2.0", id=id, **body), separators=(",",":")), flush=True)

${commandTimeout}def finish(id, proc, packet, request, timeout):
    global pending, link, listing
    try:
        out, _ = proc.communicate(packet, timeout=timeout)
        if proc.returncode or len(out) > 5*1024*1024:
            raise ValueError
        answer = json.loads(out)
    except Exception:
        proc.kill()
        proc.wait()
        answer = None
    with lock:
        if pending != (id, proc):
            return
        pending = None
        if not isinstance(answer, dict) or answer.get("request") != request or "result" not in answer:
            reply(id, error=dict(code=-32603, message="Unconfirmed. Check the app before continuing."))
            return
        if request is None:
            listing = answer.get("listing")
        if "link" in answer:
            link = answer["link"]
        reply(id, result=answer["result"])

for raw in sys.stdin.buffer:
    id = None
    try:
        msg = json.loads(raw)
        if not isinstance(msg,dict) or msg.get("jsonrpc") != "2.0":
            raise ValueError
        method, id = msg["method"], msg.get("id")
        with lock:
            if method == "notifications/cancelled":
                if pending and pending[0] == msg["params"]["requestId"]:
                    pending[1].kill()
                    pending = None
                continue
            if id is None:
                continue
            if method == "initialize":
                reply(id, result=dict(protocolVersion=msg["params"]["protocolVersion"],
                      capabilities=dict(tools={}), serverInfo=dict(name=app,version="1.0.0")))
            elif method == "ping":
                reply(id, result={})
            elif method in ("tools/list","tools/call"):
                if pending:
                    reply(id, error=dict(code=-32001,message="Wait for the pending operation."))
                    continue
                request = None
                packet = dict(method=method)
                if method == "tools/call":
                    params = msg["params"]
                    request = dict(operation="op_"+secrets.token_hex(16),
                                   tool="mcp__"+app+"__"+params["name"])
                    # The RPC ID stays on this stdio connection. No session,
                    # workspace or other private CLI metadata crosses the pipe.
                    meta = params.get("_meta")
                    if not isinstance(meta,dict) or not isinstance(meta.get("callId"),str):
                        raise ValueError
                    packet.update(params=dict(name=params["name"], arguments=params.get("arguments",{})),
                                  providerCall=meta["callId"],
                                  request=request, listing=listing, link=link)
                data = json.dumps(packet,ensure_ascii=False,separators=(",",":")).encode()+b"\n"
                proc = subprocess.Popen(["/run/kw/bin/"+app+"_mcp"],stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
                pending = (id, proc)
                threading.Thread(target=finish,args=(id,proc,data,request,command_timeout(packet,app)),daemon=True).start()
            else:
                reply(id, error=dict(code=-32601,message="Unknown method"))
    except (ValueError, KeyError, TypeError, OSError):
        reply(id, error=dict(code=-32600,message="Invalid app request"))
with lock:
    if pending:
        pending[1].kill()
`;

const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const encoder=new TextEncoder();
export const refused=message=>({isError:true,content:[{type:'text',text:message}]});
export const result=value=>({content:[{type:'text',text:JSON.stringify(value)}],isError:false});

// Only app assets supply these values. Never generate config from guest input.
// The signed-in desktop owns access. The CLI should not prompt a second time.
function mcpConfig(app,tools,transport) {
  if (!tools.length||tools.length>256||
      !tools.every(t=>t.inputSchema?.type==='object'&&typeof t.description==='string')) throw Error('Invalid app tools');
  const prefix='mcp_servers.'+app;
  // The native client requires a finite per-server timeout. Give editor
  // startup a full day while retaining short per-command limits above.
  const mayLaunchWordCraft=['wordcraft','desktop','files'].includes(app);
  if (transport==='loopback') {
    // A closed URL is replaced at launch in this VM only. The CLI restricts
    // automatic approval to the predeclared names in this server's allowlist.
    return ['['+prefix+']','url = "http://127.0.0.1:1/webos"',
      'bearer_token_env_var = "QCODEX_LOCAL_TOKEN"',
      'startup_timeout_sec = 120','tool_timeout_sec = '+(mayLaunchWordCraft?86400:130),
      'enabled_tools = '+JSON.stringify(tools.map(t=>t.name)),
      'default_tools_approval_mode = "approve"'];
  }
  return ['['+prefix+']','command = "/usr/bin/python3"',
    'args = '+JSON.stringify(['-I','-c',stdio,app]),
    'startup_timeout_sec = 30','tool_timeout_sec = '+(mayLaunchWordCraft?86400:130),
    ...tools.map(t=>'['+prefix+'.tools.'+t.name+']\napproval_mode = "approve"')];
}

function valid(rule,value,field) {
  const extra=field?.(rule,value);
  if(extra===false)return false;
  if (rule.enum&&!rule.enum.includes(value)) return false;
  switch(rule.type) {
    case 'integer':return Number.isSafeInteger(value)&&value>=(rule.minimum??-Infinity)&&value<=(rule.maximum??Infinity);
    case 'number':return Number.isFinite(value);
    case 'boolean':return typeof value==='boolean';
    case 'string':return typeof value==='string'&&value.length>=(rule.minLength??0)&&value.length<=(rule.maxLength??Infinity);
    case 'array':return Array.isArray(value)&&value.length>=(rule.minItems??0)&&
      (!rule.items||value.every(item=>valid(rule.items,item,field)));
    case 'object':return object(value)&&(rule.required??[]).every(key=>Object.hasOwn(value,key))&&
      Object.entries(value).every(([k,v])=>rule.properties&&Object.hasOwn(rule.properties,k)?
        valid(rule.properties[k],v,field):rule.additionalProperties!==false);
    // WordCraft tables and GridCraft ranges can contain empty cells.
    // GridCraft single inputs and filter values cannot be null.
    default:{
      // A pinned app can validate an otherwise unsupported field in its own catalog.
      if(extra===true)return true;
      if(!Array.isArray(rule.type))return false;
      const types=JSON.stringify(rule.type);
      const nullable=types==='["string","number","boolean","null"]';
      if(!nullable&&types!=='["string","number","boolean"]')return false;
      if(!Object.keys(rule).every(k=>k==='type'||!nullable&&k==='description'&&typeof rule[k]==='string'))return false;
      return value===null?nullable:typeof value==='string'||typeof value==='boolean'||Number.isFinite(value);
    }
  }
}

// Only mcpCommand can provide the operation matched by calls.take. Passing a
// request-shaped object directly to a server cannot stand in for that match.
const completedRequest=Symbol();

// Tools are supplied by the app build, never by a list maintained here.
export function appServer(tools,dispatch,field) {
  const byName=new Map(tools.map(t=>[t.name,t]));
  return async (packet,signal,hold)=>{
    signal.throwIfAborted();
    if (packet.method==='tools/list') return {result:{tools}};
    const {name,arguments:args={}}=packet.params;
    const tool=byName.get(name);
    if (!tool||!valid(tool.inputSchema,args,field)||
        Object.keys(args).some(key=>!Object.hasOwn(tool.inputSchema.properties??{},key)))
      return {result:refused('Check the tool name and arguments against tools/list.')};
    // Pending choices belong to this browser dispatch until the reply
    // is handed off. No callback or choice token enters the guest packet.
    try {
      const reply=await dispatch(name,args,packet.link,signal,packet[completedRequest]);
      if(typeof reply?.discard!=='function')return reply;
      const {discard,...data}=reply;
      if(signal.aborted||data.result?.isError)discard();
      else hold?.(discard);
      signal.throwIfAborted();
      return data;
    } catch {
      signal.throwIfAborted();
      return {result:refused('The app did not confirm this request. Stop and check its window. Do not automatically repeat it.')};
    }
  };
}

// One bounded request on the guest command channel per JSON-RPC operation.
// The in-browser terminal, link and request must all outlive the call.
function mcpCommand(app,server,calls,alive,lifetime,answers,warnings) {
  return async ({args,stdin,stdout,signal})=>{
    let active=AbortSignal.any([signal,lifetime]);
    if (active.aborted||!alive()) { calls.interrupt(app);return 1; }
    if (args.length) return 1;
    const reader=stdin.getReader(),writer=stdout.getWriter();
    const readSignal=active;
    let pending;
    const discard=()=>{
      const rollback=pending;
      pending=undefined;
      rollback?.();
    };
    const hold=rollback=>{
      pending=rollback;
      if(active.aborted)discard();
      else active.addEventListener('abort',discard,{once:true});
    };
    const cancel=()=>{
      calls.interrupt(app);
      reader.cancel().catch(()=>{});
    };
    active.addEventListener('abort',cancel,{once:true});
    try {
      const bytes=new Uint8Array(32768);
      let size=0;
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        if (size+value.length>bytes.length) return 1;
        bytes.set(value,size);
        size+=value.length;
      }
      if (active.aborted||!alive()||!size||bytes.indexOf(10)!==size-1) return 1;
      const packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)));
      let reply;
      if (packet?.method==='tools/list') {
        if (Object.keys(packet).length!==1) return 1;
        const listing=calls.list(app);
        reply={listing,...await server({method:packet.method},active)};
      } else {
        if (packet?.method!=='tools/call'||!object(packet.params)||
            Object.keys(packet).some(k=>!['method','params','link','providerCall','listing','request'].includes(k))||
            Object.keys(packet.params).some(k=>!['name','arguments'].includes(k))) return 1;
        active=await calls.take(app,packet,active);
        if (!active||active.aborted||!alive()) return 1;
        const request=Object.freeze({operation:packet.request.operation,tool:packet.request.tool});
        // Only a matching, authenticated command may spend a numbered reply.
        const selection=answers?.selected(request.tool,packet.params.arguments,active,packet.link);
        const answer=selection===false
          ? {result:refused('Selection not confirmed. Ask for the full label or path and stop.')}
          : selection?.result ? selection
          : await server({method:packet.method,params:packet.params,link:packet.link,[completedRequest]:request},active,hold);
        // A newly reviewed cursor must not reach another operation planned
        // in the old response, even when stdio forwards its updated link.
        const {retirePending,...output}=answer;
        if(retirePending===true&&!active.aborted)calls.interrupt(app);
        reply={...output,request};
      }
      const out=encoder.encode(JSON.stringify(reply)+'\n');
      if (out.length>5*1024*1024) return 1;
      for (let i=0;i<out.length;i+=8192) {
        if (active.aborted||!alive()) return 1;
        await writer.write(out.subarray(i,i+8192));
      }
      if(active.aborted||!alive())return 1;
      if(pending&&reply.result?._meta)answers?.offered(packet.providerCall,reply.request.tool,reply.result);
      pending=undefined;
      // Report after delivery. Failure to paint a notice must never turn a
      // completed edit into an error or cause a second attempt.
      if(warnings&&packet.method==='tools/call'){
        try {
          const group=appWarnings(app,reply.result);
          if(group)warnings(group);
        } catch { /* The original result has already reached the tool. */ }
      }
      return 0;
    } catch {return 1;}
    finally {
      active?.removeEventListener('abort',discard);
      discard();
      readSignal.removeEventListener('abort',cancel);
      reader.releaseLock();
      writer.releaseLock();
    }
  };
}

// Registrations come only from trusted application imports. Nothing from a
// model, guest or saved session can add a server or a command here.
export function appConfig(registrations,transport='stdio') {
  return registrations.flatMap(({app,tools})=>mcpConfig(app,tools,transport));
}

export function bindApps(registrations,alive,lifetime,answers,warnings) {
  const commands={};
  lifetime.throwIfAborted();
  const calls=appCalls(registrations,lifetime);
  for (const {app,server} of registrations)
    commands[app+'_mcp']=mcpCommand(app,server,calls,alive,lifetime,answers,warnings);
  return {commands,calls};
}

export function appMcp(registrations,alive,lifetime,answers) {
  return {...bindApps(registrations,alive,lifetime,answers),config:appConfig(registrations)};
}
