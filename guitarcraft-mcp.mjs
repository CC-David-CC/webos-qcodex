import {appServer,refused,result} from './app-mcp.mjs';
import {openSavedDocument} from './files-mcp.mjs';
import {qualified} from './mcp-calls.mjs';
import {tools,commands,scorePath,operands} from '../guitarcraft/webos/registry.mjs';

const app='guitarcraft';
const same=(a,b)=>a&&b&&a.window===b.window&&a.link===b.link&&a.path===b.path;

// Keep each receipt inside this one terminal. A tool can address only the
// explicitly linked window, and only a fresh read can reacquire a lost link.
export function guitarcraftMcp(api,answers) {
  if(!api?.guitarcraft||!api.newGuitarcraft||!api.openDocument||!answers?.take||
     !api.catalog().some(entry=>entry.id===app))return [];
  let issued,busy=false;
  function current(){
    const g=api.state().linked;
    if(g?.app!==app||g.sharedView!==true||g.separateCursor||typeof g.link!=='string'||!g.link||
       typeof g.window!=='string'||!/^[1-9]\d*$/.test(g.window)||!Number.isSafeInteger(Number(g.window))||
       typeof g.path!=='string'||!g.path)return null;
    return {window:g.window,link:g.link,path:g.path==='Untitled'?null:g.path};
  }
  const reject=text=>({result:refused(text)});
  function changed(){
    issued=undefined;
    return {link:null,...reject('Check the GuitarCraft window and Files. Read score_info again. Never repeat an unconfirmed write automatically.')};
  }
  const server=appServer(tools,async(name,args,link,signal,request)=>{
    if(!request||!Object.isFrozen(request)||request.tool!==qualified(app,name))
      return reject('Use the registered GuitarCraft tool.');
    if(busy)return reject('Wait for the current GuitarCraft operation.');
    busy=true;
    try {
      const before=current();
      if(name==='list_commands')return {result:result(commands)};
      const blank=name==='new_score';
      if(blank||name==='open_score'){
        if(api.state().linked)return reject('An editor is already linked. Use score_info with @current on a linked GuitarCraft score.');
        if(link!=null)return changed();
        if(blank&&(api.state().documents||api.state().choices))return reject('Resolve the pending location choice first.');
        let path=null;
        if(!blank){
          try{path=scorePath(args.path);}catch{return reject('Give the exact /workspace/ path to a GP, GP3, GP4, GP5, GPX, MUSICXML or MXL file.');}
        }
        const receipt=blank?await api.newGuitarcraft(signal,request):
          await openSavedDocument(api,answers,args.path,signal,outcome=>outcome,app);
        if(!blank&&receipt?.result)return receipt;
        signal.throwIfAborted();
        const now=current();
        if(!now||now.path!==path||receipt?.app!==app||receipt.linked!==true||receipt.window!==now.window||
           (blank?receipt.path!=null:receipt.path!==args.path)||
           receipt.status!=='Ready'&&(blank||receipt.status!=='Already open. May include unsaved changes.'))return changed();
        issued=now;
        return {link:now.link,result:result({status:receipt.status,input:blank?'@current':args.path})};
      }
      const read=name==='score_info';
      if(!before||!(read&&link==null)&&(!same(before,issued)||link!==before.link))return changed();
      let output;
      try{output=operands(name,args,before.path);}catch(error){return reject(error.message);}
      const reply=await api.guitarcraft(before.link,name,args,signal,request);
      signal.throwIfAborted();
      const part=reply?.content?.[0];
      if(reply?.applied===false||typeof reply?.isError!=='boolean'||!Array.isArray(reply.content)||
         reply.content.length!==1||part?.type!=='text'||typeof part.text!=='string'||!part.text.trim())return changed();
      if(reply.isError){
        if(!same(current(),before)||reply.status!==undefined)return changed();
        return reject(part.text);
      }
      const data=JSON.parse(part.text);
      if(!data||typeof data!=='object'||Array.isArray(data))return changed();
      if(!read){
        if(data.path!==args.output||typeof data.sha256!=='string'||!/^[a-f0-9]{64}$/.test(data.sha256)||
           !Number.isSafeInteger(data.bytes)||data.bytes<=0||
           !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,18}$/.test(data.acceptedRevision))
          return changed();
        if(output.format==='gp'&&name!=='convert'){
          if(reply.status!=='saved'||reply.savedPath!==output.path||api.state().linked)return changed();
          issued=undefined;
          return {link:null,result:result({...data,next:'Score saved. Use open_score to continue editing it.'})};
        }
        if(data.linkedScoreUnchanged!==true)return changed();
      }else if(data.input!==(before.path?'/workspace/'+before.path:'@current')||!Array.isArray(data.tracks))return changed();
      if(!same(current(),before)||reply.status!==undefined)return changed();
      issued=before;
      return {link:before.link,result:result(data)};
    } catch {
      signal.throwIfAborted();
      return changed();
    } finally {busy=false;}
  });
  return [{app,tools,server}];
}
