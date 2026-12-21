import {appServer,refused,result} from './app-mcp.mjs';
import {qualified} from './mcp-calls.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {photoCopyDispatch,photoMcp} from './photocraft-mcp.mjs';
import {catalogHash} from './photocraft-catalog.mjs';
import {photoPath} from '../photocraft/webos/chat-editor.mjs';

const app='photocraft';
const same=(a,b)=>a&&b&&a.link===b.link&&a.window===b.window&&a.path===b.path;
const documentPath=path=>photoPath(path,'.pcraft');
const fail=message=>({result:refused(message)});
function field(schema,value) {
  if(schema.maxItems!==undefined&&value?.length>schema.maxItems)return false;
  if(schema.type==='number'&&!(value>=(schema.minimum??-Infinity)&&value<=(schema.maximum??Infinity)))return false;
}
const input=new Set(['doc_place','doc_replace_smart_object','doc_import_data_sets']);
const multiple=new Set(['doc_export_layers','doc_export_data_sets']);
const mutating=new Set([...input,'command_run','command_batch','ui_menu_invoke','ui_pointer','ui_set']);

async function catalog(signal) {
  const response=await fetch(new URL('photocraft/mcp-tools.json',document.baseURI),
    {signal,credentials:'omit',redirect:'error',mode:'same-origin',cache:'no-cache'});
  if(!response.ok)throw Error('PhotoCraft tools unavailable');
  const bytes=await response.arrayBuffer();
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  signal.throwIfAborted();
  if(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==catalogHash)
    throw Error('PhotoCraft tools changed');
  return JSON.parse(new TextDecoder().decode(bytes));
}

function confirmed(reply,name) {
  if(typeof reply?.isError!=='boolean'||reply.content?.length!==1)throw Error('Incomplete PhotoCraft result');
  const {isError,content:[block]}=reply;
  if(!isError&&['render_preview','ui_screenshot'].includes(name)) {
    if(block?.type!=='image'||block.mimeType!=='image/png'||typeof block.data!=='string'||
       block.data.length>4*1024*1024-1024||!/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(block.data))
      throw Error('Unconfirmed preview');
    return {isError,content:[{type:'image',mimeType:'image/png',data:block.data}]};
  }
  if(block?.type!=='text'||typeof block.text!=='string'||!block.text.trim()||block.text.length>65536)
    throw Error('Unconfirmed response');
  return {isError,content:[{type:'text',text:block.text}]};
}

function server(api,answers,tools) {
  let busy=false,issued;
  const flip=photoCopyDispatch(api);
  function current() {
    const g=api.state().linked;
    if(g?.app!==app||g.sharedView!==true||g.separateCursor||typeof g.link!=='string'||!g.link||
       typeof g.window!=='string'||!/^[1-9]\d*$/.test(g.window)||!Number.isSafeInteger(Number(g.window))||
       g.path!=='Untitled'&&!documentPath('/workspace/'+g.path))return null;
    return {link:g.link,window:g.window,path:g.path==='Untitled'?null:g.path};
  }
  function detached() {
    issued=undefined;
    return {link:null,...fail('No PhotoCraft project is linked. If flip_copy returned a path, width and height, use that verified PNG result. Never replay an unconfirmed write.')};
  }
  function stale() {
    issued=undefined;
    return {link:null,...fail('Check the canvas and Files. Use doc_inspect on the linked image before continuing. Do not replay an unconfirmed edit.')};
  }
  function opened(receipt,path) {
    const g=current();
    if(!g||g.path!==path||receipt?.app!==app||receipt.linked!==true||receipt.window!==g.window||
       (path===null?receipt.path!=null:receipt.path!=='/workspace/'+path)||
       receipt.status!=='Ready'&&!(path&&receipt.status==='Already open. May include unsaved changes.'))
      throw Error('Unconfirmed project');
    issued={...g,inspected:false};
    return {link:g.link,result:result({path:receipt.path??null,linked:true,status:receipt.status})};
  }
  return appServer(tools,async(name,args,link,signal,request)=>{
    if(!request||!Object.isFrozen(request)||request.tool!==qualified(app,name))
      return fail('Use the registered PhotoCraft tool.');
    if(busy)return fail('Wait for the current PhotoCraft operation.');
    const opening=name==='doc_new'||name==='doc_open';
    const reading=name==='doc_inspect';
    const before=current();
    if(opening||name==='flip_copy') {
      if(api.state().linked)return fail('An editor is already linked. Keep it connected.');
      if(link!=null)return stale();
      if(name==='doc_open'&&!documentPath(args.path))return fail('Open the exact /workspace/ path to a .pcraft project.');
      if(name==='doc_new'&&(api.state().documents||api.state().choices||
         (args.width??1920)*(args.height??1080)>4194304||
         args.name!==undefined&&(!args.name.trim()||/[\\/:\p{Cc}\p{Cs}]/u.test(args.name))))
        return fail('Resolve any location choice first. Use a simple name and up to 4194304 pixels.');
    } else {
      if(!before&&link==null&&!api.state().linked)return detached();
      if(!before||!(reading&&link==null)&&(!same(before,issued)||link!==before.link))return stale();
      // A user may have opened a previously modified project. A fresh read
      // follows human input without moving an old instruction to another link.
      if(!reading&&!issued?.inspected)return fail('Inspect this canvas with doc_inspect first.');
      if(name==='doc_close'&&!before.path)return fail('Save the linked project before closing it.');
      if(name==='doc_save'&&!(args.path===undefined?before.path:documentPath(args.path)))
        return fail('Choose a fresh /workspace/ .pcraft path or omit path for an existing file.');
      if(name==='doc_export'&&!photoPath(args.path,'.png'))return fail('Choose a new /workspace/ PNG path.');
      if(input.has(name)&&!photoPath(args.path,name==='doc_import_data_sets'?'.csv':'.png'))
        return fail('Use the exact /workspace/ path to a PNG or CSV in Files.');
      if(name==='doc_place'&&args.scale!==undefined&&args.fit!==undefined)
        return fail('Set fit or scale, never both.');
      if(multiple.has(name)&&!photoPath(args.dir,''))return fail('Use an existing account folder under /workspace/.');
      if(name==='command_run') {
        if(args.id==='file.placeEmbedded') {
          if(!photoPath(args.params?.path,'.png'))return fail('Choose a /workspace/ PNG for Place Embedded.');
        } else if(args.wait===false)return fail('Only file.placeEmbedded supports wait=false.');
      }
      if(name==='command_batch'&&args.steps.some(s=>s.id==='file.placeEmbedded'))
        return fail('Place files individually. A batch cannot load a file.');
      const steps=name==='command_batch'?args.steps:[args];
      if(steps.some(s=>['edit.undo','edit.redo'].includes(s.id))&&
         (name==='command_batch'||!issued?.fresh))
        return fail('History is shared. Only when explicitly asked, inspect again and run a single undo or redo.');
    }

    busy=true;
    try {
      if(name==='flip_copy')return await flip(name,args,link,signal,request);
      if(name==='doc_open')
        return await openSavedDocument(api,answers,args.path,signal,w=>opened(w,documentPath(args.path)));
      if(name==='doc_new') {
        const receipt=await api.newPhotocraft(args,signal,request);
        signal.throwIfAborted();
        return opened(receipt,null);
      }
      if(!same(before,current()))return stale();
      const reply=await api.photocraft(before.link,name,args,signal,request);
      signal.throwIfAborted();
      if(reply?.applied===false||reply?.status==='document-changed')return stale();
      const value=confirmed(reply,name);
      if(name==='doc_close'&&!value.isError) {
        const receipt=JSON.parse(value.content[0].text);
        if(reply.status!=='closed'||receipt?.closed!==true||receipt.path!=='/workspace/'+before.path||api.state().linked)
          return stale();
        issued=undefined;
        return {link:null,result:value};
      }
      if(name==='doc_save'&&!value.isError) {
        const path=args.path===undefined?before.path:documentPath(args.path);
        const receipt=JSON.parse(value.content[0].text);
        if(reply.status!=='saved'||reply.savedPath!==path||receipt?.path!=='/workspace/'+path||
           Object.keys(receipt).length!==1||api.state().linked)return stale();
        issued=undefined;
        return {link:null,result:value};
      }
      if(reply.status!==undefined||!same(before,current())||reading&&value.isError)return stale();
      if(name==='doc_export'&&!value.isError) {
        const receipt=JSON.parse(value.content[0].text);
        if(receipt?.path!==args.path||!Number.isSafeInteger(receipt.bytes)||receipt.bytes<1)return stale();
      }
      if(multiple.has(name)&&!value.isError) {
        const {files,count}=JSON.parse(value.content[0].text);
        if(!Array.isArray(files)||files.length!==count||count<1||count>16||
           new Set(files).size!==count||files.some(file=>!photoPath(file,'.png')||
              file.slice(0,file.lastIndexOf('/'))!==args.dir))return stale();
      }
      if(reading)issued={...before,inspected:true,fresh:true};
      if(mutating.has(name))issued.fresh=false;
      return {result:value,...(reading?{link:before.link}:{})};
    } catch {
      const reply=stale();
      signal.throwIfAborted();
      return reply;
    } finally {busy=false;}
  },field);
}

export async function linkedPhotoMcp(api,answers,lifetime) {
  lifetime.throwIfAborted();
  if(typeof api?.photocraft!=='function')return photoMcp(api);
  if(!api.newPhotocraft||!api.openDocument||!api.flipPhoto||!answers?.take||
     !['files',app].every(id=>api.catalog().some(entry=>entry.id===id)))return [];
  try {
    const tools=await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)]));
    lifetime.throwIfAborted();
    return [{app,tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
