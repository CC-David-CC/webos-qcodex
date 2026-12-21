import {pdfcraftServer} from '../pdfcraft/webos/mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

// Generated from the native PdfCraft registry by its own browser build.
const catalogHash='1097a4c209a1b416ee9e8aa8d000076cf2a9b78b35de4e035cf33d31a086b15d';

async function catalog(signal) {
  const response=await fetch(new URL('pdfcraft/mcp-tools.json',document.baseURI),
    {signal,credentials:'omit',redirect:'error',mode:'same-origin',cache:'no-cache'});
  if(!response.ok)throw Error('PdfCraft tools unavailable');
  const bytes=await response.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==catalogHash)
    throw Error('PdfCraft tools changed');
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder().decode(bytes));
}

const validPath=path=>typeof path==='string'&&path.length<=2048&&
  path.startsWith('/workspace/')&&path.toLowerCase().endsWith('.pdf')&&path.isWellFormed()&&
  !/[\\\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path)&&
  path.slice(11).split('/').every(part=>part&&part.length<=255&&part.trim()===part&&!part.startsWith('.'));
const same=(a,b)=>a&&b&&a.link===b.link&&a.window===b.window&&a.path===b.path;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const pictures=new Set(['page_render','render_preview','model_render','comment_image_preview','ui_screenshot']);

// The native registry has two mixed scalar types and seven properties with
// only a description or an empty schema. Scope these to their exact fields.
// The app still validates each action and its semantics on the linked PDF.
function fieldChecks(tools) {
  const fields=new WeakMap();
  const numberOrString=v=>Number.isFinite(v)||typeof v==='string';
  for(const {name,inputSchema:{properties:p}} of tools){
    if(name==='layer_set')fields.set(p.layer,v=>positive(v)||typeof v==='string');
    if(name==='measure_scale')fields.set(p.distance,numberOrString);
    if(name==='link_add'||name==='link_edit')fields.set(p.zoom,numberOrString);
    if(name==='doc_initial_view')fields.set(p.magnification,numberOrString);
    if(name==='page_transition_set')fields.set(p.direction,v=>[0,90,180,270,315,'none'].includes(v));
    if(name==='form_set_props'){
      for(const key of ['calculate','format','validate'])fields.set(p[key],v=>v==='none'||record(v));
    }
  }
  return (rule,value)=>{
    if(fields.has(rule))return fields.get(rule)(value);
    if(rule.type==='number'&&Number.isFinite(value))
      return value>=(rule.minimum??-Infinity)&&value<=(rule.maximum??Infinity)&&value>(rule.exclusiveMinimum??-Infinity);
    if(rule.type==='array'&&Array.isArray(value)){
      if(value.length>rule.maxItems)return false;
      if(rule.uniqueItems){
        const keys=value.map(item=>record(item)?JSON.stringify(item,Object.keys(item).sort()):item);
        if(new Set(keys).size!==keys.length)return false;
      }
    }
  };
}

function checkedResult(answer,name,args,target){
  if(answer?.applied===false||answer?.status==='document-changed')return {applied:false};
  if(typeof answer?.isError!=='boolean'||!Array.isArray(answer.content))
    throw Error('Invalid PdfCraft result');
  const {content,isError}=answer;
  const picture=content.length===2&&content[0];
  const last=content.at(-1);
  if((!picture&&content.length!==1)||last?.type!=='text'||typeof last.text!=='string')
    throw Error('Invalid PdfCraft content');
  if(picture){
    if(isError||!pictures.has(name)||picture.type!=='image'||picture.mimeType!=='image/png'||
       typeof picture.data!=='string'||picture.data.length>4*1024*1024||!/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(picture.data))
      throw Error('Invalid PdfCraft image');
  }
  const value=isError?null:JSON.parse(last.text);
  if(!isError&&['undo_human_edit','edit_undo','edit_redo'].includes(name)){
    const step=value?.[name==='edit_redo'?'redone':'undone'];
    if(value?.document?.doc!==target.local||typeof step!=='string'||!step.trim()||Object.keys(value).length!==2)
      throw Error('Unconfirmed history step');
  }
  if(!isError&&name==='doc_save_copy'){
    if(answer.status!=='copied'||value?.savedCopy!==true||value.path!==args.path||
       value.doc!==target.local||!positive(value.bytes))throw Error('Unconfirmed PDF copy');
    return result({doc:value.doc,path:value.path,bytes:value.bytes,savedCopy:true});
  }
  if(answer.status!==undefined)throw Error('Unexpected PDF receipt');
  if(!isError&&(name==='doc_list'||name==='doc_open')){
    const rows=value?.documents;
    if(!Array.isArray(rows)||rows.length!==1||!positive(rows[0]?.doc))throw Error('Invalid PDF target');
    if(target.local!==undefined&&target.local!==rows[0].doc)throw Error('PDF target changed');
    target.local=rows[0].doc;
  }
  if(!isError&&name==='doc_inspect'&&value?.document?.doc!==target.local)throw Error('PDF changed');
  const blocks=[{type:'text',text:last.text}];
  if(picture)blocks.unshift({type:'image',mimeType:'image/png',data:picture.data});
  return {content:blocks,isError};
}

function server(api,answers,tools){
  let issued,saved;
  function current(){
    const g=api.state().linked;
    return g?.app==='pdfcraft'&&g.sharedView===true&&!g.separateCursor&&typeof g.link==='string'&&g.link&&
      typeof g.window==='string'&&/^[1-9]\d*$/.test(g.window)&&positive(Number(g.window))&&
      typeof g.path==='string'&&(g.path==='Untitled'||validPath('/workspace/'+g.path))?
      {app:g.app,link:g.link,window:g.window,path:g.path}:null;
  }
  function stale(){
    saved=issued=undefined;
    return {link:null,result:refused('Check the linked PDF with doc_list and doc_inspect. Check Files for any copy. Never repeat an unconfirmed write.')};
  }
  async function send(link,name,args,signal,request){
    const target=issued;
    if(!same(target,current())||target.link!==link)throw Error('PDF changed');
    const answer=await api.pdfcraft(link,name,args,signal,request);
    signal.throwIfAborted();
    if(issued!==target||!same(target,current()))throw Error('PDF changed');
    return checkedResult(answer,name,args,target);
  }

  // A second doc_open is a separate authenticated operation. The host
  // alone can reopen a copy for which it still holds the Files version.
  async function reopen(args,link,signal,request){
    const before=current();
    if(!saved||!same(saved.source,before)||!same(issued,before)||before.link!==link||
       saved.path!==args.path||!validPath(args.path))
      return {result:refused('Keep the linked editor connected. Only its new saved PDF copy can be reopened by exact path.')};
    saved=undefined;
    try {
      const response=await api.pdfcraft(link,'doc_open',args,signal,request);
      signal.throwIfAborted();
      const next=current();
      if(!next||next.link===link||next.window===before.window||'/workspace/'+next.path!==args.path||
         !same(issued,before))return stale();
      const summary=checkedResult(response,'doc_open',args,next);
      if(summary.applied===false||summary.isError||!next.local)return stale();
      issued=next;
      return {link:next.link,result:result({doc:Number(next.window),path:args.path})};
    }catch{
      signal.throwIfAborted();
      return stale();
    }
  }

  // Files already opened and linked this exact revision. Do not run a
  // second launch/share step. The app resolves the summary with the one
  // original doc_open operation, without passing a local document ID out.
  async function opened(w,args,signal,request){
    const g=current();
    if(!g||w?.app!=='pdfcraft'||w.linked!==true||w.window!==g.window||w.path!==args.path||
       '/workspace/'+g.path!==args.path||
       !['Ready','Already open. May include unsaved changes.'].includes(w.status))return stale();
    issued=g;
    try {
      const answer=await send(g.link,'doc_open',args,signal,request);
      signal.throwIfAborted();
      if(answer.isError||!g.local||!same(g,current()))return stale();
      return {link:g.link,result:result({doc:Number(g.window),path:args.path})};
    } catch {
      if(signal.aborted&&issued===g)issued=undefined;
      signal.throwIfAborted();
      return stale();
    }
  }

  // PdfCraft owns the projection of native document and history identifiers.
  // Only the terminal's authenticated writer can issue a linked operation.
  function register(registry,dispatch){
    return appServer(registry,async(name,args,link,signal,request)=>{
      if(!request||!Object.isFrozen(request)||request.tool!==qualified('pdfcraft',name))
        return {result:refused('Use the registered PdfCraft tool.')};
      if(name==='doc_open'){
        if(api.state().linked)return reopen(args,link,signal,request);
        saved=undefined;
        if(link!=null)return stale();
        if(!validPath(args.path))return {result:refused('Choose an exact PDF path under /workspace/.')};
        return openSavedDocument(api,answers,args.path,signal,w=>opened(w,args,signal,request));
      }
      const target=current();
      if(!target&&!api.state().linked&&name==='doc_list'){
        issued=undefined;
        return dispatch(name,args,null,signal,request);
      }
      const acquire=name==='doc_list'&&link==null;
      if(!target||!acquire&&(!same(issued,target)||target.link!==link))return stale();
      if(args.doc!==undefined&&args.doc!==Number(target.window))
        return {result:refused('Use the exact doc number from doc_list.')};
      if(name==='doc_save_copy'&&(!validPath(args.path)||args.path==='/workspace/'+target.path))
        return {result:refused('Choose a new PDF path under /workspace/. The original stays linked.')};

      const editId=issued?.editId;
      if(!acquire)target.local=issued.local;
      issued=target;
      if(name==='undo_human_edit'&&(!editId||args.editId!==editId))
        return {result:refused('Only when explicitly asked to undo a human edit, inspect the latest change with doc_inspect first.')};
      try{
        if(name==='doc_save_copy')saved=undefined;
        const reply=await dispatch(name,args,target.link,signal,request);
        signal.throwIfAborted();
        if(reply.link!==target.link||!same(target,current()))return stale();
        if(name==='doc_save_copy'&&!reply.result.isError){
          const copy=JSON.parse(reply.result.content[0].text);
          if(copy.savedCopy===true&&copy.path===args.path&&copy.doc===Number(target.window))
            saved={source:target,path:args.path};
        }
        if(name==='doc_inspect'&&!reply.result.isError){
          const data=JSON.parse(reply.result.content[0].text);
          const doc=(args.doc===undefined?data.documents[0]:data).document;
          const edit=doc.latestHumanEdit;
          if(doc.doc===Number(target.window)&&typeof edit?.editId==='string'&&typeof edit.label==='string')
            target.editId=edit.editId;
        }
        return reply;
      } catch {
        if(signal.aborted&&issued===target)issued=undefined;
        signal.throwIfAborted();
        return stale();
      }
    },fieldChecks(registry));
  }
  return pdfcraftServer(register,tools,{state:()=>({linked:current()}),pdfcraft:send});
}

export async function pdfcraftMcp(api,answers,lifetime){
  lifetime.throwIfAborted();
  if(!api?.pdfcraft||!api.openDocument||!answers?.take||
      !api.catalog().some(app=>app.id==='pdfcraft'))return [];
  try{
    const tools=await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)]));
    lifetime.throwIfAborted();
    return [{app:'pdfcraft',tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
