import {appServer,refused,result} from './app-mcp.mjs';
import {photoFailure,vectorFailure} from '../files/src/photo-copy.mjs';

import {copyTool as tool} from './photocraft-catalog.mjs';

const vectorTool={
  name:'flip_copy',
  description:'Flip a simple SVG horizontally in a new VectorCraft project. Export a new editable SVG in the original folder. One artboard, 1 to 128 solid rectangles, up to 256 KiB. Ask for missing names. No automatic retries.',
  inputSchema:{type:'object',properties:{
    file:{type:'string',minLength:1,maxLength:2059,description:'Full /workspace/ path to the original SVG.'},
    output:{type:'string',minLength:5,maxLength:255,description:'New SVG filename, no folder.'}
  },required:['file','output'],additionalProperties:false}
};

export const photoMcp=api=>artworkMcp(api,'photocraft',tool,api?.flipPhoto,photoFailure);
export const vectorMcp=api=>artworkMcp(api,'vectorcraft',vectorTool,api?.flipVector,vectorFailure);

function artworkMcp(api,app,descriptor,run,failure) {
  if(typeof run!=='function')return [];
  const apps=new Set(api.catalog().map(entry=>entry.id));
  if(!apps.has(app)||!apps.has('files'))return [];
  const tools=[descriptor];
  const server=appServer(tools,copyDispatch(api,app,descriptor,run,failure));
  return [{app,tools,server}];
}

export const photoCopyDispatch=api=>copyDispatch(api,'photocraft',tool,api.flipPhoto,photoFailure);
function copyDispatch(api,app,descriptor,run,failure){
  return async(name,args,link,signal,request)=>{
    if(link!=null||request?.tool!=='mcp__'+app+'__flip_copy'||name!==descriptor.name)
      return {result:refused('Use a new request for a separate artwork copy.')};
    try {
      const saved=await run.call(api,args.file,args.output,signal,request);
      signal.throwIfAborted();
      return {result:result(saved)};
    } catch(error) {
      signal.throwIfAborted();
      return {result:refused(failure(error))};
    }
  };
}

// Permit instructions about preserving the source, showing the copy and
// reporting its name or dimensions. An unknown clause makes the request
// ambiguous. Never drop arbitrary text following the second filename.
function copyNote(clause) {
  const note=clause.trim().replace(/^please /iu,'');
  if(/^(?:keep|leave) the (?:source|original)(?: file| image| drawing)? (?:unchanged|intact|untouched)$/iu.test(note))return true;
  if(/^(?:do not|don['’]t) (?:change|modify|overwrite|replace) the (?:source|original)(?: file| image| drawing)?$/iu.test(note))return true;
  if(/^(?:keep|leave) the (?:result|copy|new copy|output) open$/iu.test(note))return true;
  const report=note.replace(/^use the editor tools(?: only)? and /iu,'');
  return /^use the editor tools(?: only)?$/iu.test(note)||
    /^(?:report|confirm|tell me) (?:the )?(?:(?:saved |new |output )?(?:name|filename|file name)(?: and (?:the )?(?:image )?dimensions)?|(?:image )?dimensions)$/iu.test(report);
}

function copyRequest(text,extension) {
  let end=extension.index+extension[0].length;
  if(text[end]==='"')end++;
  const tail=text.slice(end);
  const suffix=/^( in (?:PhotoCraft|VectorCraft)| in the (?:same|original) folder)?(?:[.!?]|(?:[.,!] | and )(.+))?$/iu.exec(tail);
  if(!suffix||suffix[2]&&!suffix[2].replace(/[.!?]$/u,'').split(/[.!?] /u).every(copyNote))return;
  const editor=/^ in (?:PhotoCraft|VectorCraft)$/iu.test(suffix[1])?suffix[1]:'';
  return text.slice(0,end)+editor;
}

// Narrow an authenticated request. This never creates a command or fills
// in missing model arguments. A named source and separate copy must agree.
export function photoOperands(text) {
  if(typeof text!=='string'||!/\b(?:flip|mirror)\b/iu.test(text)||!/\.(?:png|svg)\b/iu.test(text))return;
  if(text.length>8192||/[\r\n]/u.test(text)||text.split('/workspace/').length!==2)return {};
  const extensions=[...text.matchAll(/\.(?:png|svg)\b/igu)];
  if(extensions.length!==2)return {};
  const literal=copyRequest(text.trimEnd(),extensions[1]);
  if(!literal)return {};
  const ask=literal.trim().replace(/^(?:please |(?:can|could|would) you (?:please )?)/iu,'')
    .replace(/ horizontally, (?:then )?(?=save |export )/iu,' horizontally and ');
  const pair=/^(?:in (?:PhotoCraft|VectorCraft),? )?(?:flip|mirror) (horizontally )?(?:a copy of )?("?(?:\/workspace\/)[^"]+?\.(?:png|svg)"?) (horizontally )?(?:in (?:PhotoCraft|VectorCraft) )?(?:(?:(?:and |, )?(?:save|export) (?:it |the (?:result|copy) |a copy )?)?as |(?:(?:into|to)|(?:and )?(?:save|export)) a (?:new )?copy (?:named|called) )("[^"]+?\.(?:png|svg)"|[^"/]+?\.(?:png|svg))(?: in (?:PhotoCraft|VectorCraft))?$/iu.exec(ask);
  if(!pair||!!pair[1]===!!pair[3]||pair[2].startsWith('"')!==pair[2].endsWith('"')||
     /\b(?:not|instead|never|except|or|don['’]t)\b/iu.test(ask))return {};
  const unquote=name=>name.startsWith('"')?name.slice(1,-1):name;
  const output=unquote(pair[4]);
  const file=unquote(pair[2]);
  const vector=/\.svg$/iu.test(file);
  if(output.includes('/')||vector!==/\.svg$/iu.test(output)||
     (vector?/\bPhotoCraft\b/iu:/\bVectorCraft\b/iu).test(ask))return {};
  return {[vector?'vector':'photo']:{file,output}};
}
