import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';
// Native tools/list subset from CADCraft 2877c11c, crates/mcp/src/tools.rs.
// Host restrictions are enforced separately from the original descriptions.
import cadTools from './cadcraft-tools.json' with {type:'json'};
// OpenCADStudio has its own narrow browser commands in web/workspace-tools.json.
// They do not expose the standalone desktop session or generic control protocol.
import studioTools from './opencadstudio-tools.json' with {type:'json'};

const pathOK=path=>typeof path==='string'&&path.isWellFormed()&&/\.dxf$/iu.test(path)&&
  new TextEncoder().encode(path).length<=2048&&!/[\\:%?#*"<>\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069|]/u.test(path)&&
  path.split('/').every(part=>part&&part.length<=255&&part.trim()===part&&!part.startsWith('.'));
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const same=(a,b)=>a&&b&&a.window===b.window&&a.link===b.link&&a.path===b.path;
function geometry({command,params={}}){
  const point=p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e9);
  const n=Object.keys(params).length;
  switch(command){
    case 'rectang':return n===2&&point(params.p1)&&point(params.p2)&&params.p1.every((x,i)=>Math.abs(x-params.p2[i])>=1e-12);
    case 'circle':return n===2&&point(params.center)&&Number.isFinite(params.radius)&&params.radius>0&&params.radius<=1e9;
    case 'line':return n===1&&Array.isArray(params.points)&&params.points.length===2&&params.points.every(point)&&
      params.points[0].some((x,i)=>x!==params.points[1][i]);
    case 'dimlinear':return n===3&&point(params.p1)&&point(params.p2)&&point(params.at)&&params.p1.some((x,i)=>x!==params.p2[i]);
    case 'zoom':return n===1&&params.mode==='extents';
    case 'u':case 'redo':return !n;
    default:return false;
  }
}

export function cadcraftMcp(api,answers) {
  return drawingMcp(api,answers,'cadcraft',cadTools);
}

export function opencadstudioMcp(api,answers) {
  return drawingMcp(api,answers,'opencadstudio',studioTools);
}

// Each server retains its own grant and busy state, even when both
// editors advertise identical short names or show identically named files.
function drawingMcp(api,answers,app,tools) {
  const studio=app==='opencadstudio';
  const create=studio?'newOpencadstudio':'newCadcraft';
  const label=studio?'OpenCADStudio':'CADCraft';
  if(!api?.[app]||!api[create]||!api.openDocument||!answers?.take||
     !api.catalog().some(entry=>entry.id===app))return [];
  let issued,busy=false;
  function current(){
    const g=api.state().linked;
    if(g?.app!==app||g.sharedView!==true||g.separateCursor||typeof g.link!=='string'||!g.link||
       typeof g.window!=='string'||!/^[1-9]\d*$/.test(g.window)||!Number.isSafeInteger(Number(g.window))||
       g.path!=='Untitled'&&!pathOK(g.path))return null;
    return {window:g.window,link:g.link,path:g.path==='Untitled'?null:g.path};
  }
  function changed(message='Check the linked drawing and Files. Inspect the drawing again. Never repeat an uncertain edit or save automatically.'){
    issued=undefined;
    return {link:null,result:refused(message)};
  }
  const server=appServer(tools,async(name,args,link,signal,request)=>{
    const reject=text=>({result:refused(text)});
    if(!request||!Object.isFrozen(request)||request.tool!==qualified(app,name))
      return reject('Use the registered '+label+' tool.');
    if(busy)return reject('Wait for the current '+label+' operation.');
    const before=current(),blank=name==='new_drawing',reading=name==='inspect_drawing';
    busy=true;
    try {
      if(blank||name==='open'){
        if(api.state().linked)return reject('An editor is already linked. Keep it connected.');
        if(link!=null)return changed('The previous '+label+' link ended. No drawing was opened or created. Wait for a new request from the user.');
        const path=blank?null:args.path,metric=args.metric??studio;
        if(blank&&(api.state().documents||api.state().choices))return reject('Resolve the pending location choice first.');
        if(!blank&&!pathOK(path))return reject('Give an exact relative DXF account path. Use Files to resolve a filename.');
        const receipt=blank?await api[create](metric,signal,request):
          await openSavedDocument(api,answers,'/workspace/'+path,signal,outcome=>outcome,app);
        if(!blank&&receipt?.result)return receipt;
        signal.throwIfAborted();
        const now=current();
        if(!now||now.path!==path||receipt?.app!==app||receipt.linked!==true||receipt.window!==now.window||
           (blank?receipt.path!=null:receipt.path!=='/workspace/'+path)||
           receipt.status!=='Ready'&&(blank||receipt.status!=='Already open. May include unsaved changes.'))return changed();
        issued=now;
        return {link:now.link,result:result({status:receipt.status,...(blank?{metric}:{path})})};
      }
      // Only a read may re-acquire a link following a human edit or Files selection.
      if(!before||!(reading&&link==null)&&(!same(before,issued)||link!==before.link))return changed();
      if(reading&&args.limit!==undefined&&args.limit<0)return reject('Use a nonnegative limit. CADCraft shows up to five entities.');
      if(name==='execute'&&!geometry(args))return reject(studio?'Use rectang, circle, zoom extents, u or redo with exact drawing parameters.':'Use rectang, circle, line, dimlinear, zoom extents, u or redo with exact drawing parameters.');
      if(name==='save'&&!pathOK(args.path??before.path))return reject('Use a new relative DXF path for a blank drawing or copy. Omit path to update the linked file.');
      const answer=await api[app](before.link,name,args,signal,request);
      signal.throwIfAborted();
      const part=answer?.content?.[0];
      if(answer?.applied===false||typeof answer?.isError!=='boolean'||!Array.isArray(answer.content)||
         answer.content.length!==1||part?.type!=='text'||typeof part.text!=='string'||!part.text.trim())return changed();
      if(name==='save'&&!answer.isError){
        const path=args.path??before.path;
        const confirmed=JSON.parse(part.text);
        if(answer.status!=='saved'||answer.savedPath!==path||!object(confirmed)||Object.keys(confirmed).length!==1||
           confirmed.path!==path||api.state().linked)return changed();
        issued=undefined;
        return {link:null,result:result({path})};
      }
      if(!same(current(),before)||answer.status!==undefined)return changed();
      if(answer.isError)return reject(part.text);
      const data=JSON.parse(part.text);
      if(!object(data)||typeof data.entityCount!=='number'||!Number.isSafeInteger(data.entityCount)||data.entityCount<0)return changed();
      issued=before;
      return {link:before.link,result:result(data)};
    }catch{
      signal.throwIfAborted();
      return changed();
    }finally{busy=false;}
  });
  return [{app,tools,server}];
}
