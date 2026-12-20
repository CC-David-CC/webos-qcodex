import {appServer,refused,result} from './app-mcp.mjs';

// An older Desktop exposes no window management provider. It retains its
// shell commands. Never manufacture an ID or infer a target from focus.
export function desktopMcp(api) {
  if (!api?.windowCommands || !api?.manageWindow) return [];
  const tools=api.windowCommands.map(({id,description,parameters})=>
    ({name:id,description,inputSchema:parameters}));
  const server=appServer(tools,async (name,args,link,signal)=>{
    if (link!=null) return {result:refused('List windows and use the exact target from that list.')};
    const reply=await api.manageWindow(name,args,signal);
    signal.throwIfAborted();
    return {result:reply?.error?refused(reply.error):result(reply)};
  });
  return [{app:'desktop',tools,server}];
}
