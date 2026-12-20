import {appServer,refused,result} from './app-mcp.mjs';
import {photoFailure} from '../files/src/photo-copy.mjs';

const tool = {
  name:'flip_copy',
  description:'Flip a PNG horizontally in a new PhotoCraft project and save a new PNG in the same folder. Name both files explicitly. Use the original /workspace/ path and a separate filename. No overwrites. Only still 8-bit RGB/RGBA, up to 16 MiB and 4 megapixels. Do not retry automatically.',
  inputSchema:{type:'object',properties:{
    file:{type:'string',minLength:1,maxLength:2059,description:'Full /workspace/ path to the original PNG.'},
    output:{type:'string',minLength:5,maxLength:255,description:'New PNG filename, no folder.'}
  },required:['file','output'],additionalProperties:false}
};

export function photoMcp(api) {
  if(typeof api?.flipPhoto!=='function')return [];
  const apps=new Set(api.catalog().map(entry=>entry.id));
  if(!apps.has('photocraft')||!apps.has('files'))return [];
  const tools=[tool];
  const server=appServer(tools,async(name,args,link,signal,request)=>{
    if(link!=null||request?.tool!=='mcp__photocraft__flip_copy'||name!==tool.name)
      return {result:refused('Use a new request for a separate PhotoCraft copy.')};
    try {
      const saved=await api.flipPhoto(args.file,args.output,signal,request);
      signal.throwIfAborted();
      return {result:result(saved)};
    } catch(error) {
      signal.throwIfAborted();
      return {result:refused(photoFailure(error))};
    }
  });
  return [{app:'photocraft',tools,server}];
}

// Narrow an authenticated request. This never creates a command or fills
// in missing model arguments. A named source and separate copy must agree.
export function photoOperands(text) {
  if(typeof text!=='string'||!/\b(?:flip|mirror)\b/iu.test(text)||!/\bpng\b/iu.test(text))return;
  if(text.length>8192||/[\r\n]/u.test(text)||text.match(/\.png\b/igu)?.length!==2||
     text.split('/workspace/').length!==2)return {};
  const ask=text.trim().replace(/^(?:please |(?:can|could|would) you (?:please )?)/iu,'');
  const pair=/^(?:in PhotoCraft,? )?(?:flip|mirror) (horizontally )?(?:a copy of )?("?(?:\/workspace\/)[^"]+?\.png"?) (horizontally )?(?:in PhotoCraft )?(?:(?:and |, )?(?:save|export) (?:it |the (?:result|copy) |a copy )?)?as ("[^"]+?\.png"|[^"/]+?\.png)(?: in PhotoCraft)?[.!?]?$/iu.exec(ask);
  if(!pair||!!pair[1]===!!pair[3]||pair[2].startsWith('"')!==pair[2].endsWith('"')||
     /\b(?:not|instead|never|except|or|don['’]t)\b/iu.test(ask))return {};
  const unquote=name=>name.startsWith('"')?name.slice(1,-1):name;
  const output=unquote(pair[4]);
  return output.includes('/')?{}:{photo:{file:unquote(pair[2]),output}};
}
