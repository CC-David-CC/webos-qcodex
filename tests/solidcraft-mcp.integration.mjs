import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createSolidCraftEditor} from '../../solidcraft/webos/chat-editor.mjs';
import {solidcraftMcp} from '../solidcraft-mcp.mjs';
import {appMcp,result,refused} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell,desktopRequest} from '../desktop.mjs';
import {fileAnswers,filesMcp} from '../files-mcp.mjs';
import {appsPanel} from '../apps-panel.mjs';
import {desktopMcp} from '../desktop-mcp.mjs';
import {weatherMcp} from '../weather-mcp.mjs';
import {wordcraftMcp} from '../wordcraft-mcp.mjs';
import {gridcraftMcp} from '../gridcraft-mcp.mjs';
import {deckcraftMcp} from '../deckcraft-mcp.mjs';
import {pdfcraftMcp} from '../pdfcraft-mcp.mjs';

// Set <APP>_MCP_CATALOG to the exact mcp-tools.json served by WebOS for each
// editor. For SolidCraft this is the relay's signed, unversioned account catalog.
// Synthetic Responses, guest packets, Files and frame. No account or network.
const editors={solidcraft:solidcraftMcp,pdfcraft:pdfcraftMcp,deckcraft:deckcraftMcp,
  gridcraft:gridcraftMcp,wordcraft:wordcraftMcp};
const bytes=Object.fromEntries(Object.keys(editors).map(app=>
  [app,readFileSync(process.env[app.toUpperCase()+'_MCP_CATALOG'])]));
// Optional 0.179 ARM64 projection of the native namespace bound to this catalog.
const native=process.env.SOLIDCRAFT_MCP_NAMESPACE&&JSON.parse(readFileSync(process.env.SOLIDCRAFT_MCP_NAMESPACE));
const source='Documents/Plate.sc',copy='Documents/Copy.sc';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const analysis=JSON.parse(readFileSync(new URL('../../solidcraft/webos/account-commands.json',import.meta.url)));
const data=answer=>JSON.parse(answer.content[0].text);
const tool=(id,properties={})=>({id,description:id,parameters:{type:'object',properties}});
function message(body,signal=new AbortController().signal){
  const writes=[];
  return {args:[],signal,writes,stdin:new ReadableStream({start(controller){
    controller.enqueue(Buffer.from(JSON.stringify(body)+'\n'));controller.close();
  }}),stdout:new WritableStream({write(chunk){writes.push(chunk);}})};
}
function assets(t,reply){
  globalThis.document={baseURI:'https://desktop.invalid/viewer/'};
  t.after(()=>{delete globalThis.document;});
  return t.mock.method(globalThis,'fetch',reply);
}

async function fixture(t,{drafts=false}={}){
  const lifetime=new AbortController(),{signal}=lifetime;
  t.after(()=>lifetime.abort());
  const send=assets(t,async url=>new Response(bytes[url.pathname.split('/')[2]]));
  const state={linked:null},opens=[],writes=[],auth=[];
  function attach(path=null){
    state.linked={app:'solidcraft',link:randomUUID(),window:'9',path:path??'Untitled',sharedView:true};
    return {app:'solidcraft',window:'9',linked:true,status:'Ready',...(path?{path:'/workspace/'+path}:{})};
  }
  const api={state:()=>state,catalog:()=>['weather','files',...Object.keys(editors)].map(id=>({id})),
    windowCommands:[tool('list_windows')],manageWindow:async()=>({windows:[]}),
    weather(){},wordcraft(){},newWordcraft(){},gridcraft(){},newGridcraft(){},
    deckcraft(){},newDeckcraft(){},pdfcraft(){},
    newSolidcraft:async(signal,request)=>{opens.push({signal,request});return attach();},
    openDocument:async path=>{opens.push(path);return attach(path.slice(11));},
    dismissDocuments:()=>{state.documents=null;},
    solidcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      return {...result({name}),private:'never sent'};
    }};
  if(drafts)api.solidcraftDocuments=async()=>{throw Error('No linked drafts')};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=(await Promise.all(Object.values(editors).map(register=>register(api,answers,signal)))).flat();
  assert.equal(providers.length,5);
  const [url,opts]=send.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/viewer/solidcraft/mcp-tools.json');
  assert.deepEqual([opts.credentials,opts.redirect,opts.mode],['omit','error','same-origin']);
  const guest=appMcp([...providers,...desktopMcp(api),...filesMcp(api,tool('open_document',{file:{type:'string'}}),answers),
    ...weatherMcp(api,tool('forecast',{city:{type:'string'}}))],()=>true,signal);
  const invoke=async(body,stop,app='solidcraft')=>{
    const io=message(body,stop),code=await guest.commands[app+'_mcp'](io);
    if(code){assert.equal(io.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(io.writes).toString());
  };
  const listings={},tools=[];
  for(const app of [...Object.keys(editors),'desktop','files','weather']){
    const listed=listings[app]=await invoke({method:'tools/list'},signal,app);
    tools.push({type:'namespace',name:'mcp__'+app,tools:listed.result.tools.map(t=>
      ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))});
  }
  if(native){
    // The CLI drops maxItems and materializes properties on free objects.
    // The browser still enforces the original bounding-box lengths.
    const projected=structuredClone(tools[0].tools);
    const execute=projected.find(t=>t.name==='execute').parameters.properties;
    const bbox=execute.expect.properties.bbox.properties;
    delete bbox.min.maxItems;
    delete bbox.max.maxItems;
    execute.params.properties={};
    projected.find(t=>t.name==='measure').parameters.properties.items.items.properties={};
    for(const tool of projected)tool.strict=false;
    assert.deepEqual(native,{...tools[0],description:'Tools in the mcp__solidcraft namespace.',
      tools:projected.sort((a,b)=>a.name<b.name?-1:1)});
    tools[0]=native;
  }
  let response;
  const run=randomUUID(),thread=randomUUID(),links={};
  const relay=webosCommand({run,lifetime:signal,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},bill(){},files:{async request(op,data){auth.push([op,data]);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},{app='solidcraft',final,status=200,text='Fixture'}={}){
    const id=randomUUID(),call_id='call_'+id,operation='op_'+id.replaceAll('-',''),namespace='mcp__'+app;
    const item={type:'function_call',id:'fc_'+id,namespace,name,call_id,arguments:JSON.stringify(args)};
    const events=[{type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{status:'completed',output:[{...item,...final}]}}];
    response=new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {status,headers:{'content-type':'text/event-stream'}});
    const body={v:1,thread,turn:randomUUID(),requestId:randomUUID(),
      body:{model:MODEL,input:[{type:'message',id:randomUUID(),role:'user',
        content:[{type:'input_text',text}]}],stream:true,store:false,tools}};
    assert.equal(await relay(message(body)),0);
    assert.equal(auth.at(-1)[0],'authorize');
    assert.equal(auth.at(-1)[1].digest,hash(JSON.stringify(body)+'\n'));
    return {method:'tools/call',listing:listings[app].listing,providerCall:call_id,params:{name,arguments:args},
      request:{operation,tool:namespace+'__'+name},link:links[app]??null};
  }
  async function call(name,args,options){
    const app=options?.app??'solidcraft',p=await select(name,args,options);
    const answer=await invoke(p,signal,app);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,p.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/never sent|providerCall|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))links[app]=answer.link;
    return answer.result;
  }
  return {api,state,opens,writes,attach,answers,guest,signal,listings,select,call,invoke,server:providers[0].server};
}

test('all eight verified tools expose only supported account arguments beside unchanged providers',async t=>{
  const h=await fixture(t),catalog=JSON.parse(bytes.solidcraft);
  assert.deepEqual(catalog.map(t=>t.name).sort(),['execute','inspect_design','measure','new_design','open','redo','save','undo']);
  const exposed=h.listings.solidcraft.result.tools;
  assert.deepEqual(exposed.map(t=>t.name),catalog.map(t=>t.name));
  assert.deepEqual(Object.fromEntries(exposed.map(t=>[t.name,Object.keys(t.inputSchema.properties).sort()])),{
    execute:['command','expect','params','verbose'],
    inspect_design:['bodies','joints','measure','sketches','timeline'],
    measure:['body','items','names_only','summary'],
    new_design:['name'],open:['path'],save:['path'],undo:[],redo:[],
  });
  for(const test of catalog){
    const actual=exposed.find(t=>t.name===test.name);
    const props=test.inputSchema.properties;
    if(test.name==='new_design'){
      assert.match(actual.inputSchema.properties.name.description,/title/);
      props.name.description=actual.inputSchema.properties.name.description;
      assert.match(actual.description,/unsaved/);
    }
    if(test.name==='open'){
      delete props.geometry; delete props.names; delete props.up;
    }
    if(test.name==='save')delete props.format;
    if(test.name==='open'||test.name==='save'){
      assert.match(actual.inputSchema.properties.path.description,/\.sc path relative to \/workspace\//);
      props.path.description=actual.inputSchema.properties.path.description;
      assert.doesNotMatch(actual.description,/STEP|\.obj|\.solidcraft|\.glb|OpenUSD/);
    }
    if(test.name==='execute'){
      props.command.enum=['sketch.create','sketch.rectangle.two_point','sketch.finish','solid.extrude','timeline.edit','view.front','view.isometric',...Object.keys(analysis.good)];
      props.command.description='One of the listed WebOS commands.';
      assert.doesNotMatch(actual.description,/list_commands|solid\.box/);
    }
    assert.deepEqual(actual.inputSchema,test.inputSchema);
    if(['inspect_design','measure'].includes(test.name))assert.deepEqual(actual,test);
  }
  for(const app of Object.keys(editors))if(app!=='solidcraft')
    assert.deepEqual(h.listings[app].result.tools,JSON.parse(bytes[app]));
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__solidcraft.*new_design.*inspect_design.*sketch\.create.*timeline\.edit.*measure/);
    assert.match(config,/explicitly asked.*inspect_design immediately before each undo or redo/);
    assert.match(config,/Every confirmed save ends the link/);
    assert.ok(Buffer.byteLength(config)<131072);
    for(const app of Object.keys(h.listings))assert.equal(config.split('[mcp_servers.'+app+']').length,2);
    for(const {name} of catalog)
      assert.ok(config.includes('[mcp_servers.solidcraft.tools.'+name+']\napproval_mode = "approve"'));
  }
  assert.deepEqual(await h.call('list_windows',{}, {app:'desktop'}),result({windows:[]}));
  assert.equal(h.opens.length+h.writes.length,0);
});

test('absent or altered registry, older Desktop and cancellation fail independently',async t=>{
  const api={solidcraft(){},newSolidcraft(){},openDocument(){},catalog:()=>[{id:'solidcraft'},{id:'wordcraft'}],
    wordcraft(){},newWordcraft(){}};
  const answers={take(){}},life=new AbortController();
  let reply;
  const send=assets(t,async url=>url.pathname.endsWith('/wordcraft/mcp-tools.json')?new Response(bytes.wordcraft):reply());
  for(const missing of ['solidcraft','newSolidcraft','openDocument'])
    assert.deepEqual(await solidcraftMcp({...api,[missing]:null},answers,life.signal),[]);
  assert.equal(send.mock.callCount(),0);
  for(reply of [()=>new Response(bytes.solidcraft,{status:404}),()=>new Response(bytes.solidcraft.toString()+' '),
      ()=>new Response('[]'),()=>{throw Error('offline');}]){
    assert.deepEqual(await solidcraftMcp(api,answers,life.signal),[]);
    const guest=appMcp(await wordcraftMcp(api,answers,life.signal),()=>true,life.signal);
    assert.deepEqual(Object.keys(guest.commands),['wordcraft_mcp']);
    assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,guest.config)[5],/mcp__solidcraft/);
  }
  reply=()=>{life.abort();return new Response(bytes.solidcraft);};
  await assert.rejects(solidcraftMcp(api,answers,life.signal),{name:'AbortError'});
});

test('each verified call has a unique matching grant and cannot replay',async t=>{
  const h=await fixture(t);
  for(const options of [{status:403},{final:{name:'open'}},{final:{namespace:'mcp__files'}}])
    assert.equal(await h.invoke(await h.select('new_design',{},options)),null);
  const p=await h.select('new_design');
  assert.ok((await h.server({...p,request:Object.freeze(p.request)},h.signal)).result.isError);
  for(const bad of [{providerCall:'wrong'},{listing:h.listings.files.listing},
    {request:{...p.request,tool:'mcp__files__open_document'}},{params:{...p.params,arguments:{path:source}}}])
    assert.equal(await h.invoke({...p,...bad}),null);
  assert.equal(h.opens.length+h.writes.length,0);
  const answer=await h.invoke(p);
  assert.deepEqual(answer.result,result({path:null}));
  assert.equal(answer.link,h.state.linked.link);
  assert.deepEqual(h.opens[0].request,p.request);
  assert.ok(Object.isFrozen(h.opens[0].request));
  assert.equal(await h.invoke(p),null);
  assert.equal(h.opens.length,1);
  const q=await h.select('inspect_design');
  assert.equal((await h.invoke(q)).link,answer.link);
  assert.equal(await h.invoke(q),null);
  assert.ok(Object.isFrozen(h.writes[0].request));
  assert.deepEqual(h.writes[0].request,q.request);
  assert.equal(h.writes.length,1);
});

test('the exact location can be selected once and cannot carry through a different request',async t=>{
  const h=await fixture(t),options=['North','South'].map(folder=>({folder,path:'/workspace/'+folder+'/Plate.sc'}));
  const offer={options},status='Choose a document location';
  let searches=0,chosen=0;
  h.api.openDocument=async()=>{searches++;h.state.documents=offer;return {status,choices:options};};
  const ask=await h.call('open',{path:'North/Plate.sc'});
  assert.deepEqual(ask._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.deepEqual(data(ask),{status,choices:options});
  assert.ok((await h.call('new_design')).isError);
  h.api.beginFileInput=()=>({offer:h.state.documents,async open(file,signal,thread,turn,index){
    signal.throwIfAborted();
    if(index!==1||file!==options[index].path)throw Error('The requested file does not match your selection. Reply with its full path.');
    chosen++;h.state.documents=null;
    return h.attach(file.slice(11));
  }});
  h.answers.submitted();
  assert.ok((await h.call('open',{path:'North/Plate.sc'},{text:'South'})).isError);
  h.answers.submitted();
  await h.call('inspect_design',{},{text:'South'});
  assert.deepEqual(data(await h.call('open',{path:'South/Plate.sc'})),{status,choices:options});
  assert.equal(chosen+h.writes.length+h.opens.length,0);
  h.answers.submitted();
  assert.deepEqual(data(await h.call('open',{path:'South/Plate.sc'},{text:'South'})),{path:'South/Plate.sc'});
  assert.equal(chosen,1);
  assert.equal(searches,2);
  assert.equal(h.writes.length,0);
});

test('cancelling an unanswered open dismisses only this call’s choices',async t=>{
  const h=await fixture(t),options=['A','B'].map(folder=>({folder,path:'/workspace/'+folder+'/Plate.sc'}));
  for(const replace of [false,true]){
    const stop=new AbortController();
    h.api.openDocument=async()=>{
      h.state.documents={options:replace?structuredClone(options):options};
      stop.abort();return {status:'Choose a document location',choices:options};
    };
    assert.equal(await h.invoke(await h.select('open',{path:source}),stop.signal),null);
    assert.equal(!!h.state.documents,replace);
  }
});

test('the virtual Files path reaches the same account design and writer as its relative name',async t=>{
  const h=await fixture(t);
  const from='Parts/Tromsø.sc',to='Parts/Copy.sc';
  assert.deepEqual(await h.call('open',{path:'/workspace/'+from}),result({path:from}));
  assert.deepEqual(h.opens,['/workspace/'+from]);
  const writes=[];
  h.api.solidcraft=async(link,name,args,signal,request)=>{
    writes.push([link,name,args,request.tool]);
    h.state.linked=null;
    return {...result({path:to}),status:'saved',savedPath:to};
  };
  const id=h.state.linked.link;
  assert.ok((await h.call('save',{path:'/workspace/'+to,format:'json'})).isError);
  assert.deepEqual(await h.call('save',{path:'/workspace/'+to}),result({path:to}));
  assert.deepEqual(writes,[[id,'save',{path:to},'mcp__solidcraft__save']]);
});

test('oversized sections offer a smaller read without automatically rerunning any command',async t=>{
  const h=await fixture(t);
  assert.deepEqual(await h.call('open',{path:source}),result({path:source}));
  const sent=[];
  const error='Result too large. Check the draft before continuing. Do not repeat an edit.';
  h.api.solidcraft=async(link,name,args)=>{
    sent.push(args.command);
    return {isError:true,content:[{type:'text',text:error}]};
  };
  const reply=await h.call('execute',{command:'inspect.section.curves',params:{bodies:['Case'],planes:[{plane:'XY',at:10}]}});
  assert.ok(reply.isError);
  assert.match(reply.content[0].text,/sample_tolerance 1/);
  const edited=await h.call('execute',{command:'solid.extrude',params:{distance:2}});
  assert.ok(edited.isError);
  assert.equal(edited.content[0].text,error);
  assert.deepEqual(sent,['inspect.section.curves','solid.extrude']);
});

test('bad paths and desktop-only options never reach a writer, blank or Files',async t=>{
  const h=await fixture(t);
  const paths=['/workspace-other/Documents/plate.sc','/workspace//Plate.sc','/workspace/../Plate.sc',
    '/workspace/./Plate.sc','/home/Documents/plate.sc','//workspace/Plate.sc','/workspace/','https://host.invalid/t.sc','file:bad.sc','../Plate.sc','a/./Plate.sc',
    'A//Plate.sc','A\\test.sc','a/Plate\u200e.sc','part.step','part.solidcraft','hidden/.part.sc',' '.repeat(2)+source];
  for(const path of paths)assert.ok((await h.call('open',{path})).isError,path);
  for(const extra of [{up:'y'},{geometry:'exact'},{names:'solid'}])
    assert.ok((await h.call('open',{path:source,...extra})).isError);
  for(const name of ['','\t','..','bad\\path','dir/Name','a:b','x\u200f','a'.repeat(241),'🌊'.repeat(61)])
    assert.ok((await h.call('new_design',{name})).isError);
  assert.ok((await h.call('new_design',{path:'Bad.sc'})).isError);
  assert.equal(h.opens.length,0);
  assert.deepEqual(await h.call('new_design'),result({path:null}));
  assert.ok((await h.call('new_design')).isError);
  assert.ok((await h.call('open',{path:source})).isError);
  for(const path of paths)assert.ok((await h.call('save',{path})).isError,path);
  for(const args of [{},{format:'container',path:source},{path:source,format:'json'}])
    assert.ok((await h.call('save',args)).isError);
  assert.equal(h.opens.length,1);
  assert.equal(h.writes.length,0);
});

test('a title makes a fresh account design and never writes a file',async t=>{
  const h=await fixture(t),title='桜 — Harbor 7';
  h.api.newSolidcraft=async(stop,request,name)=>{
    assert.equal(stop.aborted,false);
    assert.equal(request.tool,'mcp__solidcraft__new_design');
    assert.ok(Object.isFrozen(request));
    assert.equal(name,title);
    return {...h.attach(),designName:name};
  };
  assert.deepEqual(data(await h.call('new_design',{name:title})),{path:null,name:title});
  assert.equal(h.state.linked.path,'Untitled');
  assert.equal(h.writes.length,0);
  assert.deepEqual(data(await h.call('inspect_design')),{name:'inspect_design'});
  assert.ok((await h.call('new_design',{name:'Other'})).isError);
});

test('an older desktop cannot silently drop a requested title',async t=>{
  const h=await fixture(t);
  const result=await h.call('new_design',{name:'Harbor'});
  assert.ok(result.isError);
  assert.equal(h.writes.length,0);
  assert.equal(h.opens.length,1);
});

test('missing, stale or mismatched targets never acquire authority from focus or an open reply',async t=>{
  const h=await fixture(t);
  for(const change of [{app:'cadcraft'},{window:'22'},{linked:false},{path:'/workspace/'+copy},{status:'Starting'}]){
    h.api.openDocument=async()=>({...h.attach(source),...change});
    assert.equal((await h.call('open',{path:source})).isError,true);
    h.state.linked=null;
  }
  for(const change of [{app:'cadcraft'},{window:'3.5'},{sharedView:false},{separateCursor:true},{path:'../swap.sc'}]){
    h.attach(source);Object.assign(h.state.linked,change);
    assert.ok((await h.call('inspect_design')).isError);
  }
  assert.equal(h.writes.length,0);
  h.attach(source);
  assert.ok((await h.call('measure')).isError);
  assert.deepEqual(data(await h.call('inspect_design')),{name:'inspect_design'});
  h.state.linked.path=copy;
  assert.ok((await h.call('measure')).isError);
  assert.equal(h.writes.length,1);
  assert.deepEqual(data(await h.call('inspect_design')),{name:'inspect_design'});
  h.state.linked.link=randomUUID();
  assert.ok((await h.call('save')).isError);
  assert.equal(h.writes.length,2);
});

test('Files can link a design for inspection, with no fallback around the editor or an unrelated link',async t=>{
  const h=await fixture(t);
  const file='/workspace/'+source;
  assert.equal(data(await h.call('open_document',{file},{app:'files'})).path,file);
  assert.deepEqual(h.opens,[file]);
  assert.ok((await h.call('new_design')).isError);
  assert.ok((await h.call('execute',{command:'view.front'})).isError);
  assert.deepEqual(data(await h.call('inspect_design')),{name:'inspect_design'});
  const first=h.state.linked.link;
  h.api.solidcraft=async()=>{
    h.state.linked.link=randomUUID();
    return {status:'document-changed',applied:false};
  };
  assert.ok((await h.call('execute',{command:'view.front'})).isError);
  const next=h.state.linked.link;
  assert.notEqual(first,next);
  h.api.solidcraft=async(link,name)=>{
    assert.equal(link,next);
    return result({name});
  };
  assert.ok((await h.call('execute',{command:'view.front'})).isError);
  assert.deepEqual(data(await h.call('inspect_design')),{name:'inspect_design'});
  assert.deepEqual(data(await h.call('execute',{command:'view.front'})),{name:'execute'});
});

test('account command validation keeps the native schema and limits the scope of execute',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  for(const [command,params] of [
    ['constructor'],['__proto__'],['edit.undo'],['edit.redo'],['document.open'],['solid.box'],['solid.extrude',{distance:0}],
    ['solid.extrude',{distance:1e6+1}],['solid.extrude',{distance:'8'}],['solid.extrude',{distance:8,operation:'cut'}],
    ['sketch.create',{plane:'YZ',window:'3'}],['sketch.create',{plane:'ZX'}],
    ['sketch.rectangle.two_point',{p0:[1,1,1],p1:[1,2]}],['sketch.rectangle.two_point',{p0:[0,0],p1:[1,2e9]}],
    ['sketch.finish',{name:'test'}],['view.front',{window:1}],['view.isometric',{y:1}],
    ['timeline.edit',{feature:0,set:{'extent.distance':10}}],['timeline.edit',{feature:2,set:{'extent.distance':10,other:2}}],
    ['timeline.edit',{feature:1,set:{'extent.distance':-1}}]
  ])assert.ok((await h.call('execute',{command,...(params&&{params})})).isError,command);
  const bbox={min:[0,0,0],max:[1,2,3,4]};
  assert.ok((await h.call('execute',{command:'sketch.finish',expect:{bbox}})).isError);
  for(const args of [{joints:'names'},{bodies:'summary'},{bodies:0},{timeline:1},{timeline:'all'},{link:'foreign'}])
    assert.ok((await h.call('inspect_design',args)).isError);
  assert.equal(h.writes.length,0);
  for(const args of [{bodies:'names',joints:'summary',timeline:'summary'},{bodies:false,joints:true,timeline:false}])
    assert.equal((await h.call('inspect_design',args)).isError,false);
  const args={command:'solid.extrude',params:{distance:8},expect:{bbox:{min:[0,0,0],max:[80,50,8]},bodies:1},verbose:false};
  assert.equal((await h.call('execute',args)).isError,false);
  assert.deepEqual(h.writes.at(-1).args,args);
  h.api.solidcraft=async()=>refused('Expectation failed. The feature remains in the design.');
  assert.equal((await h.call('execute',args)).isError,true);
});

test('account frame and QCodex agree on bounded inspection and motor commands',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  for(const [command,sample] of Object.entries(analysis.good)){
    const extra={...sample,path:'other.sc'};
    assert.ok((await h.call('execute',{command,params:extra})).isError,command);
    for(const key of Object.keys(sample)){
      if(command==='inspect.section.curves'&&key==='sample_tolerance')continue;
      const params=structuredClone(sample);
      delete params[key];
      assert.ok((await h.call('execute',{command,params})).isError,command+' '+key);
    }
  }
  for(const [command,path,invalid] of analysis.bad){
    const params=structuredClone(analysis.good[command]);
    const keys=path.split('.'),key=keys.pop();
    keys.reduce((obj,k)=>obj[k],params)[key]=invalid;
    assert.ok((await h.call('execute',{command,params})).isError,command+' '+path);
  }
  assert.deepEqual(h.writes,[]);
  const params=structuredClone(analysis.good['motion.motor_check']);
  params.supply.accepts_regeneration=true;
  assert.equal((await h.call('execute',{command:'motion.motor_check',params})).isError,false);
  assert.deepEqual(h.writes[0].args.params,params);
  const cut=structuredClone(analysis.good['inspect.section.curves']);
  delete cut.sample_tolerance;
  assert.equal((await h.call('execute',{command:'inspect.section.curves',params:cut})).isError,false);
  assert.deepEqual(h.writes[1].args.params,cut);
});

test('every command advertised in WebOS has a working account dispatch',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  const args={
    'sketch.create':{plane:'XY'},
    'sketch.rectangle.two_point':{p0:[0,0],p1:[72,35]},
    'sketch.finish':{},
    'solid.extrude':{distance:6},
    'timeline.edit':{feature:2,set:{'extent.distance':4}},
    'view.front':{},
    'view.isometric':{},
    ...analysis.good,
  };
  const offered=h.listings.solidcraft.result.tools.find(t=>t.name==='execute').inputSchema.properties.command.enum;
  for(const command of offered)
    assert.equal((await h.call('execute',{command,params:args[command]})).isError,false,command);
  assert.deepEqual(h.writes.map(w=>w.args.command),offered);
});

test('shared history requires a current inspection before each authenticated undo or redo',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  for(const name of ['undo','redo']){
    assert.ok((await h.call(name)).isError);
    await h.call('inspect_design');
    await h.call('measure');
    assert.ok((await h.call(name)).isError);
    await h.call('inspect_design');
    assert.deepEqual(data(await h.call(name)),{name});
  }
  assert.deepEqual(h.writes.map(w=>w.name),['inspect_design','measure','inspect_design','undo',
    'inspect_design','measure','inspect_design','redo']);
});

test('only an exact adopted receipt retires a save, with no replay on a lost acknowledgement',async t=>{
  const h=await fixture(t);
  for(const change of [{status:'pending'},{savedPath:source},{isError:true},{isError:undefined},{applied:false},
      {content:[]},{content:result({path:source}).content},{content:result({path:copy,ok:false}).content},
      {content:[...result({path:copy}).content,...result({path:copy}).content]},{linked:true},{throws:true}]){
    h.state.linked=null;
    assert.equal((await h.call('open',{path:source})).isError,false);
    let writes=0;
    h.api.solidcraft=async()=>{
      writes++;
      if(!change.linked)h.state.linked=null;
      if(change.throws)throw Error('internal');
      return {...result({path:copy}),status:'saved',savedPath:copy,...change};
    };
    const answer=await h.call('save',{path:copy});
    assert.ok(answer.isError);
    assert.doesNotMatch(JSON.stringify(answer),/internal|Copy\.sc/);
    assert.equal(writes,1);
    assert.ok((await h.call('save',{path:copy})).isError);
    assert.equal(writes,1);
  }
});

test('a late cancelled mutation cannot return a success or reuse its operation',async t=>{
  const h=await fixture(t);
  await h.call('open',{path:source});
  const stop=new AbortController(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  h.api.solidcraft=async(link,name,args,signal)=>{started.resolve(signal);return finish.promise;};
  const request=await h.select('execute',{command:'sketch.finish'});
  const running=h.invoke(request,stop.signal),active=await started.promise;
  stop.abort();
  assert.ok(active.aborted);
  finish.resolve(result({completed:true}));
  assert.equal(await running,null);
  assert.equal(await h.invoke(request),null);
});

test('shell and panel explain shared controls without a command, history or focus fallback',async t=>{
  const h=await fixture(t);
  h.attach();
  const link=h.state.linked.link;
  let commands=0,paint;
  h.api.run=h.api.history=h.api.tools=()=>commands++;
  assert.match(await desktopRequest(h.api,['tools',link],h.signal),/native SolidCraft tools.*shared/);
  assert.match(await desktopRequest(h.api,['help'],h.signal),/\.sc/);
  for(const args of [['call',link,'solidcraft-mcp','{}'],['call',link,'execute','{}'],['read',link],
    ['undo',link],['redo',link],['rectangle',link,'0','0','80','50']])
    await assert.rejects(desktopRequest(h.api,args,h.signal),/native SolidCraft/);
  const make=(tag,cls,textContent)=>({tag,cls,textContent,children:[],style:{},dataset:{},addEventListener(){},
    setAttribute(){},querySelectorAll(){return [];},append(...children){this.children.push(...children);},replaceChildren(){this.children=[];}});
  const {strip}=appsPanel({ui:{make},connectDesktop(opts){paint=opts.notify;return h.api;}},h.signal,{focus(){commands++;}});
  paint();
  const button=name=>strip.children.find(child=>child.textContent===name);
  assert.match(button('View').title,/SolidCraft/);
  for(const name of ['Undo','Redo'])assert.ok(button(name).hidden&&button(name).disabled);
  assert.equal(commands,0);
});

// Use the actual account writer, including its frame admission gate and binding
// checks. The frame returns fixture observations. This is a routing and copy
// test, not a geometry engine or a reader for real .sc bytes.
test('the native writer saves a blank, adopts a copy and reopens each exact file with its own bytes',async t=>{
  const h=await fixture(t),files=new Map(),executed=[],saved=[];
  let live;
  async function open(path){
    const parent=new EventTarget(),win={},origin='https://desktop.invalid';
    parent.location={origin};
    const frame={contentWindow:win,contentDocument:{},ownerDocument:{defaultView:parent}};
    let snapshot=path?files.get(path).bytes:new ArrayBuffer(0);
    const state={path,resourceId:path||'draft:7',documentId:'7',revision:'1',generation:randomUUID(),
      ownerId:'owner',workspaceId:'one',sessionId:randomUUID(),instanceId:randomUUID(),humanGeneration:0,
      sha256:path&&files.get(path).sha256,acceptedRevision:path&&files.get(path).acceptedRevision};
    win.postMessage=(packet,destination)=>queueMicrotask(()=>{
      assert.equal(destination,origin);
      const gate=win.__webosSolidCommit;
      assert.ok(gate(packet));
      assert.equal(gate(packet),false);
      const input=JSON.parse(packet.input);
      executed.push(input);
      if(input.name==='execute'){
        state.revision=String(Number(state.revision)+1);
        snapshot=new TextEncoder().encode(packet.input).buffer;
      }
      const output={name:input.name,...(input.name==='measure'?{observed:hash(new Uint8Array(snapshot))}:{})};
      const data={...packet,type:packet.type+'-result',status:'ok',result:result(output),
        projectState:{documentId:state.documentId,revision:state.revision}};
      parent.dispatchEvent(Object.assign(new Event('message'),{source:win,origin,data}));
    });
    const editor=createSolidCraftEditor({frame,state:()=>state,
      files:{version:async name=>files.get(name)},refresh(){},
      authorize(request,expected){
        assert.equal(expected.operation,'solidcraft-mcp');
        assert.equal(expected.resourceId,state.resourceId);
        assert.equal(request,live.request);
        return true;
      },
      native:{assertLive(){},captureSessionSave:async target=>({...target,generation:state.generation,
        ticket:'1',bytes:snapshot.slice(0)}),acknowledge(){assert.fail('Unexpected failed save ticket');}},
      save({path:name,bytes}){
        const old=files.get(name);
        if(name!==state.path&&old)return {error:true};
        const binding={path:name,sha256:hash(new Uint8Array(bytes)),acceptedRevision:randomUUID()+'.1'};
        files.set(name,{...binding,bytes});
        Object.assign(state,binding,{resourceId:name});
        saved.push(name);
        return {binding};
      }});
    const writer=await editor.openWriter(h.signal,()=>true,()=>{});
    live={writer};
    return h.attach(path);
  }
  h.api.newSolidcraft=()=>open(null);
  h.api.openDocument=file=>open(file.slice(11));
  h.api.solidcraft=async(link,name,args,signal,request)=>{
    assert.equal(link,h.state.linked.link);
    assert.equal(request.tool,'mcp__solidcraft__'+name);
    assert.ok(Object.isFrozen(request));
    live.request=request;
    const input={name,arguments:args},check=()=>signal.throwIfAborted();
    const answer=await live.writer.write('solidcraft-mcp',input,request,check);
    assert.equal((await live.writer.write('solidcraft-mcp',input,request,check)).applied,false);
    if(answer.status==='saved')h.state.linked=null;
    return answer;
  };
  assert.deepEqual(await h.call('new_design'),result({path:null}));
  const exec=async(command,params={})=>{
    assert.deepEqual(data(await h.call('execute',{command,params})),{name:'execute'});
    assert.deepEqual(executed.at(-1).arguments,{command,params});
  };
  await h.call('inspect_design');
  await exec('sketch.create',{plane:'XY'});
  await exec('sketch.rectangle.two_point',{p0:[0,0],p1:[80,50]});
  await exec('sketch.finish');
  await exec('solid.extrude',{distance:8});
  const original=data(await h.call('measure')).observed;
  assert.deepEqual(await h.call('save',{path:source}),result({path:source}));
  assert.equal(files.get(source).sha256,original);
  assert.equal(h.state.linked,null);
  assert.ok((await h.call('measure')).isError);
  const reopen=async path=>{
    assert.deepEqual(await h.call('open',{path}),result({path}));
    assert.equal((await h.call('inspect_design')).isError,false);
    return data(await h.call('measure')).observed;
  };
  assert.equal(await reopen(source),original);
  await exec('timeline.edit',{feature:2,set:{'extent.distance':10}});
  const changed=data(await h.call('measure')).observed;
  assert.notEqual(changed,original);
  assert.deepEqual(await h.call('save',{path:copy}),result({path:copy}));
  assert.equal(await reopen(copy),changed);
  assert.deepEqual(await h.call('save'),result({path:copy}));
  assert.equal(h.state.linked,null);
  assert.equal(await reopen(source),original);
  assert.equal(files.get(copy).sha256,changed);
  assert.ok((await h.call('save',{path:copy})).isError);
  assert.equal(files.get(copy).sha256,changed);
  assert.equal(files.get(source).sha256,original);
  assert.deepEqual(saved,[source,copy,copy]);
});

test('a second New keeps the exact previous writer until a different window is ready',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  const prior=h.state.linked;
  let moves=0;
  h.api.newSolidcraftTab=async (id,signal,request,title)=>{
    assert.equal(id,prior.link);
    assert.equal(signal.aborted,false);
    assert.equal(request.tool,'mcp__solidcraft__new_design');
    assert.equal(title,'Tile B');
    assert.ok(Object.isFrozen(request));
    moves++;
    const reply=h.attach();
    return {...reply,window:(h.state.linked.window='10'),designName:title};
  };
  assert.deepEqual(data(await h.call('new_design',{name:'Tile B'})),{path:null,name:'Tile B'});
  assert.equal(moves,1);
  assert.equal(h.state.linked.window,'10');
  assert.notEqual(prior.link,h.state.linked.link);
  assert.equal(h.writes.length,0);
  assert.equal(h.opens.length,1);
  const next=h.state.linked;
  await h.call('inspect_design');
  assert.equal(h.writes.at(-1).link,next.link);
  h.state.linked=prior;
  assert.ok((await h.call('new_design',{name:'Tile C'})).isError);
  assert.equal(moves,1);
});

test('a reused window never confirms a request for a separate design',async t=>{
  const h=await fixture(t);
  await h.call('new_design');
  h.api.newSolidcraftTab=async()=>h.attach();
  assert.ok((await h.call('new_design')).isError);
  assert.ok((await h.call('measure')).isError);
  assert.equal(h.writes.length,0);
});

test('a first save follows the exact account destination assigned to this request',async t=>{
  const h=await fixture(t);
  h.api.newSolidcraftTab=async()=>{throw Error('unexpected transfer');};
  const name='Untitled 2.sc';
  h.api.solidcraft=async(id,tool,args,signal,request)=>{
    assert.equal(h.state.linked.link,id);
    assert.equal(tool,'save');
    assert.deepEqual(args,{});
    assert.equal(request.tool,'mcp__solidcraft__save');
    h.state.linked=null;
    return {...result({path:name}),status:'saved',savedPath:name,generatedPath:name};
  };
  await h.call('new_design');
  assert.deepEqual(data(await h.call('save')),{path:name});
  for(const path of ['../Else.sc','Folder/Else.sc','Wrong.sc']){
    await h.call('new_design');
    h.api.solidcraft=async()=>{
      h.state.linked=null;
      return {...result({path}),status:'saved',savedPath:path,generatedPath:path==='Wrong.sc'?name:path};
    };
    assert.ok((await h.call('save')).isError);
  }
});

test('draft commands are scoped to a verified session and return no window or writer credentials',async t=>{
  const h=await fixture(t,{drafts:true});
  const offered=h.listings.solidcraft.result.tools.find(t=>t.name==='execute').inputSchema.properties.command.enum;
  assert.deepEqual(offered.slice(-2),['document.list','document.activate']);
  const a='draft_'+'1'.repeat(32),b='draft_'+'2'.repeat(32);
  const doc=(document_id,name)=>({document_id,name,path:null});
  const one=doc(a,'Harbor'),two=doc(b,'Harbor');
  h.api.newSolidcraft=async()=>({...h.attach(),designName:'Harbor',documentId:a});
  const opened=data(await h.call('new_design',{name:'Harbor'}));
  assert.deepEqual(opened,one);
  const prior=h.state.linked.link;
  const execute=(command,params={})=>h.call('execute',{command,params});
  let calls=0;
  h.api.solidcraftDocuments=async(link,command,id,signal,request)=>{
    assert.equal(request.tool,'mcp__solidcraft__execute');
    assert.equal(signal.aborted,false);
    assert.equal(link,prior);
    calls++;
    if(command==='document.list'){
      assert.equal(id,undefined);
      return {active_document_id:a,documents:[{...one,window:'never sent'},two],secret:'never sent'};
    }
    assert.equal(command,'document.activate');assert.equal(id,b);
    h.state.linked={...h.state.linked,link:randomUUID(),window:'10'};
    return {active_document_id:b,document_id:b,window:'10',link:h.state.linked.link,secret:'never sent'};
  };
  assert.deepEqual(data(await execute('document.list')),{active_document_id:a,documents:[one,two]});
  for(const params of [{},{document_id:'9'},{document_id:b,window:'10'},{name:'Harbor'}])
    assert.ok((await execute('document.activate',params)).isError);
  assert.ok((await execute('document.list',{extra:true})).isError);
  assert.equal(calls,1);
  assert.deepEqual(data(await execute('document.activate',{document_id:b})),{active_document_id:b,document_id:b});
  assert.equal(calls,2);
  assert.ok((await h.call('undo')).isError);
  await h.call('inspect_design');
  assert.notEqual(h.state.linked.link,prior);
  assert.equal(h.writes.at(-1).link,h.state.linked.link);
});

test('a mismatched draft label or window cannot acknowledge a switch',async t=>{
  const h=await fixture(t,{drafts:true});
  const a='draft_'+'1'.repeat(32),b='draft_'+'2'.repeat(32);
  h.api.newSolidcraft=async()=>({...h.attach(),documentId:a});
  await h.call('new_design');
  h.api.solidcraftDocuments=async()=>({document_id:b,active_document_id:b,link:h.state.linked.link,window:'10'});
  assert.ok((await h.call('execute',{command:'document.activate',params:{document_id:b}})).isError);
  assert.ok((await h.call('measure')).isError);
  assert.equal(h.writes.length,0);
});

test('revisiting a verified account file moves only the saved writer and never issues a save',async t=>{
  const h=await fixture(t);
  assert.deepEqual(await h.call('open',{path:source}),result({path:source}));
  const original=h.state.linked;
  let calls=0;
  h.api.reopenSolidcraft=async(id,path,stop,request)=>{
    calls++;
    assert.equal(id,original.link);
    assert.equal(path,copy);
    assert.equal(stop.aborted,false);
    assert.equal(request.tool,'mcp__solidcraft__open');
    assert.ok(Object.isFrozen(request));
    const reply=h.attach(path);
    return {...reply,window:(h.state.linked.window='10')};
  };
  for(const args of [{path:source},{path:copy,window:'10'},{path:'../Elsewhere.sc'}])
    assert.ok((await h.call('open',args)).isError);
  h.state.documents={options:[]};
  assert.ok((await h.call('open',{path:copy})).isError);
  h.state.documents=null;
  assert.equal(calls,0);
  await h.call('inspect_design');
  assert.deepEqual(await h.call('open',{path:copy}),result({path:copy}));
  const next=h.state.linked;
  assert.notEqual(original.link,next.link);
  assert.equal(calls,1);
  assert.ok((await h.call('undo')).isError);
  await h.call('inspect_design');
  assert.deepEqual(h.writes.map(r=>[r.name,r.link]),[['inspect_design',original.link],['inspect_design',next.link]]);
  assert.deepEqual(h.opens,['/workspace/'+source]);
});

test('failed saved switches preserve only an unchanged source and reject a substituted target',async t=>{
  const h=await fixture(t);
  await h.call('open',{path:source});
  const before=h.state.linked;
  h.api.reopenSolidcraft=async()=>{throw Error('private backend details')};
  const denied=await h.call('open',{path:copy});
  assert.ok(denied.isError);
  assert.doesNotMatch(JSON.stringify(denied),/private backend details/);
  assert.equal(h.state.linked,before);
  await h.call('inspect_design');
  assert.equal(h.writes.at(-1).link,before.link);
  h.api.reopenSolidcraft=async()=>h.attach(copy);
  assert.ok((await h.call('open',{path:copy})).isError);
  assert.ok((await h.call('measure')).isError);
  assert.equal(h.writes.length,1);
});

test('saved switches never replace an unsaved design or inherit a changed link',async t=>{
  const h=await fixture(t);
  let moves=0;
  h.api.reopenSolidcraft=async()=>{moves++};
  await h.call('new_design');
  assert.ok((await h.call('open',{path:source})).isError);
  h.attach(source);
  assert.ok((await h.call('open',{path:copy})).isError);
  assert.equal(moves,0);
  assert.equal(h.writes.length,0);
});

test('motor trials retain the engine result and carry the actual supply option and warning count',async t=>{
  const h=await fixture(t);
  assert.deepEqual(await h.call('open',{path:source}),result({path:source}));
  for(const [flag,notes] of [[true,undefined],[false,[]],[true,['Angle']],[false,['Angle','Supply']]]){
    const params=structuredClone(analysis.good['motion.motor_check']);
    params.supply.accepts_regeneration=flag;
    const value={axes:[{}],supply:{returned_j:1.839e-5},feasible:true,...(notes?{warnings:notes}:{})};
    const reply=result(value);
    const original=structuredClone(reply);
    h.api.solidcraft=async()=>reply;
    const out=await h.call('execute',{command:'motion.motor_check',params});
    assert.equal(out.isError,false);
    assert.deepEqual(data(out),{...value,supply_accepts_regeneration:flag,warning_count:notes?.length??0});
    assert.ok(out.content[0].text.endsWith(original.content[0].text.slice(1)));
    assert.deepEqual(reply,original);
  }
  const params=structuredClone(analysis.good['motion.motor_check']);
  const base={axes:[],supply:{},feasible:true};
  for(const raw of [result({...base,warnings:'unavailable'}),result({...base,warning_count:2}),
    {...result(base),isError:true},result('a message'),result({value:1}),result(null)]){
    h.api.solidcraft=async()=>raw;
    assert.deepEqual(await h.call('execute',{command:'motion.motor_check',params}),raw);
  }
});

test('motor results lead with an explanation from the engine and preserve every raw numeric field',async t=>{
  const h=await fixture(t);
  assert.deepEqual(await h.call('open',{path:source}),result({path:source}));
  for(const flag of [true,false]){
    const params=structuredClone(analysis.good['motion.motor_check']);
    params.supply.accepts_regeneration=flag;
    const heat=.0001200152,back=.0000039854;
    const value={axes:[{energy:{returned_j:back,copper_loss_j:heat},heat:{energy_j:heat}}],
      supply:{rejected_j:flag?0:back,returned_j:flag?back:0,shared_j:0},
      feasible:true,within_continuous:true,...(flag?{}:{warnings:['no sink']})};
    const reply=result(value);
    const original=structuredClone(reply);
    h.api.solidcraft=async()=>reply;
    const out=await h.call('execute',{command:'motion.motor_check',params});
    const {energy_summary,...rest}=data(out);
    assert.deepEqual(rest,{...value,warning_count:flag?0:1,supply_accepts_regeneration:flag});
    assert.match(energy_summary,/separate from winding heat/);
    assert.match(energy_summary,/120\.015 µJ/);
    assert.match(energy_summary,/3\.985 µJ/);
    assert.match(energy_summary,flag?/takes back/:/rejects/);
    assert.ok(out.content[0].text.endsWith(original.content[0].text.slice(1)));
    assert.deepEqual(reply,original);
    const duplicate=result({...value,energy_summary:'spoof'});
    h.api.solidcraft=async()=>duplicate;
    assert.deepEqual(await h.call('execute',{command:'motion.motor_check',params}),duplicate);
  }
});
