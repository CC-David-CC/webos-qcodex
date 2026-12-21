import {appServer,refused,result} from './app-mcp.mjs';
import {qualified} from './mcp-calls.mjs';

// Catalog reads use the same authenticated MCP exchange as any other app.
// Keep the complete registry local to this terminal. Never retain a document,
// a link, a provider's command handler or a result from an earlier terminal.
const offset={type:'integer',minimum:0,description:'Start at zero. For the next page use the returned next offset.'};
const app={type:'string',minLength:1,maxLength:58,description:'Exact app ID from app_index.'};
const query={type:'string',maxLength:160,description:'Case-insensitive text in an app, function name or description.'};
const entry=(name,description,properties,required=[])=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}
});
export const catalogTools=[
  entry('app_index','List every launchable WebOS app and registered service, including those with zero tools. Reports counts and next offset. No app is opened.',{offset}),
  entry('find_tools','Search all registered MCP functions across apps, including unloaded ones. Omit query to enumerate. Follow next until complete before claiming full coverage.',
    {app,query,offset,summaries:{type:'boolean',description:'Include a short description for each tool.'}}),
  entry('describe_tool','Read a registered app function and its input schema. Provide its exact fully qualified name. This does not run it.',
    {tool:{type:'string',minLength:1,maxLength:64},offset},['tool']),
  entry('load_apps','Choose complete app tool groups for the current task. Use scope named with apps, all for every callable definition, reference for read-only schemas, or index for a compact read-only directory. Check the next menu for capacity limits. Does not open, edit, or grant access to an app.',
    {scope:{type:'string',enum:['named','all','index','reference']},apps:{type:'array',items:app,minItems:1,maxItems:256,uniqueItems:true}},['scope']),
];
const bytes=new TextEncoder();
const wireSize=value=>bytes.encode(JSON.stringify(value)).length;
const ordered=(a,b)=>a<b?-1:a>b?1:0;
const reply=value=>({result:result(value)});
const fail=message=>({result:refused(message)});
const pageSize=7800;

function page(rows,start,extra={}) {
  if(start>rows.length)return fail('Offset exceeds the number of matches. Start at zero.');
  const items=[];
  let size=0;
  for(let i=start;i<rows.length;i++) {
    const add=wireSize(rows[i])+1;
    if(size+add>pageSize)break;
    items.push(rows[i]);
    size+=add;
  }
  if(!items.length&&start<rows.length)return fail('Catalog row is too large. Request names only.');
  const end=start+items.length,complete=end===rows.length;
  return reply({...extra,total:rows.length,offset:start,items,complete,next:complete?null:end});
}

function describe(definition,offset) {
  if(!offset&&wireSize(definition)<=pageSize)return reply({definition,complete:true,next:null});
  // Keep a large schema lossless. Offsets count code points, never UTF-16 halves.
  const chars=Array.from(JSON.stringify(definition));
  if(offset>=chars.length)return fail('Invalid definition offset. Start at zero.');
  const text=chars.slice(offset,offset+1200).join('');
  const next=Math.min(offset+1200,chars.length);
  return reply({format:'json-fragment',text,offset,complete:next===chars.length,
    next:next===chars.length?null:next});
}

export function catalogMcp(api,providers) {
  if(!api?.catalog)return [];
  const names=new Map(),entries=new Map(),counts=new Map();
  for(const {id,name} of api.catalog()) {
    if(typeof id==='string'&&typeof name==='string')names.set(id,name);
  }
  for(const {app,tools} of [...providers,{app:'catalog',tools:catalogTools}]) {
    if(counts.has(app)||!tools.length||tools.length>256)throw Error('Invalid app registry');
    counts.set(app,tools.length);
    for(const tool of tools) {
      const key=qualified(app,tool.name);
      if(entries.has(key))throw Error('Duplicate catalog entry');
      entries.set(key,{app,tool:structuredClone(tool)});
    }
  }
  if(entries.size-catalogTools.length>32768)throw Error('Too many tools for this catalog');
  const index=Array.from(new Set([...names.keys(),...counts.keys()])).sort(ordered)
    .map(id=>({id,name:names.get(id)??id,launchable:names.has(id),tools:counts.get(id)??0}));
  const rows=Array.from(entries.keys()).sort(ordered).map(key=>{
    const {app,tool}=entries.get(key);
    return {key,app,summary:Array.from(tool.description).slice(0,240).join(''),
      search:[key,names.get(app)??'',tool.description].join('\n').normalize('NFKC').toLowerCase()};
  });
  const server=appServer(catalogTools,async(name,args,link,signal)=>{
    signal.throwIfAborted();
    if(link!=null)return fail('Catalog requests do not use a document link.');
    const start=args.offset??0;
    if(name==='app_index')return page(index,start,{launchable:names.size,providers:counts.size,functions:entries.size});
    if(name==='find_tools') {
      if(args.app&&!names.has(args.app)&&!counts.has(args.app))return fail('Unknown app ID. Check app_index.');
      const text=(args.query??'').normalize('NFKC').trim().toLowerCase();
      const matched=[];
      for(const row of rows) {
        if(args.app&&row.app!==args.app||text&&!row.search.includes(text))continue;
        matched.push(args.summaries?{tool:row.key,summary:row.summary}:row.key);
      }
      return page(matched,start,{searched:entries.size});
    }
    if(name==='describe_tool') {
      const found=entries.get(args.tool);
      return found?describe(found.tool,start):fail('Unknown tool. Use find_tools to get its full name.');
    }
    if(name==='load_apps') {
      if(args.scope==='named') {
        if(!args.apps||new Set(args.apps).size!==args.apps.length||args.apps.some(id=>!counts.has(id)))
          return fail('Choose distinct registered app IDs with tools using app_index.');
      } else if(args.apps!==undefined)return fail('Use apps only with scope named.');
      // This receipt is a presentation preference. The guest can only select
      // from its own tools/list. All normal binding and execution checks apply.
      return reply({catalog_selection:args});
    }
    return fail('Unknown catalog request.');
  });
  return [{app:'catalog',tools:catalogTools,server}];
}
