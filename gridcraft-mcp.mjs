import {gridcraftServer} from '../gridcraft/webos/mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

// Generated from the native GridCraft registry by its own browser build.
const catalogHash='51e2ddd8f93ffd339b878df137f46fff661d7eadc0d3eb826c5577d403b31418';

async function catalog(signal) {
  const response=await fetch(new URL('gridcraft/mcp-tools.json',document.baseURI),
    {signal,credentials:'omit',redirect:'error',mode:'same-origin',cache:'no-cache'});
  if(!response.ok)throw Error('GridCraft tools unavailable');
  const bytes=await response.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==catalogHash)
    throw Error('GridCraft tools changed');
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder().decode(bytes));
}

const validPath=(path,ext='.xlsx')=>typeof path==='string'&&path.length<=2059&&
  path.startsWith('/workspace/')&&path.toLowerCase().endsWith(ext)&&path.isWellFormed()&&
  !/[\\\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path)&&
  path.slice(11).split('/').every(part=>part&&part.trim()===part&&!part.startsWith('.'));
const same=(a,b)=>a&&b&&a.link===b.link&&a.window===b.window&&a.path===b.path;

// Only the linked sheet's tool text crosses the channel. Native saves and
// screenshots carry host-only bindings or receipts, never image data.
function checkedResult(answer,name,args,before,after) {
  if(answer?.applied===false||answer?.status==='document-changed')return {applied:false};
  if(typeof answer?.isError!=='boolean'||!Array.isArray(answer.content)||!answer.content.length||
      !answer.content.every(block=>block?.type==='text'&&typeof block.text==='string'))
    throw Error('Invalid GridCraft response');
  const {isError}=answer;
  const content=answer.content.map(({type,text})=>({type,text}));
  if(answer.status==='saved'&&!isError&&name==='save_workbook'){
    const path=args.path??'/workspace/'+before.path;
    const receipt=JSON.parse(content[0].text);
    if(answer.savedPath!==path.slice(11)||receipt?.saved!==true||receipt.path!==path||
       (before.path===answer.savedPath?!same(before,after):after!==null))throw Error('Unconfirmed save');
    return {...result({saved:true,path}),status:'saved'};
  }
  if(!same(before,after)||answer.status==='saved'||name==='save_workbook'&&!isError)
    throw Error('Unconfirmed workbook');
  if(name==='screenshot'&&!isError){
    const {path,width,height}=JSON.parse(content[0].text);
    if(path!==args.path||![width,height].every(n=>Number.isSafeInteger(n)&&n>0))
      throw Error('Unconfirmed screenshot');
    return result({path,width,height});
  }
  return {content,isError};
}

function server(api,answers,registry) {
  let issued;
  function current(){
    const g=api.state().linked;
    return g?.app==='gridcraft'&&g.separateCursor===true&&typeof g.link==='string'&&g.link&&
      typeof g.window==='string'&&/^[1-9]\d*$/.test(g.window)&&Number.isSafeInteger(Number(g.window))&&
      typeof g.path==='string'&&(g.path==='Untitled'||validPath('/workspace/'+g.path))?
      {app:g.app,separateCursor:true,window:g.window,link:g.link,path:g.path}:null;
  }
  function stale(){
    issued=undefined;
    return {link:null,result:refused('Check list_windows and read the linked cells again. Do not repeat an unconfirmed action.')};
  }
  function opened(reply,path){
    const g=current();
    if(!g||reply?.app!=='gridcraft'||reply.linked!==true||reply.window!==g.window||
       (path===null?g.path!=='Untitled'||reply.path!=null:reply.path!==path||'/workspace/'+g.path!==path)||
       reply.status!=='Ready'&&!(path&&reply.status==='Already open. May include unsaved changes.'))return stale();
    issued=g;
    return {link:g.link,result:result({window:Number(g.window),doc:Number(g.window),active:true,path})};
  }

  // GridCraft owns target validation, the linked-window listing and native
  // argument mapping. Route opens through Files and Desktop before dispatch.
  function register(tools,dispatch) {
    return appServer(tools,async(name,args,link,signal,request)=>{
      if(!request||!Object.isFrozen(request)||request.tool!==qualified('gridcraft',name))
        return {result:refused('Use the registered GridCraft tool.')};
      const g=current();
      if(name==='new_workbook'||name==='open_workbook'){
        if(api.state().linked)return {result:refused('An editor is already linked. Keep it connected.')};
        if(link!=null)return stale();
        if(name==='open_workbook'){
          if(!validPath(args.path))return {result:refused('Choose an XLSX under /workspace/.')};
          return openSavedDocument(api,answers,args.path,signal,w=>opened(w,args.path));
        }
        if(api.state().documents||api.state().choices)
          return {result:refused('Resolve the current choice before creating a workbook.')};
        const w=await api.newGridcraft(signal,request);
        signal.throwIfAborted();
        return opened(w,null);
      }
      if(name==='list_windows')issued=g;
      else if(name!=='agent_folders'){
        if(!same(issued,g)||g.link!==link)return stale();
        if(name==='save_workbook'&&(args.path===undefined?g.path==='Untitled':!validPath(args.path)))
          return {result:refused('Use a new XLSX path under /workspace/ to save a blank workbook or a copy.')};
        if(name==='screenshot'&&!validPath(args.path,'.png'))
          return {result:refused('Choose a new PNG path under /workspace/.')};
      }
      // A late reply to a cancelled command cannot retire a newer listing.
      const target=issued;
      try {
        const reply=await dispatch(name,args,link,signal,request);
        signal.throwIfAborted();
        if(reply.link===null)issued=undefined;
        return reply;
      } catch {
        if(signal.aborted&&issued===target)issued=undefined;
        signal.throwIfAborted();
        return stale();
      }
    });
  }
  return gridcraftServer(register,registry,{
    state:()=>({linked:current()}),
    async gridcraft(link,name,args,signal,request){
      const before=current();
      if(!same(issued,before)||link!==before.link)throw Error('Workbook changed');
      // Excel also spells a one-cell read B3:B3. After the full call
      // and window match, use the linked writer's canonical B3 spelling.
      // Preserve multi-cell rectangles, sheet checks and all write arguments.
      if(name==='read_range'&&typeof args.range==='string'){
        const cell=/^([A-Z]{1,3}[1-9][0-9]{0,6}):\1$/.exec(args.range);
        if(cell&&cell[0]===args.range)args={...args,range:cell[1]};
      }
      const answer=await api.gridcraft(link,name,args,signal,request);
      signal.throwIfAborted();
      const after=current();
      if(!after&&api.state().linked)throw Error('Editor changed');
      return checkedResult(answer,name,args,before,after);
    }
  });
}

export async function gridcraftMcp(api,answers,lifetime) {
  lifetime.throwIfAborted();
  if(!api?.gridcraft||!api.newGridcraft||!api.openDocument||!answers?.take||
      !api.catalog().some(app=>app.id==='gridcraft'))return [];
  try {
    const tools=await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)]));
    lifetime.throwIfAborted();
    return [{app:'gridcraft',tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
