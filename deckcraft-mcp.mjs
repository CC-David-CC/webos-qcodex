import {deckcraftServer} from '../deckcraft/webos/mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

// Generated from the native DeckCraft registry by its own browser build.
const catalogHash='1b9dc26f34c92a5c88dd1aaaee1c5b21c66fe9bdae7685ae6e8e13472dbcd5c5';

async function catalog(signal) {
  const response=await fetch(new URL('deckcraft/mcp-tools.json',document.baseURI),
    {signal,credentials:'omit',redirect:'error',mode:'same-origin',cache:'no-cache'});
  if(!response.ok)throw Error('DeckCraft tools unavailable');
  const bytes=await response.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==catalogHash)
    throw Error('DeckCraft tools changed');
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder().decode(bytes));
}

const validPath=(path,ext='.pptx')=>typeof path==='string'&&path.length<=2048&&
  path.startsWith('/workspace/')&&path.toLowerCase().endsWith(ext)&&path.isWellFormed()&&
  !/[\\\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path)&&
  path.slice(11).split('/').every(part=>part&&part.length<=255&&part.trim()===part&&!part.startsWith('.'));
const same=(a,b)=>a&&b&&a.link===b.link&&a.window===b.window&&a.path===b.path;

// The writer verifies storage and revision. Only the matching receipt or the
// requested rendering crosses the app boundary, never its host binding.
function checkedResult(answer,name,args,before,after) {
  if(answer?.applied===false||answer?.status==='document-changed')return {applied:false};
  if(typeof answer?.isError!=='boolean'||!Array.isArray(answer.content)||!answer.content.length)
    throw Error('Invalid DeckCraft response');
  const {content,isError}=answer;
  const text=block=>block?.type==='text'&&typeof block.text==='string';
  if(answer.status==='saved'&&!isError&&name==='save_presentation'){
    const path=args.path??'/workspace/'+before.path;
    const receipt=content.length===1&&text(content[0])&&JSON.parse(content[0].text);
    if(answer.savedPath!==path.slice(11)||receipt?.saved!==true||receipt.path!==path||
       (before.path===answer.savedPath?!same(before,after):after!==null))throw Error('Unconfirmed save');
    return {...result({saved:true,path}),status:'saved'};
  }
  if(!same(before,after)||answer.status==='saved'||name==='save_presentation'&&!isError)
    throw Error('Unconfirmed presentation');
  if(!isError&&['render_slide','screenshot','export'].includes(name)){
    const info=content.at(-1);
    const {path,slide,width,height}=text(info)&&JSON.parse(info.text);
    if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0)||slide!==args.slide||path!==args.path)
      throw Error('Unconfirmed picture');
    if(name==='export'){
      if(content.length!==1)throw Error('Unconfirmed export');
      return result({width,height,slide,path});
    }
    const image=content[0];
    if(content.length!==2||image?.type!=='image'||image.mimeType!=='image/png'||
       typeof image.data!=='string'||!/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(image.data))
      throw Error('Invalid picture');
    const reply=result({width,height,slide});
    reply.content.unshift({type:'image',mimeType:'image/png',data:image.data});
    return reply;
  }
  if(!content.every(text))throw Error('Unexpected result');
  return {content:content.map(({type,text})=>({type,text})),isError};
}

function server(api,answers,registry) {
  let issued;
  function current(){
    const g=api.state().linked;
    return g?.app==='deckcraft'&&g.separateCursor===true&&typeof g.link==='string'&&g.link&&
      typeof g.window==='string'&&/^[1-9]\d*$/.test(g.window)&&Number.isSafeInteger(Number(g.window))&&
      typeof g.path==='string'&&(g.path==='Untitled'||validPath('/workspace/'+g.path))?
      {app:g.app,window:g.window,link:g.link,path:g.path}:null;
  }
  function stale(){
    issued=undefined;
    return {link:null,result:refused('Check the linked presentation with inspect_document. Read the current slide before editing. Do not repeat an unconfirmed action.')};
  }
  function opened(reply,path){
    const g=current();
    if(!g||reply?.app!=='deckcraft'||reply.linked!==true||reply.window!==g.window||
       (path===null?g.path!=='Untitled'||reply.path!=null:reply.path!==path||'/workspace/'+g.path!==path)||
       reply.status!=='Ready'&&!(path&&reply.status==='Already open. May include unsaved changes.'))return stale();
    issued=g;
    return {link:g.link,result:result({linked:true,path})};
  }

  // The linked editor can also come from Files. Only an authenticated read
  // may acquire it without this server having returned the link first.
  function register(tools,dispatch) {
    return appServer(tools,async(name,args,link,signal,request)=>{
      if(!request||!Object.isFrozen(request)||request.tool!==qualified('deckcraft',name))
        return {result:refused('Use the registered DeckCraft tool.')};
      if(name==='agent_folders')return dispatch(name,args,link,signal,request);
      if(name==='new_presentation'||name==='open_presentation'){
        if(api.state().linked)return {result:refused('An editor is already linked. Keep it connected.')};
        if(link!=null)return stale();
        if(name==='open_presentation'){
          if(!validPath(args.path))return {result:refused('Choose an exact PPTX path under /workspace/.')};
          return openSavedDocument(api,answers,args.path,signal,w=>opened(w,args.path));
        }
        if(api.state().documents||api.state().choices)
          return {result:refused('Resolve the current choice before creating a presentation.')};
        const w=await api.newDeckcraft(signal,request);
        signal.throwIfAborted();
        return opened(w,null);
      }
      const g=current();
      const inspect=name==='inspect_document';
      const acquire=inspect&&link==null;
      if(!g||!acquire&&(!same(issued,g)||link!==g.link))return stale();
      if(name==='save_presentation'&&(args.path===undefined?g.path==='Untitled':!validPath(args.path)))
        return {result:refused('Use a new PPTX path under /workspace/ to save a blank presentation or a copy.')};
      if(name==='export'&&!validPath(args.path,'.png'))
        return {result:refused('Choose a new PNG path under /workspace/.')};
      // Never infer a human edit from a label or an earlier conversation.
      // Consume the last inspected target before the writer checks its revision.
      const editId=issued?.editId;
      issued=g;
      if(name==='undo_human_edit'&&(!editId||editId!==args.editId))
        return {result:refused('Only when asked to undo a human edit, inspect_document and check the latest human edit first.')};
      try {
        const reply=await dispatch(name,args,g.link,signal,request);
        signal.throwIfAborted();
        if(reply.link===null){
          if(name!=='save_presentation'||reply.result.isError)return stale();
          issued=undefined;
        }
        if(inspect){
          if(reply.result.isError||!same(g,current()))return stale();
          const doc=JSON.parse(reply.result.content[0].text);
          if(!doc||typeof doc!=='object'||Array.isArray(doc))return stale();
          const edit=doc.latestHumanEdit;
          if(typeof edit?.editId==='string'&&typeof edit.label==='string')g.editId=edit.editId;
          reply.link=g.link;
        }
        return reply;
      } catch {
        if(signal.aborted&&issued===g)issued=undefined;
        signal.throwIfAborted();
        return stale();
      }
    });
  }
  return deckcraftServer(register,registry,{
    state:()=>({linked:current()}),
    async deckcraft(link,name,args,signal,request){
      const before=current();
      if(!same(issued,before)||link!==before.link)throw Error('Presentation changed');
      const answer=await api.deckcraft(link,name,args,signal,request);
      signal.throwIfAborted();
      const after=current();
      if(!after&&api.state().linked)throw Error('Editor changed');
      return checkedResult(answer,name,args,before,after);
    }
  });
}

export async function deckcraftMcp(api,answers,lifetime) {
  lifetime.throwIfAborted();
  if(!api?.deckcraft||!api.newDeckcraft||!api.openDocument||!answers?.take||
      !api.catalog().some(app=>app.id==='deckcraft'))return [];
  try {
    const tools=await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)]));
    lifetime.throwIfAborted();
    return [{app:'deckcraft',tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
