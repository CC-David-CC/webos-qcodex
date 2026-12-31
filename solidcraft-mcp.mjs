import {solidcraftServer,validDesignTitle} from '../solidcraft/webos/chat-editor.mjs';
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
// for shared history. Keep the advertised command names and dispatch in sync.
const noParams=p=>Object.keys(p).length===0;
const commands=new Map([
  ['sketch.create',p=>Object.keys(p).length===1&&['XY','YZ','XZ'].includes(p.plane)],
  ['sketch.rectangle.two_point',p=>Object.keys(p).length===2&&point(p.p0)&&point(p.p1)],
  ['sketch.finish',noParams],
  ['solid.extrude',p=>Object.keys(p).length===1&&distance(p.distance)],
  ['timeline.edit',p=>Object.keys(p).length===2&&Number.isSafeInteger(p.feature)&&p.feature>0&&
    object(p.set)&&Object.keys(p.set).length===1&&distance(p.set['extent.distance'])],
  ['view.front',noParams],
  ['view.isometric',noParams],
]);

function allowed({command,params={}}) {
  return object(params)&&commands.get(command)?.(params)===true;
}

// Start from the verified native definitions. Narrow only arguments the account
// implementation already refuses. Preserve all other rules, including expect,
// inspect variants and measurement limits. The writer still checks every call.
const documentHandle=id=>typeof id==='string'&&/^draft_[a-f0-9]{32}$/.test(id);
function accountTools(tools,documents,revisit) {
  const descriptions={
    new_design:'Create a separate unsaved design. Use {} unless a title was requested. An explicitly requested second design leaves the previous one open. Optional name is a title, never a file path. No file is written. Inspect with inspect_design({}) next.',
    open:'Open one saved .sc file only while disconnected. Then inspect_design({}) and measure({"summary":true}). Never open a second file while linked.',
    save:'Save the linked design. Omit path to update its linked file or use an available title.sc in /workspace/ on first save. A new path is Save As. Every confirmed save ends the link. Check the returned path.',
    execute:'Run one supported WebOS command. Use only distance in mm for solid.extrude. To edit, pass feature and set with extent.distance to timeline.edit. History uses separate tools.',
    undo:'Undo a shared change only if asked. The immediately preceding call must be inspect_design({}). Use {} here.',
    redo:'Redo a shared change only if asked. The immediately preceding call must be inspect_design({}). Use {} here.',
  };
  if(revisit)descriptions.open='Open an exact saved .sc path. From a linked saved design you may switch back to an unchanged .sc file opened or saved in this conversation. Inspect and measure after opening. Never save just to switch.';
  if(documents){
    descriptions.new_design+=' Keep the document_id to return to this unsaved draft in this conversation.';
    descriptions.execute+=' For drafts created here use document.list with {} or document.activate with {"document_id":"ID"}. Only unsaved drafts are listed. Inspect after switching.';
  }
  for(const tool of tools){
    const props=tool.inputSchema.properties;
    if(Object.hasOwn(descriptions,tool.name))tool.description=descriptions[tool.name];
    switch(tool.name){
      case 'new_design':
        props.name.description='Optional design title, up to 240 UTF-8 bytes without folder separators. Omit for Untitled. Save supplies the path.';
        break;
      case 'open':
        delete props.geometry;
        delete props.names;
        delete props.up;
        props.path.description='Exact saved .sc path relative to /workspace/.';
        break;
      case 'save':
        delete props.format;
        props.path.description='A new .sc path relative to /workspace/. Omit for a first save by title or to update the linked file.';
        break;
      case 'execute':
        props.command.description='One of the listed WebOS commands.';
        props.command.enum=Array.from(commands.keys());
        if(documents)props.command.enum.push('document.list','document.activate');
        break;
    }
  }
  return tools;
}

function checked(answer,name,args,before,after) {
  if(answer?.applied===false||answer?.status==='document-changed')return {applied:false};
  if(typeof answer?.isError!=='boolean'||!Array.isArray(answer.content)||!answer.content.length||
     !answer.content.every(c=>c?.type==='text'&&typeof c.text==='string'&&c.text.trim()))
    throw Error('Invalid SolidCraft response');
  const {isError,content}=answer;
  // The app retires its exclusive writer after both Save and Save As.
  if(name==='save'&&!isError){
    const path=args.path??before.path??answer.generatedPath;
    if(!validPath(path)||(!args.path&&!before.path&&path.includes('/')))throw Error('Unconfirmed path');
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
    // The desktop owns session draft labels. They never identify a native
    // writer and cannot reattach a different editor or arbitrary window.
    if(name==='execute'&&typeof api.solidcraftDocuments==='function'&&
       ['document.list','document.activate'].includes(args.command)){
      const activate=args.command==='document.activate',params=args.params??{};
      if(Object.keys(args).some(k=>k!=='command'&&k!=='params')||!object(params)||
         (activate?Object.keys(params).length!==1||!documentHandle(params.document_id):!noParams(params)))
        return {result:refused('Use document.list with {} or document.activate with the exact returned document_id.')};
      if(api.state().linked?(!same(before,issued)||before.link!==link):link!=null)return stale();
      busy=true;
      try{
        const answer=await api.solidcraftDocuments(before?.link??null,args.command,params.document_id,signal,request);
        signal.throwIfAborted();
        const now=current();
        if(activate){
          if(!now||now.path!==null||answer?.document_id!==params.document_id||answer.active_document_id!==params.document_id||
             answer.window!==now.window||answer.link!==now.link)return stale();
          issued={...now,inspected:false};
          return {link:now.link,result:result({document_id:params.document_id,active_document_id:params.document_id})};
        }
        if(before?!same(before,now):api.state().linked)return stale();
        if(!Array.isArray(answer?.documents)||answer.documents.length>256||
           !answer.documents.every(d=>documentHandle(d?.document_id)&&validDesignTitle(d.name)&&d.path===null))return stale();
        const documents=answer.documents.map(({document_id,name})=>({document_id,name,path:null}));
        const ids=new Set(documents.map(d=>d.document_id));
        if(ids.size!==documents.length||(before&&before.path===null?
           !ids.has(answer.active_document_id):answer.active_document_id!==null))return stale();
        return {result:result({documents,active_document_id:answer.active_document_id})};
      }catch{
        signal.throwIfAborted();
        return {result:refused('The draft is no longer available here. Check the current design and the open editors before continuing.')};
      }finally{busy=false;}
    }
    // Switching between saved designs is a separately authorized Files read.
    // A failed transfer leaves the source intact if its identity still matches.
    if(name==='open'&&before?.path&&typeof api.reopenSolidcraft==='function'){
      if(!same(before,issued)||link!==before.link)return stale();
      if(!validPath(args.path)||Object.keys(args).length!==1||args.path===before.path||
         api.state().documents||api.state().choices)
        return {result:refused('Use the exact path of a different saved design from this conversation. Inspect the current design if it is already linked.')};
      busy=true;
      try{
        const receipt=await api.reopenSolidcraft(link,args.path,signal,request);
        signal.throwIfAborted();
        const now=opened(receipt,args.path);
        if(now.link===before.link||now.window===before.window)return stale();
        issued={...now,inspected:false};
        return {link:now.link,result:result({path:now.path})};
      }catch{
        signal.throwIfAborted();
        if(!same(before,current()))return stale();
        return {result:refused('Could not confirm that saved version. The current design is still linked. Check Files and the previously measured results. Do not resave to switch.')};
      }finally{busy=false;}
    }
    const separate=name==='new_design'&&typeof api.newSolidcraftTab==='function'&&
      before&&same(before,issued)&&link===before.link;
    if(opening){
      if(api.state().linked&&!separate)return {result:refused('An editor is already linked. Inspect the design before starting a separate one.')};
      if(link!=null&&!separate)return stale();
      if(name==='open'&&(!validPath(args.path)||Object.keys(args).length!==1))
        return {result:refused('Use only the exact relative .sc account path. For a filename use Files.')};
      if(name==='new_design'&&(api.state().documents||api.state().choices))
        return {result:refused('Resolve any location choice first.')};
      if(name==='new_design'&&Object.hasOwn(args,'name')&&!validDesignTitle(args.name))
        return {result:refused('Use an optional short design title without a path. Supply a filename when saving.')};
    } else {
      if(!before||!(reading&&link==null)&&(!same(before,issued)||link!==before.link))return stale();
      if(name==='execute'&&!allowed(args))
        return {result:refused('Unsupported account command or parameters. Use only the available sketch, extrusion, timeline or view commands.')};
      if((name==='undo'||name==='redo')&&!issued?.inspected)
        return {result:refused('History is shared. Only when explicitly asked, inspect_design before undo or redo.')};
      if(name==='save'&&(Object.hasOwn(args,'format')||
         (Object.hasOwn(args,'path')?!validPath(args.path):!before.path&&typeof api.newSolidcraftTab!=='function')))
        return {result:refused('Supply a relative .sc path or omit it to save to the default location.')};
    }

    // Bind the verified request inside this call. No pending authority, editor
    // identifier or choice ticket is copied into tool arguments or results.
    let openingReply,designId;
    busy=true;
    try {
      const run=solidcraftServer((_,dispatch)=>dispatch,tools,{
        linked:current,
        ...(separate?{async newTab(id,stop,title){
          if(!same(before,current())||id!==before.link)throw Error('Design changed');
          const receipt=await api.newSolidcraftTab(id,stop,request,title);
          const g=opened(receipt,null);
          designId=receipt.documentId;
          if(g.link===before.link||g.window===before.window||receipt.designName!==title)
            throw Error('Unconfirmed new design');
          return {...g,designName:title};
        }}:{}),
        async open(path,stop,title){
          if(path===null){
            const receipt=await api.newSolidcraft(stop,request,title);
            const g=opened(receipt,null);
            designId=receipt.documentId;
            if(title===undefined)return g;
            if(receipt.designName!==title)throw Error('Unconfirmed design title');
            return {...g,designName:title};
          }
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
        if(name==='new_design'&&!reply.result.isError&&typeof api.solidcraftDocuments==='function'){
          if(!documentHandle(designId))return stale();
          reply.result=result({path:null,document_id:designId,...(args.name===undefined?{}:{name:args.name})});
        }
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
    const tools=accountTools(await catalog(AbortSignal.any([lifetime,AbortSignal.timeout(10000)])),typeof api.solidcraftDocuments==='function',typeof api.reopenSolidcraft==='function');
    lifetime.throwIfAborted();
    return [{app:'solidcraft',tools,server:server(api,answers,tools)}];
  } catch {
    lifetime.throwIfAborted();
    return [];
  }
}
