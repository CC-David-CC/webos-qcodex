// Only an authenticated run may offer the account memory profile. No account
// identifier, backend address or token is accepted from the guest.
import {appServer,refused} from './app-mcp.mjs';

const actions=['find','forget','grep','list','read','remember','search','write'];
const unconfirmed='OpenViking did not confirm the request. Check the saved note before retrying.';
export function openvikingMcp(descriptor,files,run,alive) {
  const tools=descriptor?.tools;
  if(descriptor?.version!==1||!run||!files?.request||typeof alive!=='function'||
     !Array.isArray(tools)||tools.length!==actions.length||
     !tools.every(t=>actions.includes(t?.name)&&typeof t.description==='string'&&
        t.inputSchema?.type==='object'&&t.inputSchema.additionalProperties===false)||
     new Set(tools.map(t=>t.name)).size!==actions.length)return [];
  // JSON Schema and the server count Unicode code points. Only the private
  // validation copy delegates these bounds here. Keep tools/list unchanged.
  const checks=structuredClone(tools), bounds=new Map();
  for(const tool of checks) {
    const fields=[];
    for(const [key,rule] of Object.entries(tool.inputSchema.properties??{})) {
      if(rule.type==='string'&&Number.isSafeInteger(rule.maxLength)) {
        fields.push([key,rule.maxLength]);
        delete rule.maxLength;
      }
    }
    bounds.set(tool.name,fields);
  }
  const validate=appServer(checks,async(name,args,link,signal,request)=>{
    if(link!=null||!alive()||request?.tool!=='mcp__openviking__'+name||
        !/^op_[a-f0-9]{32}$/.test(request?.operation))
      return {result:refused('Use this signed-in terminal to access its saved notes.')};
    signal.throwIfAborted();
    const action=request.operation;
    try {
      const answer=await files.request('openviking',{resource:'qcodex',run,action,tool:name,arguments:args});
      signal.throwIfAborted();
      const result=answer?.result;
      if(!alive()||answer?.action!==action||answer?.tool!==name||
          typeof result?.isError!=='boolean'||result?.content?.length!==1||
          result.content[0]?.type!=='text'||typeof result.content[0].text!=='string')
        return {result:refused(unconfirmed)};
      return {result:{content:[{type:'text',text:result.content[0].text}],isError:result.isError}};
    } catch {
      signal.throwIfAborted();
      return {result:refused(unconfirmed)};
    }
  });
  const server=async(packet,signal,hold)=>{
    signal.throwIfAborted();
    if(packet.method==='tools/list')return {result:{tools}};
    for(const [key,max] of bounds.get(packet.params?.name)??[]) {
      const value=packet.params?.arguments?.[key];
      if(typeof value==='string'&&value.length>max&&
          (value.length>max*2||Array.from(value).length>max))
        return {result:refused('Use up to '+max+' characters for '+key+'.')};
    }
    return validate(packet,signal,hold);
  };
  return [{app:'openviking',tools,server}];
}
