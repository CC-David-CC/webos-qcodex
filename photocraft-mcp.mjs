import {appServer,refused,result} from './app-mcp.mjs';
import {photoFailure,vectorFailure} from '../files/src/photo-copy.mjs';

const tool = {
  name:'flip_copy',
  description:'Flip a PNG horizontally in a new PhotoCraft project and save a new PNG in the same folder. Name both files explicitly. Use the original /workspace/ path and a separate filename. No overwrites. Only still 8-bit RGB/RGBA, up to 16 MiB and 4 megapixels. Do not retry automatically.',
  inputSchema:{type:'object',properties:{
    file:{type:'string',minLength:1,maxLength:2059,description:'Full /workspace/ path to the original PNG.'},
    output:{type:'string',minLength:5,maxLength:255,description:'New PNG filename, no folder.'}
  },required:['file','output'],additionalProperties:false}
};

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
  const server=appServer(tools,async(name,args,link,signal,request)=>{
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
  });
  return [{app,tools,server}];
}

// Narrow an authenticated request. This never creates a command or fills
// in missing model arguments. A named source and separate copy must agree.
export function photoOperands(text) {
  if(typeof text!=='string'||!/\b(?:flip|mirror)\b/iu.test(text)||!/\.(?:png|svg)\b/iu.test(text))return;
  if(text.length>8192||/[\r\n]/u.test(text)||text.match(/\.(?:png|svg)\b/igu)?.length!==2||
     text.split('/workspace/').length!==2)return {};
  const ask=text.trim().replace(/^(?:please |(?:can|could|would) you (?:please )?)/iu,'')
    .replace(/(?:[.,] | and )(?:leave|keep) the original (?:unchanged|intact|untouched)[.!]?$/iu,'')
    .replace(/ horizontally, (?:then )?(?=save |export )/iu,' horizontally and ');
  const pair=/^(?:in (?:PhotoCraft|VectorCraft),? )?(?:flip|mirror) (horizontally )?(?:a copy of )?("?(?:\/workspace\/)[^"]+?\.(?:png|svg)"?) (horizontally )?(?:in (?:PhotoCraft|VectorCraft) )?(?:(?:and |, )?(?:save|export) (?:it |the (?:result|copy) |a copy )?)?as ("[^"]+?\.(?:png|svg)"|[^"/]+?\.(?:png|svg))(?: in (?:PhotoCraft|VectorCraft))?[.!?]?$/iu.exec(ask);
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
