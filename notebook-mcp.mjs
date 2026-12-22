import {notebookMcpTools} from '../notebook/cell-mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

const empty={type:'object',properties:{},required:[],additionalProperties:false};
const tools=[
  {name:'list_windows',description:'List notebook windows in the current workspace before connecting one.',inputSchema:empty},
  {name:'connect_window',description:'Connect a notebook window from the latest listing.',inputSchema:{type:'object',properties:{window:{type:'integer',minimum:1}},required:['window'],additionalProperties:false}},
  ...notebookMcpTools,
];
const actions={list_cells:'list',read_cell:'read',write_cell:'write',insert_cell:'insert',delete_cell:'remove',run_cell:'run',read_output:'output',read_plot:'image'};

export function notebookMcp(api,lifetime) {
  if(!api?.catalog || !api?.directory || !api?.share || !api?.run || !api.catalog().some(app=>app.id==='notebook'&&app.editor))return [];
  let listed=new Set(), issued;
  const current=()=>{
    const g=api.state().linked;
    return g?.app==='notebook'&&typeof g.link==='string'&&g.link&&/^\d+$/.test(g.window)?g:null;
  };
  const server=appServer(tools,async(name,args,link,signal,request)=>{
    if(!request||!Object.isFrozen(request)||request.tool!==qualified('notebook',name))
      return {result:refused('Use the registered Notebook tool.')};
    if(name==='list_windows'){
      const windows=api.directory().filter(row=>row.app==='notebook');
      listed=new Set(windows.filter(row=>!row.busy&&row.access!=='none').map(row=>row.window));
      const g=current();
      issued=g?.link;
      return {link:issued??null,result:result({windows})};
    }
    if(name==='connect_window'){
      if(link!=null||api.state().linked||!listed.has(String(args.window)))
        return {result:refused('List available notebook windows first.')};
      const linked=await api.share(String(args.window),signal);
      signal.throwIfAborted();
      const g=current();
      if(!g||linked?.link!==g.link||g.window!==String(args.window))throw Error('Notebook connection changed');
      issued=g.link;
      return {link:g.link,result:result({window:Number(g.window),connected:true})};
    }
    const g=current();
    if(!g||link!==g.link||issued!==g.link)return {link:null,result:refused('Connect the notebook and list its cells again.')};
    const value=await api.run(g.link,'notebook-cells',{action:actions[name],...args},signal);
    signal.throwIfAborted();
    const after=current();
    if(!after||after.link!==g.link||after.window!==g.window)throw Error('Notebook changed');
    if(name==='read_plot'){
      if(value?.id!==args.id||value?.revision!==args.revision||value?.index!==args.index||
         value?.mimeType!=='image/png'||typeof value?.data!=='string'||value.data.length>3*1024*1024||
         !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.data))throw Error('Invalid notebook plot');
      return {link:after.link,result:{isError:false,content:[
        {type:'image',mimeType:'image/png',data:value.data},
        {type:'text',text:JSON.stringify({id:value.id,revision:value.revision,index:value.index})}
      ]}};
    }
    return {link:after.link,result:result(value)};
  });
  return [{app:'notebook',tools,server}];
}
