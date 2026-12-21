import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createChatEditor} from '../../gridcraft/webos/chat-editor.mjs';
import {appMcp,result,refused} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell} from '../desktop.mjs';
import {desktopMcp} from '../desktop-mcp.mjs';
import {weatherMcp} from '../weather-mcp.mjs';
import {fileAnswers,filesMcp} from '../files-mcp.mjs';
import {wordcraftMcp} from '../wordcraft-mcp.mjs';
import {gridcraftMcp} from '../gridcraft-mcp.mjs';

// Run in the pinned WebOS checkout with GRIDCRAFT_MCP_CATALOG and
// WORDCRAFT_MCP_CATALOG set to the respective built mcp-tools.json files.
// Only synthetic Files, Desktop and Responses data. No network or accounts.
const bytes=app=>readFileSync(process.env[app.toUpperCase()+'_MCP_CATALOG']);
const grid=bytes('gridcraft'),word=bytes('wordcraft');
// Optional synthetic 0.179 tools/list projection captured from the ARM64 CLI.
const native=process.env.GRIDCRAFT_MCP_NAMESPACE&&JSON.parse(readFileSync(process.env.GRIDCRAFT_MCP_NAMESPACE));
const source='/workspace/Documents/Invoices.xlsx',dest='/workspace/Documents/Final.xlsx';
const png='/workspace/Documents/Report.png';
const tool=(id,properties={})=>({id,description:id,parameters:{type:'object',properties}});
const message=(body,signal=new AbortController().signal)=>{
  const writes=[];
  return {args:[],signal,writes,stdin:new ReadableStream({start(controller){
    controller.enqueue(Buffer.from(JSON.stringify(body)+'\n'));controller.close();
  }}),stdout:new WritableStream({write(chunk){writes.push(chunk);}})};
};
function assets(t,reply) {
  globalThis.document={baseURI:'https://desktop.invalid/viewer/'};
  t.after(()=>{delete globalThis.document;});
  return t.mock.method(globalThis,'fetch',reply);
}

async function fixture(t){
  const lifetime=new AbortController(),{signal}=lifetime;
  t.after(()=>lifetime.abort());
  const send=assets(t,async url=>new Response(url.pathname==='/viewer/gridcraft/mcp-tools.json'?grid:word));
  const state={linked:null},opens=[],writes=[],marks=[],bills=[],auth=[];
  function attach(file='Untitled'){
    state.linked={app:'gridcraft',link:randomUUID(),window:'7',path:file,separateCursor:true};
    return {app:'gridcraft',window:'7',linked:true,status:'Ready',...(file==='Untitled'?{}:{path:'/workspace/'+file})};
  }
  const api={state:()=>state,catalog:()=>['weather','files','wordcraft','gridcraft'].map(id=>({id})),
    windowCommands:[tool('list_windows')],manageWindow:async()=>({windows:[]}),
    weather(){},wordcraft(){},newWordcraft(){},
    newGridcraft:async(signal,request)=>{opens.push({signal,request});return attach();},
    openDocument:async path=>{opens.push(path);return attach(path.slice(11));},
    dismissDocuments:()=>{state.documents=null;},
    gridcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      return {...result({name}),private:'never sent'};
    }};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=await gridcraftMcp(api,answers,signal);
  assert.equal(providers.length,1);
  const [url,opts]=send.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/viewer/gridcraft/mcp-tools.json');
  assert.deepEqual([opts.credentials,opts.redirect,opts.mode],['omit','error','same-origin']);
  const guest=appMcp([...providers,...await wordcraftMcp(api,answers,signal),...desktopMcp(api),
    ...filesMcp(api,tool('open_document',{file:{type:'string'}}),answers),
    ...weatherMcp(api,tool('forecast',{city:{type:'string'}}))],()=>true,signal);
  const invoke=async(body,stop,app='gridcraft')=>{
    const io=message(body,stop),code=await guest.commands[app+'_mcp'](io);
    if(code){assert.equal(io.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(io.writes).toString());
  };
  const listings={},tools=[];
  for(const app of ['gridcraft','wordcraft','desktop','files','weather']){
    const listed=listings[app]=await invoke({method:'tools/list'},signal,app);
    tools.push({type:'namespace',name:'mcp__'+app,tools:listed.result.tools.map(t=>
      ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))});
  }
  if(native){
    assert.equal(native.name,'mcp__gridcraft');
    assert.deepEqual(native.tools.map(t=>t.name),tools[0].tools.map(t=>t.name).sort());
    tools[0]=native;
  }
  let response;
  const run=randomUUID(),thread=randomUUID(),links={};
  const relay=webosCommand({run,lifetime:signal,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},mark:(...args)=>marks.push(args),bill:id=>bills.push(id),
    files:{async request(op,data){auth.push([op,data]);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},{app='gridcraft',final,status=200,text='Fixture'}={}){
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
    assert.deepEqual(marks.at(-1),[body.requestId,'Model',run,MODEL]);
    assert.equal(bills.at(-1),body.requestId);
    assert.equal(auth.at(-1)[0],'authorize');
    assert.equal(auth.at(-1)[1].digest,createHash('sha256').update(JSON.stringify(body)+'\n').digest('hex'));
    return {method:'tools/call',listing:listings[app].listing,providerCall:call_id,params:{name,arguments:args},
      request:{operation,tool:namespace+'__'+name},link:links[app]??null};
  }
  async function call(name,args,options){
    const app=options?.app??'gridcraft',p=await select(name,args,options);
    const answer=await invoke(p,signal,app);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,p.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/never sent|providerCall|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))links[app]=answer.link;
    return answer.result;
  }
  return {api,state,opens,writes,marks,attach,answers,guest,signal,listings,select,call,invoke,server:providers[0].server};
}

test('the exact 23 generated tools coexist with all other namespaces in fresh and resumed shells',async t=>{
  const h=await fixture(t),catalog=JSON.parse(grid);
  assert.equal(catalog.length,23);
  assert.deepEqual(h.listings.gridcraft.result.tools,catalog);
  assert.deepEqual(h.listings.wordcraft.result.tools,JSON.parse(word));
  assert.equal(h.marks.length+h.writes.length+h.opens.length,0);
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__gridcraft.*new_workbook.*list_windows.*read_range/);
    assert.doesNotMatch(config,/webos set LINK|grid-set-cell|grid-read-cells/);
    for(const app of Object.keys(h.listings))assert.equal(config.split('[mcp_servers.'+app+']').length,2);
    for(const {name} of catalog)
      assert.ok(config.includes('[mcp_servers.gridcraft.tools.'+name+']\napproval_mode = "approve"'));
  }
  assert.deepEqual(await h.call('agent_folders'),result({read_folder:'/workspace',write_folder:'/workspace'}));
  assert.deepEqual(await h.call('list_windows'),result({windows:[],scope:'linked window only'}));
  assert.deepEqual(await h.call('list_windows',{}, {app:'desktop'}),result({windows:[]}));
  assert.equal(h.writes.length+h.opens.length,0);
});

test('an unavailable or altered catalog disables only GridCraft',async t=>{
  const api={state:()=>({}),gridcraft(){},newGridcraft(){},openDocument(){},catalog:()=>[{id:'gridcraft'},{id:'wordcraft'}],
    wordcraft(){},newWordcraft(){}};
  const answers={take(){}},life=new AbortController();
  let reply;
  const send=assets(t,async url=>url.pathname.endsWith('/wordcraft/mcp-tools.json')?new Response(word):reply());
  assert.deepEqual(await gridcraftMcp({...api,newGridcraft:null},answers,life.signal),[]);
  assert.equal(send.mock.callCount(),0);
  for(reply of [()=>new Response(grid,{status:404}),()=>new Response(grid.toString()+' '),
      ()=>new Response('[]'),()=>{throw Error('offline');}]){
    const registrations=await gridcraftMcp(api,answers,life.signal);
    assert.deepEqual(registrations,[]);
    const guest=appMcp([...registrations,...await wordcraftMcp(api,answers,life.signal)],()=>true,life.signal);
    assert.deepEqual(Object.keys(guest.commands),['wordcraft_mcp']);
    assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,guest.config)[5],/mcp__gridcraft/);
  }
  reply=()=>{life.abort();return new Response(grid);};
  await assert.rejects(gridcraftMcp(api,answers,life.signal),{name:'AbortError'});
});

test('only a fresh matching completed provider call can create a workbook, once',async t=>{
  const h=await fixture(t);
  for(const options of [{status:403},{final:{name:'open_workbook'}},{final:{namespace:'mcp__desktop'}}])
    assert.equal(await h.invoke(await h.select('new_workbook',{},options)),null);
  const p=await h.select('new_workbook');
  assert.ok((await h.server({...p,request:Object.freeze(p.request)},h.signal)).result.isError);
  for(const bad of [{providerCall:'wrong'},{listing:h.listings.desktop.listing},
    {request:{...p.request,tool:'mcp__wordcraft__new_document'}},{params:{...p.params,arguments:{path:source}}}])
    assert.equal(await h.invoke({...p,...bad}),null);
  assert.equal(h.opens.length,0);
  const answer=await h.invoke(p);
  assert.deepEqual(answer.result,result({window:7,doc:7,active:true,path:null}));
  assert.equal(answer.link,h.state.linked.link);
  assert.deepEqual(h.opens[0].request,p.request);
  assert.ok(Object.isFrozen(h.opens[0].request));
  assert.equal(h.opens[0].signal.aborted,false);
  assert.equal(await h.invoke(p),null);
  assert.equal(h.opens.length,1);
});

test('competing editors, outstanding choices, a changed window or incomplete open cannot become a new link',async t=>{
  const h=await fixture(t);
  let count=0;
  for(const variation of [{status:'Launched'},{window:'8'},{file:source.slice(11)},{app:'files'},{linked:false}]){
    h.api.newGridcraft=async()=>{count++;return {...h.attach(variation.file),...variation};};
    assert.equal((await h.call('new_workbook')).isError,true);
    assert.equal((await h.call('new_workbook')).isError,true);
    h.state.linked=null;
  }
  h.state.documents={options:[]};
  assert.equal((await h.call('new_workbook')).isError,true);
  assert.equal(count,5);
  h.state.documents=null;
  h.state.linked={app:'wordcraft',link:'other'};
  assert.equal((await h.call('open_workbook',{path:source})).isError,true);
  assert.equal(h.opens.length,0);
});

test('open_workbook shares the Files chooser, consumes one literal answer and discards only its own cancelled offer',async t=>{
  const h=await fixture(t),options=['North','South'].map(folder=>({folder,path:'/workspace/'+folder+'/Costs.xlsx'}));
  const offer={options},status='Choose a document location';
  let searches=0,chosen=0;
  h.api.openDocument=async()=>{searches++;h.state.documents=offer;return {status,choices:options};};
  for(const path of ['Costs.xlsx',source+'.pdf','/workspace/.private/Costs.xlsx','/workspace/../Costs.xlsx',
    '/workspace/A\\Costs.xlsx','/workspace/A//Costs.xlsx','/workspace/A\u202e/Costs.xlsx'])
    assert.ok((await h.call('open_workbook',{path})).isError);
  assert.equal(searches,0);
  const ask=await h.call('open_workbook',{path:options[0].path});
  assert.deepEqual(ask._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.deepEqual(JSON.parse(ask.content[0].text),{status,choices:options});
  assert.ok((await h.call('new_workbook')).isError);
  assert.equal(h.opens.length,0);
  h.api.beginFileInput=()=>({offer:h.state.documents,async open(file,signal,thread,turn,index){
    signal.throwIfAborted();chosen++;
    assert.equal(index,1);
    assert.equal(file,options[1].path);
    h.state.documents=null;
    return h.attach(file.slice(11));
  }});
  h.answers.submitted();
  const answer=await h.call('open_workbook',{path:options[1].path},{text:'South'});
  assert.deepEqual(answer,result({window:7,doc:7,active:true,path:options[1].path}));
  assert.equal(chosen,1);
  assert.equal(searches,1);
  h.state.linked=null;
  await h.call('list_windows');
  h.answers.submitted();
  assert.ok((await h.call('open_workbook',{path:source},{text:options[0].path})).isError);
  assert.equal(searches,1);
  for(const replace of [false,true]){
    const stop=new AbortController();
    h.api.openDocument=async()=>{
      h.state.documents=replace?{options:structuredClone(options)}:offer;
      stop.abort();return {status,choices:options};
    };
    assert.equal(await h.invoke(await h.select('open_workbook',{path:source}),stop.signal),null);
    assert.equal(!!h.state.documents,replace);
  }
});

// Run the actual GridCraft browser writer. Only Desktop authorization, the
// storage receipt and the final engine command are synthetic.
async function writer(h){
  const grant=new WeakSet(),actions=[],cursor=[];
  const sheet={documentId:'1',instanceId:'editor',sessionId:'fixture',resourceId:source.slice(11),
    inputGeneration:0,revision:'1',sheet:'Sheet1',sheetIndex:0,selection:'K7',visibility:'Visible',
    protected:false,mode:'Ready',binding:'base'};
  const editor=createChatEditor({
    state:async()=>({...sheet}),generation:()=>sheet.inputGeneration,
    holdStep:()=>({settled:Promise.resolve(),release(){}}),
    authorize:async(candidate,target)=>target.documentId===sheet.documentId&&target.operation==='gridcraft-mcp'&&
      target.resourceId===sheet.resourceId&&grant.delete(candidate),
    mark:(owner,...selection)=>cursor.push(selection),
    async issue(owner,call,before,check){
      check();
      actions.push(call);
      const args=call.arguments;
      if(call.name==='save_workbook'){
        const path=args.path??source;
        if(path!==source)h.state.linked=null;
        return {...result({saved:true,path}),status:'saved',savedPath:path.slice(11),
          revision:sheet.revision,binding:sheet.binding};
      }
      if(call.name==='screenshot')return result({path:args.path,width:640,height:480});
      if(call.name==='set_cell')sheet.revision=String(Number(sheet.revision)+1);
      return {...result({name:call.name}),binding:'never sent'};
    }
  });
  const active=await editor.openWriter(h.signal,()=>!!h.state.linked,()=>{});
  h.api.gridcraft=async(link,name,args,signal,request)=>{
    const candidate=Object.freeze({});
    grant.add(candidate);
    h.writes.push({link,name,args,signal,request});
    const answer=await active.write('gridcraft-mcp',{name,arguments:args},candidate,()=>signal.throwIfAborted());
    if(answer.applied===false)h.state.linked.link=randomUUID();
    return answer;
  };
  return {sheet,actions,cursor};
}

test('the pinned writer receives typed cells, explicit ranges and frozen operations for all 23 tools',async t=>{
  const h=await fixture(t),f=await writer(h);
  const calls=[
    ['list_windows'],['agent_folders'],['open_workbook',{path:source}],
    ['inspect_workbook',{window:7,doc:7}],['list_commands'],['get_cell',{cell:'A1',doc:7}],
    ['read_range',{range:'A1:B2',formatted:true,window:7}],['select',{range:'B2:C2'}],
    ['write_range',{range:'A1:B2',values:[['Total',2],[true,null]]}],
    ['set_cell',{cell:'D3',input:0}],['set_cell',{cell:'A2',input:false}],
    ['set_cell',{cell:'B3',input:'=SUM(B1:B2)'}],
    ['execute_command',{command:'cell.set',params:{cell:'C2',input:3}}],
    ['evaluate_formula',{formula:'=1+2'}],['list_functions',{search:'SUM'}],
    ['format_range',{range:'B1:B2',bold:true}],['sort_range',{range:'A1:B3',keys:['B desc'],header:true}],
    ['filter',{range:'A1:B3',column:'B',values:[1,'two',false]}],
    ['filter',{range:'A1:B3',column:'B',clear:true}],['create_table',{range:'A1:B3',header:true}],
    ['insert_chart',{type:'column',range:'A1:B3'}],['undo',{steps:1}],['redo'],
    ['screenshot',{path:png}],['save_workbook'],['save_workbook',{path:dest}],['new_workbook']
  ];
  assert.deepEqual(new Set(calls.map(([name])=>name)),new Set(JSON.parse(grid).map(t=>t.name)));
  for(const [name,args={}] of calls){
    const before=h.writes.length,answer=await h.call(name,args);
    assert.equal(answer.isError,false,name);
    if(name==='save_workbook')assert.deepEqual(answer,result({saved:true,path:args.path??source}));
    if(name==='screenshot')assert.deepEqual(answer,result({path:png,width:640,height:480}));
    if(['list_windows','agent_folders','new_workbook','open_workbook'].includes(name))continue;
    assert.equal(h.writes.length,before+1);
    const sent=h.writes[before],{window,doc,...input}=args;
    assert.deepEqual(sent.args,input);
    assert.equal(sent.request.tool,'mcp__gridcraft__'+name);
    assert.ok(Object.isFrozen(sent.request));
    assert.deepEqual(Object.keys(sent.request).sort(),['operation','tool']);
    assert.deepEqual(f.actions.at(-1),{name,arguments:input});
  }
  assert.equal(f.sheet.selection,'K7');
  assert.deepEqual(f.cursor[0],['Sheet1','B2:C2']);
  assert.equal(h.opens.length,2);
});

test('other workbooks, guessed links, invalid cell types and non-XLSX targets never reach the writer',async t=>{
  const h=await fixture(t);
  h.attach(source.slice(11));
  const unissued=await h.select('set_cell',{cell:'A1',input:1});
  assert.ok((await h.invoke({...unissued,link:h.state.linked.link})).result.isError);
  assert.deepEqual(await h.call('list_windows'),result({windows:[{window:7,doc:7,active:true,path:source}],scope:'linked window only'}));
  for(const [name,args] of [
    ['set_cell',{cell:'A1',input:null}],['set_cell',{cell:'A1',input:{}}],['set_cell',{cell:'A1',input:['word']}],
    ['filter',{range:'A1:B3',column:'A',values:[null]}],['write_range',{range:'B1',values:[[{text:'x'}]]}],
    ['write_range',{range:'B1',values:[[['x']]]}],['sort_range',{range:'A1:B3',keys:[],header:false}],
    ['set_cell',{cell:'A1',input:'test',window:6}],['get_cell',{cell:'A1',doc:0}],
    ['get_cell',{cell:'A1',window:7,doc:1}],['undo',{steps:2}],['redo',{steps:true}],
    ['set_cell',{cell:'A1',input:'value',sheet:'other'}],['save_workbook',{path:png}],
    ['save_workbook',{path:'/workspace/../Costs.xlsx'}],['screenshot',{path:source}],
    ['screenshot',{path:'/workspace/.internal/a.png'}]
  ])assert.equal((await h.call(name,args)).isError,true,name);
  const original=h.state.linked;
  for(const change of [{window:'8'},{app:'wordcraft'},{link:randomUUID()},{separateCursor:false},{path:'Other.xlsx'}]){
    h.state.linked=original;
    await h.call('list_windows');
    h.state.linked={...original,...change};
    assert.ok((await h.call('set_cell',{cell:'A1',input:'test'})).isError);
  }
  assert.equal(h.writes.length,0);
});

test('a human change requires a fresh linked-window listing and a real read before another edit',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('open_workbook',{path:source});
  f.sheet.revision='2';
  const edit=()=>h.call('set_cell',{cell:'B1',input:5});
  const first=await edit();
  assert.ok(first.isError);
  assert.match(first.content[0].text,/list_windows/);
  assert.ok((await edit()).isError);
  assert.equal(h.writes.length,1);
  await h.call('list_windows');
  assert.ok((await edit()).isError);
  await h.call('list_windows');
  assert.equal((await h.call('read_range',{range:'B1'})).isError,false);
  assert.equal((await edit()).isError,false);
  assert.deepEqual(f.actions.map(x=>x.name),['read_range','set_cell']);
  f.sheet.sheetIndex++;
  assert.ok((await edit()).isError);
  assert.equal(f.actions.length,2);
});

test('unsafe commands and sheet jumps are refused by the same native writer without a shell retry',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('open_workbook',{path:source});
  for(const [name,args] of [
    ['read_range',{range:'A1',sheet:'Other'}],['write_range',{range:'A1:B2',values:[[1,2],[3]]}],
    ['get_cell',{cell:'Sheet2!A1'}],['read_range',{range:'A1:Z10'}],
    ['execute_command',{command:'file.open',params:{path:'Other.xlsx'}}],
    ['execute_command',{command:'cell.set',params:{cell:'A1',input:'x',doc:3}}],
    ['set_cell',{cell:'A1',input:'=INDIRECT("B2")'}]
  ]){
    await h.call('list_windows');
    assert.ok((await h.call(name,args)).isError);
  }
  assert.deepEqual(f.actions,[]);
});

test('unconfirmed saves and wrong screenshot receipts cannot report success or leak internal output',async t=>{
  const h=await fixture(t);
  await h.call('new_workbook');
  assert.ok((await h.call('save_workbook')).isError);
  assert.equal(h.writes.length,0);
  h.attach(source.slice(11));
  let attempts=0;
  for(const [name,args,answer] of [
    ['save_workbook',{},()=>refused('Conflict')],
    ['save_workbook',{},()=>result({saved:true,path:source})],
    ['save_workbook',{},()=>({...result({saved:true,path:source}),status:'saved',savedPath:'Other.xlsx'})],
    ['save_workbook',{},()=>({...result({saved:true,path:dest}),status:'saved',savedPath:source.slice(11)})],
    ['save_workbook',{path:dest},()=>({...result({saved:true,path:dest}),status:'saved',savedPath:dest.slice(11)})],
    ['save_workbook',{},()=>{throw Error('never sent');}],
    ['screenshot',{path:png},()=>result({path:'wrong.png',width:10,height:10})],
    ['screenshot',{path:png},()=>result({path:png,width:0,height:10})],
    ['screenshot',{path:png},()=>({isError:false,content:[{type:'image',mimeType:'image/png',data:'never sent'}]})],
    ['inspect_workbook',{},()=>{h.state.linked=null;return result('never sent');}]
  ]){
    await h.call('list_windows');
    h.api.gridcraft=async()=>{attempts++;return answer();};
    const before=attempts;
    assert.ok((await h.call(name,args)).isError);
    assert.equal(attempts,before+1);
  }
});

test('interrupted write cannot deliver, reopen or use the same operation twice',async t=>{
  const h=await fixture(t);
  await h.call('open_workbook',{path:source});
  const stop=new AbortController(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  let calls=0;
  h.api.gridcraft=async(link,name,args,signal)=>{calls++;started.resolve(signal);return finish.promise;};
  const command=await h.select('set_cell',{cell:'A1',input:'value'});
  const dispatched=h.invoke(command,stop.signal),active=await started.promise;
  stop.abort();
  assert.ok(active.aborted);
  finish.resolve(result('never sent'));
  assert.equal(await dispatched,null);
  assert.equal(await h.invoke(command),null);
  assert.equal(calls,1);
  assert.equal(h.opens.length,1);
});

test('a cancelled late writer cannot retire a newly listed workbook',async t=>{
  const h=await fixture(t);
  await h.call('open_workbook',{path:source});
  const stop=new AbortController(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  const ready=h.api.gridcraft;
  h.api.gridcraft=async()=>{started.resolve();return finish.promise;};
  const request=await h.select('set_cell',{cell:'A1',input:1});
  const old=h.invoke(request,stop.signal);
  await started.promise;
  stop.abort();
  h.api.gridcraft=ready;
  h.attach('Documents/Next.xlsx');
  assert.equal((await h.call('list_windows')).isError,false);
  finish.resolve(result('never sent'));
  assert.equal(await old,null);
  assert.deepEqual(await h.call('get_cell',{cell:'A1'}),result({name:'get_cell'}));
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].link,h.state.linked.link);
});

test('a one-cell read accepts equivalent A1 endpoints and retains the original writer',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('new_workbook');
  const linked=h.state.linked;
  const read=args=>h.call('read_range',args);
  assert.equal((await read({range:'B3:B3',window:Number(linked.window),formatted:true})).isError,false);
  assert.equal((await read({range:'B3'})).isError,false);
  assert.equal((await read({range:'B3:C3',formulas:true})).isError,false);
  assert.equal(h.state.linked,linked);
  assert.deepEqual(f.actions.map(call=>call.arguments),[
    {range:'B3',formatted:true},{range:'B3'},{range:'B3:C3',formulas:true},
  ]);
  assert.ok((await read({range:'B3:B3',window:Number(linked.window)+1})).isError);
  assert.equal(f.actions.length,3);
});
