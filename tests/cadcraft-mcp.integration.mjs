import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {cadcraftMcp,opencadstudioMcp} from '../cadcraft-mcp.mjs';
import {appMcp,result} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell} from '../desktop.mjs';
import {fileAnswers} from '../files-mcp.mjs';

const source='Documents/Panel.dxf';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const data=answer=>JSON.parse(answer.content[0].text);
function message(body,signal=new AbortController().signal){
  const writes=[];
  return {args:[],signal,writes,stdin:new ReadableStream({start(controller){
    controller.enqueue(Buffer.from(JSON.stringify(body)+'\n'));controller.close();
  }}),stdout:new WritableStream({write(chunk){writes.push(chunk);}})};
}
async function fixture(t){
  const lifetime=new AbortController(),{signal}=lifetime;
  t.after(()=>lifetime.abort());
  const state={linked:null},opens=[],writes=[],auth=[];
  function attach(path=null,app='cadcraft'){
    state.linked={app,link:randomUUID(),window:'9',path:path??'Untitled',sharedView:true};
    return {app,window:'9',linked:true,status:'Ready',...(path?{path:'/workspace/'+path}:{})};
  }
  const api={state:()=>state,catalog:()=>[{id:'cadcraft'},{id:'opencadstudio'}],
    newCadcraft:async(metric,signal,request)=>{opens.push({metric,signal,request});return attach();},
    newOpencadstudio:async(metric,signal,request)=>{
      opens.push({metric,signal,request});return attach(null,'opencadstudio');
    },
    openDocument:async(path,signal,pick,listed,explicit,app)=>{
      opens.push(app==='opencadstudio'?{app,path}:path);return attach(path.slice(11),app);
    },
    opencadstudio:async(...args)=>api.cadcraft(...args),
    cadcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      if(name==='save'){
        const path=args.path??state.linked.path;
        state.linked=null;
        return {...result({path}),status:'saved',savedPath:path};
      }
      return {...result({entityCount:2}),private:'never sent'};
    }};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=[...cadcraftMcp(api,answers),...opencadstudioMcp(api,answers)];
  const guest=appMcp(providers,()=>true,signal);
  const invoke=async(body,stop,app='cadcraft')=>{
    const io=message(body,stop),code=await guest.commands[app+'_mcp'](io);
    if(code){assert.equal(io.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(io.writes).toString());
  };
  const listings={},tools=[];
  for(const app of ['cadcraft','opencadstudio']){
    const listed=listings[app]=await invoke({method:'tools/list'},signal,app);
    tools.push({type:'namespace',name:'mcp__'+app,tools:listed.result.tools.map(t=>
      ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))});
  }
  if(process.env.CADCRAFT_MCP_NAMESPACE){
    const native=JSON.parse(readFileSync(process.env.CADCRAFT_MCP_NAMESPACE));
    assert.equal(native.name,tools[0].name);
    const projected=structuredClone(tools[0].tools);
    for(const member of projected)member.strict=false;
    projected.find(m=>m.name==='execute').parameters.properties.params.properties={};
    assert.deepEqual(native.tools,projected);
    tools[0]=native;
  }
  if(process.env.OPENCADSTUDIO_MCP_NAMESPACE){
    const studio=JSON.parse(readFileSync(process.env.OPENCADSTUDIO_MCP_NAMESPACE));
    assert.equal(studio.name,tools[1].name);
    // CLI 0.179 projects away some JSON Schema bounds. The browser retains
    // the full sizes and additionally validates each operation's geometry.
    const projected=structuredClone(tools[1].tools);
    for(const member of projected){
      member.strict=false;
      const {params,path}=member.parameters.properties;
      if(params)for(const k of ['center','p1','p2'])delete params.properties[k].maxItems;
      if(path){delete path.minLength;delete path.maxLength;}
    }
    assert.deepEqual(studio.tools,projected);
    tools[1]=studio;
  }
  let response;
  const run=randomUUID(),thread=randomUUID(),links={};
  const relay=webosCommand({run,lifetime:signal,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},bill(){},files:{async request(op,data){auth.push([op,data]);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},{app='cadcraft',final,status=200,text='Fixture'}={}){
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
    const app=options?.app??'cadcraft',p=await select(name,args,options);
    const answer=await invoke(p,signal,app);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,p.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/never sent|providerCall|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))links[app]=answer.link;
    return answer.result;
  }
  return {api,state,opens,writes,attach,answers,guest,signal,listings,select,call,invoke,server:providers[0].server};
}

test('the five original names match the signed browser namespace, normal and resumed goals',async t=>{
  const h=await fixture(t);
  assert.deepEqual(h.listings.cadcraft.result.tools.map(t=>t.name),['execute','inspect_drawing','new_drawing','open','save']);
  const native=JSON.parse(readFileSync(new URL('../cadcraft-tools.json',import.meta.url)));
  assert.deepEqual(h.listings.cadcraft.result.tools,native);
  for(const resume of [undefined,randomUUID()]){
    const profile=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(profile,/mcp__cadcraft.*new_drawing.*metric.*inspect_drawing.*rectang.*circle.*DXF/);
    for(const tool of native)assert.ok(profile.includes('[mcp_servers.cadcraft.tools.'+tool.name+']'));
  }
  assert.deepEqual(cadcraftMcp({...h.api,newCadcraft:null},h.answers),[]);
  assert.deepEqual(cadcraftMcp({...h.api,catalog:()=>[]},h.answers),[]);
});

test('create, draw, undo, redo, save and reopen through real MCP framing and signed tool names',async t=>{
  const h=await fixture(t);
  assert.deepEqual(data(await h.call('new_drawing',{metric:true})),{status:'Ready',metric:true});
  assert.equal(h.opens[0].metric,true);
  for(const [command,params] of [['rectang',{p1:[10,10],p2:[90,60]}],['circle',{center:[50,35],radius:10}],
    ['u',{}],['redo',{}],['zoom',{mode:'extents'}]]){
    assert.ok(!((await h.call('execute',{command,params})).isError));
    const write=h.writes.at(-1);
    assert.deepEqual(write.args,{command,params});
    assert.equal(write.request.tool,'mcp__cadcraft__execute');
    assert.equal(write.link,h.state.linked.link);
  }
  assert.deepEqual(data(await h.call('save',{path:source})),{path:source});
  assert.equal(h.state.linked,null);
  assert.deepEqual(data(await h.call('open',{path:source})),{status:'Ready',path:source});
  assert.equal(h.opens.at(-1),'/workspace/'+source);
  assert.equal(data(await h.call('inspect_drawing',{entities:true,limit:5})).entityCount,2);
  assert.deepEqual(data(await h.call('save',{})),{path:source});
  assert.equal(new Set(h.writes.map(w=>w.request.operation)).size,h.writes.length);
});

test('refuse invalid paths, unrelated native commands and extra parameters before dispatch',async t=>{
  const h=await fixture(t);
  for(const path of ['/workspace/Drawing.dxf','Documents/../Bad.dxf','Documents/Bad.dwg',' Documents/A.dxf',null])
    assert.ok((await h.call('open',{path})).isError);
  assert.equal(h.opens.length,0);
  await h.call('new_drawing',{});
  assert.equal(h.opens[0].metric,false);
  for(const args of [{command:'rectang',params:{p1:[1,1],p2:[1,6]}},{command:'circle',params:{center:[1,2],radius:0}},
    {command:'move',params:{}},{command:'zoom',params:{mode:'window'}},{command:'u',params:{count:4}},
    {command:'redo',window:'2'},{command:'line',params:{points:[[1,1],[1,1]]}}])assert.ok((await h.call('execute',args)).isError);
  for(const args of [{},{path:'Other.dwg'},{path:null},{path:source,window:7}])assert.ok((await h.call('save',args)).isError);
  assert.equal(h.writes.length,0);
});

test('a Files-selected window must be inspected first, and another window cannot inherit its grant',async t=>{
  const h=await fixture(t);
  h.attach(source);
  const circle={command:'circle',params:{center:[2,3],radius:1}};
  assert.ok((await h.call('execute',circle)).isError);
  assert.equal(h.writes.length,0);
  assert.equal(data(await h.call('inspect_drawing',{})).entityCount,2);
  h.attach(source);
  assert.ok((await h.call('execute',circle)).isError);
  assert.equal(h.writes.length,1);
  assert.equal(data(await h.call('inspect_drawing',{})).entityCount,2);
  assert.ok(!(await h.call('execute',circle)).isError);
  const packet=await h.select('inspect_drawing');
  assert.ok((await h.invoke(packet,h.signal)).result);
  assert.equal(await h.invoke(packet,h.signal),null);
});

test('an interrupted selection cannot launch and a wrong receipt cannot report a successful save',async t=>{
  const h=await fixture(t);
  const p=await h.select('new_drawing',{metric:true},{final:{name:'open'}});
  assert.equal(await h.invoke(p,h.signal),null);
  assert.equal(h.opens.length,0);
  await h.call('new_drawing');
  h.api.cadcraft=async()=>{
    h.state.linked=null;
    return {...result({path:source}),status:'saved',savedPath:'Documents/Other.dxf'};
  };
  const uncertain=await h.call('save',{path:source});
  assert.equal(uncertain.isError,true);
  assert.equal(uncertain.content[0].text,'Check the linked drawing and Files. Inspect the drawing again. Never repeat an uncertain edit or save automatically.');
});

test('OpenCADStudio and CADCraft keep separate requests, windows and save receipts for the same DXF',async t=>{
  const h=await fixture(t),app='opencadstudio';
  const studio=(name,args={})=>h.call(name,args,{app});
  const tools=JSON.parse(readFileSync(new URL('../opencadstudio-tools.json',import.meta.url)));
  assert.deepEqual(h.listings[app].result.tools,tools);
  assert.deepEqual(opencadstudioMcp({...h.api,newOpencadstudio:null},h.answers),[]);
  const profile=desktopShell(randomUUID(),MODEL,randomUUID(),h.guest.config)[5];
  assert.match(profile,/mcp__opencadstudio.*DXF.*new_drawing.*inspect_drawing/);
  for(const tool of tools)assert.ok(profile.includes('[mcp_servers.opencadstudio.tools.'+tool.name+']'));
  const crossed=await h.select('new_drawing',{metric:true},{app,final:{namespace:'mcp__cadcraft'}});
  assert.equal(await h.invoke(crossed,h.signal,app),null);
  assert.ok((await studio('new_drawing',{metric:false})).isError);
  assert.equal(h.opens.length,0);
  assert.equal(data(await studio('new_drawing')).metric,true);
  assert.equal(h.opens[0].request.tool,'mcp__opencadstudio__new_drawing');
  assert.ok((await h.call('inspect_drawing',{})).isError);
  for(const command of ['line','dimlinear','sysvar','open','saveas','ocs_execute']){
    assert.ok((await studio('execute',{command,params:{points:[[0,0],[1,1]]}})).isError);
  }
  assert.ok((await studio('save',{path:'Other.dwg'})).isError);
  assert.equal(h.writes.length,0);
  for(const args of [
    {command:'rectang',params:{p1:[10,10],p2:[90,60]}},
    {command:'circle',params:{center:[50,35],radius:10}},
    {command:'u'},{command:'redo'},{command:'zoom',params:{mode:'extents'}}]){
    assert.equal(data(await studio('execute',args)).entityCount,2);
    assert.equal(h.writes.at(-1).request.tool,'mcp__opencadstudio__execute');
  }
  assert.deepEqual(data(await studio('save',{path:source})),{path:source});
  assert.equal(h.state.linked,null);
  assert.deepEqual(data(await studio('open',{path:source})),{status:'Ready',path:source});
  assert.deepEqual(h.opens.at(-1),{path:'/workspace/'+source,app});
  const earlier=h.writes.length;
  h.attach(source,'cadcraft');
  assert.ok((await studio('execute',{command:'u'})).isError);
  assert.equal(h.writes.length,earlier);
  assert.equal(data(await h.call('inspect_drawing',{})).entityCount,2);
  assert.equal(h.writes.at(-1).request.tool,'mcp__cadcraft__inspect_drawing');
});

for(const [app,label] of [['cadcraft','CADCraft'],['opencadstudio','OpenCADStudio']]){
  for(const [name,args] of [['new_drawing',{metric:true}],['open',{path:source}]]){
    test(label+' '+name+' after closing the editor requires a fresh request',async t=>{
      const h=await fixture(t);
      await h.call('new_drawing',{metric:true},{app});
      const prior=h.state.linked;
      const linked=await h.call(name,args,{app});
      assert.equal(linked.isError,true);
      assert.equal(linked.content[0].text,'An editor is already linked. Keep it connected.');
      assert.equal(h.state.linked,prior);

      // Closing the editor after a manual save leaves the client with its old link.
      h.state.linked=null;
      const stale=await h.select(name,args,{app});
      assert.equal(stale.link,prior.link);
      const reply=await h.invoke(stale,h.signal,app);
      assert.equal(reply.link,null);
      assert.equal(reply.result.isError,true);
      assert.equal(reply.result.content[0].text,'The previous '+label+' link ended. No drawing was opened or created. Wait for a new request from the user.');
      assert.equal(await h.invoke(stale,h.signal,app),null);
      assert.equal(h.state.linked,null);
      assert.equal(h.opens.length,1);
      assert.equal(h.writes.length,0);

      // As in the stdio client, carry only the cleared link into the new call.
      const fresh=await h.select(name,args,{app,text:'Please try again.'});
      fresh.link=reply.link;
      const opened=await h.invoke(fresh,h.signal,app);
      assert.equal(data(opened.result).status,'Ready');
      assert.equal(h.state.linked.app,app);
      assert.equal(h.opens.length,2);
      assert.equal(h.writes.length,0);
    });
  }
}

test('PDF import accepts one account path on a fresh CADCraft drawing only',async t=>{
  const h=await fixture(t),pdf={path:'Projects/Café 42 – Shelf.PDF',page:2,scale:2,text:true,fills:false,lineweights:true};
  const run=(params,app='cadcraft')=>h.call('execute',{command:'pdfimport',params},{app});
  await h.call('new_drawing',{metric:true});
  for(const params of [pdf,{path:pdf.path}])assert.equal(data(await run(params)).entityCount,2);
  assert.deepEqual(h.writes[0].args,{command:'pdfimport',params:pdf});
  for(const patch of [{page:0},{page:1001},{page:1.1},{scale:0},{scale:'2'},{scale:-2},{scale:1e12},
    {fills:1},{text:null},{lineweights:'off'},{data:'xxx'},{password:'x'},{name:'extra'},
    ...['/workspace/a.pdf','../x.pdf','A//x.pdf','.cache/X.pdf','a.dxf','x.pdf\n','x.pdf?x','https://x/a.pdf'].map(path=>({path}))]){
    assert.equal((await run({...pdf,...patch})).isError,true,JSON.stringify(patch));
  }
  assert.equal(h.writes.length,2);
  const other=await fixture(t);
  await other.call('open',{path:source});
  assert.ok((await other.call('execute',{command:'pdfimport',params:pdf})).isError);
  assert.equal(other.writes.length,0);
  const studio=await fixture(t),app='opencadstudio';
  await studio.call('new_drawing',{metric:true},{app});
  assert.ok((await studio.call('execute',{command:'pdfimport',params:pdf},{app})).isError);
  assert.equal(studio.writes.length,0);
});

test('imported labels accept only a short literal lookup and a single plain text replacement',async t=>{
  const h=await fixture(t);
  await h.call('new_drawing',{metric:true});
  for(const attrs of [{command:'texts',params:{contains:'REV A'}},{command:'textedit',params:{handle:'1B',text:'Étagère 2'}}])
    assert.equal(data(await h.call('execute',attrs)).entityCount,2);
  for(const label of [null,1,'','  ','x\nY','A\\PZ','%%c','\u202eX','%<x>%','x'.repeat(129)]){
    assert.equal((await h.call('execute',{command:'texts',params:{contains:label}})).isError,true);
    assert.equal((await h.call('execute',{command:'textedit',params:{handle:'1B',text:label}})).isError,true);
  }
  for(const params of [{handle:'0',text:'B'},{handle:'XX',text:'B'},{handle:'1B',text:'B',expected:'A'}])
    assert.equal((await h.call('execute',{command:'textedit',params})).isError,true);
  assert.equal(h.writes.length,2);
});

test('a reopened DXF accepts literal label checks and keeps PDF edits disabled',async t=>{
  const h=await fixture(t);
  assert.equal(data(await h.call('open',{path:source})).status,'Ready');
  assert.equal(data(await h.call('execute',{command:'texts',params:{contains:'REV B'}})).entityCount,2);
  for(const [command,params] of [['texts',{contains:''}],['texts',{contains:'REV B',limit:2}],['textedit',{handle:'1B',text:'REV C'}]])
    assert.equal((await h.call('execute',{command,params})).isError,true);
  assert.equal(h.writes.length,1);
});

test('PDF print ratios pass through literally with a positive millimetre size check',async t=>{
  const h=await fixture(t),pdf={path:'Drawings/Plate.pdf',printedScale:'1:2',expectedSizeMm:[120,60]};
  await h.call('new_drawing',{metric:true});
  const run=params=>h.call('execute',{command:'pdfimport',params});
  assert.equal(data(await run(pdf)).entityCount,2);
  for(const patch of [{scale:0.5},{printedScale:'1:0'},{printedScale:'1:2\n'},{printedScale:'1:1000001'},{printedScale:'01:2'},
    {expectedSizeMm:[0,60]},{expectedSizeMm:'120x60'},{expectedSizeMm:[120]},{expectedSizeMm:[120,60,1]}])
    assert.equal((await run({...pdf,...patch})).isError,true,JSON.stringify(patch));
  assert.equal(h.writes.length,1);
});
