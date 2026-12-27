import {notebookMcpTools} from '../notebook/cell-mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

const empty={type:'object',properties:{},required:[],additionalProperties:false};
const tools=[
  {name:'list_windows',description:'List notebook windows in the current workspace before connecting one.',inputSchema:empty},
  {name:'connect_window',description:'Connect a notebook window from the latest listing.',inputSchema:{type:'object',properties:{window:{type:'integer',minimum:1}},required:['window'],additionalProperties:false}},
  ...notebookMcpTools,
];
const actions={list_cells:'list',read_cell:'read',write_cell:'write',insert_cell:'insert',delete_cell:'remove',run_cell:'run',read_output:'output',read_plot:'image',run_all:'all',save_copy:'copy'};

export function notebookMcp(api,lifetime) {
  if(!api?.catalog || !api?.directory || !api?.share || !api?.run || !api.catalog().some(app=>app.id==='notebook'&&app.editor))return [];
  let listed=new Set(), issued, snapshot, selected;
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
      if(issued!==g?.link)snapshot=selected=null;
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
      snapshot=selected=null;
      issued=g.link;
      return {link:g.link,result:result({window:Number(g.window),connected:true})};
    }
    const g=current();
    if(!g||link!==g.link||issued!==g.link)return {link:null,result:refused('Connect the notebook and list its cells again.')};
    const action=actions[name], position=args.position;
    const native={action,...args};
    if(action!=='list'){
      if(!snapshot||snapshot.link!==link)return {link,result:refused('Call list_cells first.')};
      native.revision=snapshot.revision;
      if(action==='insert') native.type??='code';
      else if(position!==undefined){
        const id=snapshot.ids[position-1];
        if(!id)return {link,result:refused('No such position. List cells again.')};
        if(['write','remove'].includes(action)&&selected!==id)
          return {link,result:refused('Wrong target. Call read_cell with position '+position+' immediately before editing it.')};
        native.id=id;
        if(action!=='write')delete native.position;
      }
    }
    selected=null;
    const value=await api.run(g.link,'notebook-cells',native,signal);
    signal.throwIfAborted();
    const after=current();
    if(!after||after.link!==g.link||after.window!==g.window)throw Error('Notebook changed');
    if(action==='list'){
      snapshot={link,revision:value.revision,ids:value.cells.map(c=>c.id)};
    }else if(action==='read'){
      if(value.id!==native.id||value.revision!==native.revision||value.position!==position)
        throw Error('Cell changed. List cells again.');
      selected=value.id;
    }else if(['write','insert','remove'].includes(action)){
      if(!value.revision||!value.id)throw Error('Edit not verified. List cells again.');
      snapshot.revision=value.revision;
      if(action==='insert')snapshot.ids.splice(position-1,0,value.id);
      if(action==='remove')snapshot.ids.splice(position-1,1);
    }
    if(name==='read_plot'){
      if(value?.id!==native.id||value?.revision!==native.revision||value?.index!==args.index||
         value?.mimeType!=='image/png'||typeof value?.data!=='string'||value.data.length>3*1024*1024||
         !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.data))throw Error('Invalid notebook plot');
      return {link:after.link,result:{isError:false,content:[
        {type:'image',mimeType:'image/png',data:value.data},
        {type:'text',text:JSON.stringify({id:value.id,revision:value.revision,index:value.index})}
      ]}};
    }
    if(action==='list')return {link:after.link,result:result({cells:value.cells.map(({id,...rest})=>rest)})};
    const {id,revision,...data}=value;
    return {link:after.link,result:result(position?{position,...data}:data)};
  });
  return [{app:'notebook',tools,server}];
}
