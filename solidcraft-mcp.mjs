import {solidcraftServer} from '../solidcraft/webos/chat-editor.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

// The account build filters whole native tool definitions. Its native schemas
// also describe standalone operations that the account frame cannot perform.
const catalogHash='78e7e80c2b9ec8fb28f774b4e620437104fd487ba3dcaa1656b6d351eb07cf1d';

async function catalog(signal) {
  const response=await fetch(new URL('solidcraft/mcp-tools.json',document.baseURI),
    {signal,credentials:'omit',redirect:'error',mode:'same-origin',cache:'no-cache'});
  if(!response.ok)throw Error('SolidCraft tools unavailable');
  const bytes=await response.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==catalogHash)
    throw Error('SolidCraft tools changed');
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder().decode(bytes));
}

const validPath=path=>typeof path==='string'&&path.toLowerCase().endsWith('.sc')&&
  path.isWellFormed()&&new TextEncoder().encode(path).length<=2048&&
  !/[\\:\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path)&&
  path.split('/').every(part=>part&&part.length<=255&&part.trim()===part&&!part.startsWith('.'));
const same=(a,b)=>a&&b&&a.link===b.link&&a.window===b.window&&a.path===b.path;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const distance=d=>Number.isFinite(d)&&d>0&&d<=1e6;
const point=p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e9);

// Mirror the account backend's command subset. Use only the dedicated tools
// for shared history. Never map an arbitrary command to a desktop action.
function allowed({command,params={}}) {
  const n=Object.keys(params).length;
  switch(command){
    case 'sketch.create':return n===1&&['XY','YZ','XZ'].includes(params.plane);
    case 'sketch.rectangle.two_point':return n===2&&point(params.p0)&&point(params.p1);
    case 'sketch.finish':case 'view.front':case 'view.isometric':return n===0;
    case 'solid.extrude':return n===1&&distance(params.distance);
    case 'timeline.edit':return n===2&&Number.isSafeInteger(params.feature)&&params.feature>0&&
      object(params.set)&&Object.keys(params.set).length===1&&distance(params.set['extent.distance']);
    default:return false;
  }
}

function checked(answer,name,args,before,after) {
  if(answer?.applied===false||answer?.status==='document-changed')return {applied:false};
  if(typeof answer?.isError!=='boolean'||!Array.isArray(answer.content)||!answer.content.length||
     !answer.content.every(c=>c?.type==='text'&&typeof c.text==='string'&&c.text.trim()))
    throw Error('Invalid SolidCraft response');
  const {isError,content}=answer;
  // The app retires its exclusive writer after both Save and Save As.
  if(name==='save'&&!isError){
    const path=args.path??before.path;
    const receipt=content.length===1&&JSON.parse(content[0].text);
    if(answer.status!=='saved'||answer.savedPath!==path||receipt?.path!==path||
       Object.keys(receipt).length!==1||after!==null)throw Error('Unconfirmed save');
    return {...result({path}),status:'saved'};
  }
  if(answer.status!==undefined||!same(before,after))throw Error('Design changed');
  return {isError,content:content.map(({type,text})=>({type,text}))};
}

function server(api,answers,tools) {
  let issued,busy=false;
  const inspect=tools.find(t=>t.name==='inspect_design').inputSchema.properties;
  const variants=new Map([[inspect.bodies,'names'],[inspect.joints,'summary'],[inspect.timeline,'summary']]);
  function field(rule,value) {
    if(variants.has(rule))return typeof value==='boolean'||variants.get(rule)===value;
    if(rule.maxItems!==undefined&&value?.length>rule.maxItems)return false;
  }
  function current(){
    const g=api.state().linked;
    if(g?.app!=='solidcraft'||g.sharedView!==true||g.separateCursor||
       typeof g.link!=='string'||!g.link||typeof g.window!=='string'||!/^[1-9]\d*$/.test(g.window)||
       !Number.isSafeInteger(Number(g.window))||g.path!=='Untitled'&&!validPath(g.path))return null;
    return {app:g.app,link:g.link,window:g.window,path:g.path==='Untitled'?null:g.path};
  }
  function stale(){
    issued=undefined;
    return {link:null,result:refused('Check the linked design and Files. Inspect the current design before continuing. Do not repeat an unconfirmed action.')};
  }
  function opened(reply,path){
    const g=current();
    if(!g||g.path!==path||reply?.app!=='solidcraft'||reply.linked!==true||reply.window!==g.window||
       (path===null?reply.path!=null:reply.path!=='/workspace/'+path)||
       reply.status!=='Ready'&&!(path&&reply.status==='Already open. May include unsaved changes.'))
      throw Error('Unconfirmed design');
    return g;
  }
  return appServer(tools,async(name,args,link,signal,request)=>{
    if(!request||!Object.isFrozen(request)||request.tool!==qualified('solidcraft',name))
      return {result:refused('Use the registered SolidCraft tool.')};
    if(busy)return {result:refused('Wait for the current SolidCraft action.')};
    const opening=name==='open'||name==='new_design';
    const reading=name==='inspect_design';
    const before=current();
    if(opening){
      if(api.state().linked)return {result:refused('An editor is already linked. Keep it connected.')};
      if(link!=null)return stale();
      if(name==='open'&&(!validPath(args.path)||Object.keys(args).length!==1))
        return {result:refused('Use only the exact relative .sc account path. For a filename use Files.')};
      if(name==='new_design'&&(Object.keys(args).length||api.state().documents||api.state().choices))
        return {result:refused('Resolve any location choice first. A new design takes no arguments.')};
    } else {
      if(!before||!(reading&&link==null)&&(!same(before,issued)||link!==before.link))return stale();
      if(name==='execute'&&!allowed(args))
        return {result:refused('Unsupported account command or parameters. Use only the available sketch, extrusion, timeline or view commands.')};
      if((name==='undo'||name==='redo')&&!issued?.inspected)
        return {result:refused('History is shared. Only when explicitly asked, inspect_design before undo or redo.')};
      if(name==='save'&&(Object.hasOwn(args,'format')||!validPath(args.path??before.path)))
        return {result:refused('Supply only a relative .sc path for a new file or copy. Omit it to save the linked file.')};
    }

    // Bind the verified request inside this call. No pending authority, editor
    // identifier or choice ticket is copied into tool arguments or results.
    let openingReply;
    busy=true;
    try {
      const run=solidcraftServer((_,dispatch)=>dispatch,tools,{
        linked:current,
        async open(path,stop){
          if(path===null)return opened(await api.newSolidcraft(stop,request),null);
          openingReply=await openSavedDocument(api,answers,'/workspace/'+path,stop,w=>opened(w,path));
          return openingReply;
        },
        async call(id,tool,input,stop){
          if(!same(before,current())||id!==before.link)throw Error('Design changed');
          const answer=await api.solidcraft(id,tool,input,stop,request);
          stop.throwIfAborted();
          if(name==='save'&&!answer?.isError&&api.state().linked)throw Error('Writer is still linked');
          return checked(answer,name,args,before,current());
        }
      });
      const reply=await run(name,args,before?.link??null,signal);
      signal.throwIfAborted();
      if(openingReply?.result)return openingReply;
      if(reply.link===null){
        if(name!=='save'||reply.result.isError)return stale();
        issued=undefined;
      } else {
        const g=current();
        if(!g||(opening?g.link!==reply.link:!same(before,g)))return stale();
        if(reading&&reply.result.isError)return stale();
        issued={...g,inspected:reading};
        if(reading)reply.link=g.link;
      }
      return reply;
    } catch {
      openingReply?.discard?.();
      const reply=stale();
      signal.throwIfAborted();
      return reply;
    } finally {busy=false;}
  },field);
}

export async function solidcraftMcp(api,answers,lifetime) {
  lifetime.throwIfAborted();
  if(!api?.solidcraft||!api.newSolidcraft||!api.openDocument||!answers?.take||
     !api.catalog().some(app=>app.id==='solidcraft'))return [];
  try {
    const tools=await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)]));
    lifetime.throwIfAborted();
    return [{app:'solidcraft',tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
