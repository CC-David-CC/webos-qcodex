import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {editor} from '../../deckcraft/webos/mcp.mjs';
import {appsPanel} from '../apps-panel.mjs';
import {gridcraftMcp} from '../gridcraft-mcp.mjs';
import {appMcp,result,refused} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell,desktopRequest} from '../desktop.mjs';
import {desktopMcp} from '../desktop-mcp.mjs';
import {weatherMcp} from '../weather-mcp.mjs';
import {fileAnswers,filesMcp} from '../files-mcp.mjs';
import {wordcraftMcp} from '../wordcraft-mcp.mjs';
import {deckcraftMcp} from '../deckcraft-mcp.mjs';

// Run in the pinned WebOS checkout with DECKCRAFT_MCP_CATALOG, GRIDCRAFT_MCP_CATALOG and
// WORDCRAFT_MCP_CATALOG set to the respective built mcp-tools.json files.
// Only synthetic Files, Desktop and Responses data. No network or accounts.
const bytes=app=>readFileSync(process.env[app.toUpperCase()+'_MCP_CATALOG']);
const deck=bytes('deckcraft'),grid=bytes('gridcraft'),word=bytes('wordcraft');
// Optional synthetic 0.179 tools/list projection captured from the CLI.
const native=process.env.DECKCRAFT_MCP_NAMESPACE&&JSON.parse(readFileSync(process.env.DECKCRAFT_MCP_NAMESPACE));
const source='/workspace/Documents/Proposal.pptx',dest='/workspace/Documents/Final.pptx';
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
  const send=assets(t,async url=>new Response(url.pathname==='/viewer/deckcraft/mcp-tools.json'?deck:url.pathname==='/viewer/gridcraft/mcp-tools.json'?grid:word));
  const state={linked:null},opens=[],writes=[],marks=[],bills=[],auth=[];
  function attach(file='Untitled'){
    state.linked={app:'deckcraft',link:randomUUID(),window:'7',path:file,separateCursor:true};
    return {app:'deckcraft',window:'7',linked:true,status:'Ready',...(file==='Untitled'?{}:{path:'/workspace/'+file})};
  }
  const api={state:()=>state,catalog:()=>['weather','files','wordcraft','gridcraft','deckcraft'].map(id=>({id})),
    windowCommands:[tool('list_windows')],manageWindow:async()=>({windows:[]}),
    weather(){},wordcraft(){},newWordcraft(){},gridcraft(){},newGridcraft(){},
    newDeckcraft:async(signal,request)=>{opens.push({signal,request});return attach();},
    openDocument:async path=>{opens.push(path);return attach(path.slice(11));},
    dismissDocuments:()=>{state.documents=null;},
    deckcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      return {...result({name}),private:'never sent'};
    }};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=await deckcraftMcp(api,answers,signal);
  assert.equal(providers.length,1);
  const [url,opts]=send.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/viewer/deckcraft/mcp-tools.json');
  assert.deepEqual([opts.credentials,opts.redirect,opts.mode],['omit','error','same-origin']);
  const guest=appMcp([...providers,...await gridcraftMcp(api,answers,signal),...await wordcraftMcp(api,answers,signal),...desktopMcp(api),
    ...filesMcp(api,tool('open_document',{file:{type:'string'}}),answers),
    ...weatherMcp(api,tool('forecast',{city:{type:'string'}}))],()=>true,signal);
  const invoke=async(body,stop,app='deckcraft')=>{
    const io=message(body,stop),code=await guest.commands[app+'_mcp'](io);
    if(code){assert.equal(io.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(io.writes).toString());
  };
  const listings={},tools=[];
  for(const app of ['deckcraft','gridcraft','wordcraft','desktop','files','weather']){
    const listed=listings[app]=await invoke({method:'tools/list'},signal,app);
    tools.push({type:'namespace',name:'mcp__'+app,tools:listed.result.tools.map(t=>
      ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))});
  }
  if(native){
    assert.equal(native.name,'mcp__deckcraft');
    const normalize=(key,value)=>{
      if(key==='minimum'||key==='maxItems')return;
      if(value?.type==='object'&&!value.properties)return {...value,properties:{}};
      return value;
    };
    const expected=tools[0].tools.map(t=>({...t,strict:false,parameters:JSON.parse(JSON.stringify(t.parameters,normalize))}));
    assert.deepEqual(native.tools,expected.sort((a,b)=>a.name<b.name?-1:1));
    tools[0]=native;
  }
  let response;
  const run=randomUUID(),thread=randomUUID(),links={};
  const relay=webosCommand({run,lifetime:signal,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},mark:(...args)=>marks.push(args),bill:id=>bills.push(id),
    files:{async request(op,data){auth.push([op,data]);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},{app='deckcraft',final,status=200,text='Fixture'}={}){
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
    const app=options?.app??'deckcraft',p=await select(name,args,options);
    const answer=await invoke(p,signal,app);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,p.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/never sent|providerCall|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))links[app]=answer.link;
    return answer.result;
  }
  return {api,state,opens,writes,marks,attach,answers,guest,signal,listings,select,call,invoke,server:providers[0].server};
}

test('the exact 27 generated tools coexist with all other namespaces in fresh and resumed shells',async t=>{
  const h=await fixture(t),catalog=JSON.parse(deck);
  assert.equal(catalog.length,27);
  assert.deepEqual(h.listings.deckcraft.result.tools,catalog);
  assert.deepEqual(h.listings.wordcraft.result.tools,JSON.parse(word));
  assert.deepEqual(h.listings.gridcraft.result.tools,JSON.parse(grid));
  assert.equal(h.marks.length+h.writes.length+h.opens.length,0);
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__deckcraft.*new_presentation.*inspect_document.*inspect_slide/);
    assert.match(config,/explicitly asked to undo a human edit.*latestHumanEdit.label.*undo_human_edit once/);
    assert.match(config,/Separate is the default.*historyScope is everyone/);

    for(const app of Object.keys(h.listings))assert.equal(config.split('[mcp_servers.'+app+']').length,2);
    for(const {name} of catalog)
      assert.ok(config.includes('[mcp_servers.deckcraft.tools.'+name+']\napproval_mode = "approve"'));
  }
  assert.deepEqual(await h.call('agent_folders'),result({read_folder:'/workspace',write_folder:'/workspace'}));
  assert.ok((await h.call('inspect_document')).isError);
  assert.deepEqual(await h.call('list_windows',{}, {app:'desktop'}),result({windows:[]}));
  assert.equal(h.writes.length+h.opens.length,0);
});

test('an unavailable or altered catalog disables only DeckCraft',async t=>{
  const api={state:()=>({}),deckcraft(){},newDeckcraft(){},openDocument(){},catalog:()=>[{id:'deckcraft'},{id:'wordcraft'}],
    wordcraft(){},newWordcraft(){}};
  const answers={take(){}},life=new AbortController();
  let reply;
  const send=assets(t,async url=>url.pathname.endsWith('/wordcraft/mcp-tools.json')?new Response(word):reply());
  assert.deepEqual(await deckcraftMcp({...api,newDeckcraft:null},answers,life.signal),[]);
  assert.equal(send.mock.callCount(),0);
  for(reply of [()=>new Response(deck,{status:404}),()=>new Response(deck.toString()+' '),
      ()=>new Response('[]'),()=>{throw Error('offline');}]){
    const registrations=await deckcraftMcp(api,answers,life.signal);
    assert.deepEqual(registrations,[]);
    const guest=appMcp([...registrations,...await wordcraftMcp(api,answers,life.signal)],()=>true,life.signal);
    assert.deepEqual(Object.keys(guest.commands),['wordcraft_mcp']);
    assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,guest.config)[5],/mcp__deckcraft/);
  }
  reply=()=>{life.abort();return new Response(deck);};
  await assert.rejects(deckcraftMcp(api,answers,life.signal),{name:'AbortError'});
});

test('only a fresh matching completed provider call can create a presentation, once',async t=>{
  const h=await fixture(t);
  for(const options of [{status:403},{final:{name:'open_presentation'}},{final:{namespace:'mcp__desktop'}}])
    assert.equal(await h.invoke(await h.select('new_presentation',{},options)),null);
  const p=await h.select('new_presentation');
  assert.ok((await h.server({...p,request:Object.freeze(p.request)},h.signal)).result.isError);
  for(const bad of [{providerCall:'wrong'},{listing:h.listings.desktop.listing},
    {request:{...p.request,tool:'mcp__wordcraft__new_document'}},{params:{...p.params,arguments:{path:source}}}])
    assert.equal(await h.invoke({...p,...bad}),null);
  assert.equal(h.opens.length,0);
  const answer=await h.invoke(p);
  assert.deepEqual(answer.result,result({linked:true,path:null}));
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
    h.api.newDeckcraft=async()=>{count++;return {...h.attach(variation.file),...variation};};
    assert.equal((await h.call('new_presentation')).isError,true);
    assert.equal((await h.call('new_presentation')).isError,true);
    h.state.linked=null;
  }
  h.state.documents={options:[]};
  assert.equal((await h.call('new_presentation')).isError,true);
  assert.equal(count,5);
  h.state.documents=null;
  h.state.linked={app:'wordcraft',link:'other'};
  assert.equal((await h.call('open_presentation',{path:source})).isError,true);
  assert.equal(h.opens.length,0);
});

test('open_presentation shares the Files chooser, consumes one literal answer and discards only its own cancelled offer',async t=>{
  const h=await fixture(t),options=['North','South'].map(folder=>({folder,path:'/workspace/'+folder+'/Proposal.pptx'}));
  const offer={options},status='Choose a document location';
  let searches=0,chosen=0;
  h.api.openDocument=async()=>{searches++;h.state.documents=offer;return {status,choices:options};};
  for(const path of ['Proposal.pptx',source+'.pdf','/workspace/.private/Proposal.pptx','/workspace/../Proposal.pptx',
    '/workspace/A\\Proposal.pptx','/workspace/A//Proposal.pptx','/workspace/A\u202e/Proposal.pptx'])
    assert.ok((await h.call('open_presentation',{path})).isError);
  assert.equal(searches,0);
  const ask=await h.call('open_presentation',{path:options[0].path});
  assert.deepEqual(ask._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.deepEqual(JSON.parse(ask.content[0].text),{status,choices:options});
  assert.ok((await h.call('new_presentation')).isError);
  assert.equal(h.opens.length,0);
  h.api.beginFileInput=()=>({offer:h.state.documents,async open(file,signal,thread,turn,index){
    signal.throwIfAborted();chosen++;
    assert.equal(index,1);
    assert.equal(file,options[1].path);
    h.state.documents=null;
    return h.attach(file.slice(11));
  }});
  h.answers.submitted();
  const answer=await h.call('open_presentation',{path:options[1].path},{text:'South'});
  assert.deepEqual(answer,result({linked:true,path:options[1].path}));
  assert.equal(chosen,1);
  assert.equal(searches,1);
  h.state.linked=null;
  await h.call('inspect_document');
  h.answers.submitted();
  assert.ok((await h.call('open_presentation',{path:source},{text:options[0].path})).isError);
  assert.equal(searches,1);
  for(const replace of [false,true]){
    const stop=new AbortController();
    h.api.openDocument=async()=>{
      h.state.documents=replace?{options:structuredClone(options)}:offer;
      stop.abort();return {status,choices:options};
    };
    assert.equal(await h.invoke(await h.select('open_presentation',{path:source}),stop.signal),null);
    assert.equal(!!h.state.documents,replace);
  }
});

// The real DeckCraft editor enforces selection, revision, writer lifetime,
// argument restrictions and one-use candidate checks. Storage and engine
// receipts here are synthetic.
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image={type:'image',mimeType:'image/png',data:pixel};
const latest={label:'Add shape',editId:'1-8-3'};
const capture=slide=>({isError:false,content:[{...image,host:'never sent'},...result({width:1,height:1,slide}).content]});
async function writer(h){
  const grants=new WeakSet(),actions=[],marks=[];
  const state={documentId:'1',instanceId:'editor',sessionId:'fixture',resourceId:source.slice(11),
    generation:0,revision:'8',binding:'base'};
  const service=editor({
    read:async()=>({...state}),generation:()=>state.generation,
    holdStep:()=>({settled:Promise.resolve(),release(){}}),
    authorize:async(candidate,target)=>target.documentId===state.documentId&&target.operation==='deckcraft-mcp'&&
      target.resourceId===state.resourceId&&grants.delete(candidate),
    mark:(owner,label)=>marks.push(label),release(){},
    async issue(owner,call,before,check){
      check();
      actions.push(call);
      const args=call.arguments;
      if(call.name==='save_presentation'){
        const path=args.path??source;
        if(path!==source)h.state.linked=null;
        return {...result({saved:true,path}),status:'saved',savedPath:path.slice(11),state:{...state}};
      }
      if(call.name==='screenshot'||call.name==='render_slide')return capture(args.slide);
      if(call.name==='export')return result({path:args.path,width:1,height:1,slide:args.slide,host:'never sent'});
      if(call.name==='inspect_document')return result({historyScope:'mine',latestHumanEdit:latest});
      if(call.name==='set_text')state.revision=String(Number(state.revision)+1);
      return {...result({name:call.name}),cursor:{slide:0,shapes:[5]},binding:'never sent'};
    }
  });
  const active=await service.openWriter(h.signal,()=>!!h.state.linked,()=>{});
  h.api.deckcraft=async(link,name,args,signal,request)=>{
    const candidate=Object.freeze({});
    grants.add(candidate);
    h.writes.push({link,name,args,signal,request,candidate});
    const answer=await active.write('deckcraft-mcp',{name,arguments:args},candidate,()=>signal.throwIfAborted());
    if(answer.applied===false){
      h.state.linked.link=randomUUID();
      return {...answer,link:h.state.linked.link};
    }
    return answer;
  };
  return {active,state,actions,marks};
}

test('all 27 registered names use the native writer or the guarded presentation openers',async t=>{
  const h=await fixture(t),f=await writer(h);
  const calls=[
    ['agent_folders'],['open_presentation',{path:source}],
    ['inspect_document'],['undo_human_edit',{editId:latest.editId}],['inspect_slide',{index:0}],
    ['list_commands'],['run_command',{command:'slide.notes',params:{slideId:1,text:'Footnotes'}}],
    ['run_command',{command:'edit.undo'}],['run_command',{command:'edit.redo'}],
    ['batch',{commands:[{command:'slide.inspect',params:{index:0}}]}],
    ['add_slide',{title:'Forecast'}],['go_to_slide',{index:1}],
    ['add_shape',{preset:'rect',x:10,y:20,w:30,h:40}],['add_text_box',{x:10,y:20,w:30,text:'Report'}],
    ['set_text',{id:1,text:'Revision'}],['insert_picture',{data:pixel}],
    ['insert_table',{rows:1,cols:2,data:[['Forecast','Date']]}],
    ['insert_chart',{categories:['Q1'],series:[{name:'A',values:[1]}]}],
    ['select',{ids:[5],range:{anchor:[0,1],caret:[0,1]}}],['call_app',{method:'ui.inspect'}],
    ['pointer',{events:[{kind:'down',x:1,y:1},{kind:'up',x:1,y:1}]}],
    ['key',{key:'Tab'}],['select_tool',{tool:'select'}],['type_text',{text:'More'}],
    ['render_slide',{slide:0,scale:1}],['screenshot'],['export',{slide:0,path:png,format:'png'}],
    ['save_presentation'],['save_presentation',{path:dest}],['new_presentation']
  ];
  assert.deepEqual(new Set(calls.map(([name])=>name)),new Set(JSON.parse(deck).map(t=>t.name)));
  const receipts=new Set();
  for(const [name,args={}] of calls){
    const before=h.writes.length,answer=await h.call(name,args);
    assert.equal(answer.isError,false,name);
    if(name==='save_presentation'){
      assert.deepEqual(answer,result({saved:true,path:args.path??source}));
      assert.equal(!!h.state.linked,!args.path);
    }
    if(name==='screenshot'||name==='render_slide'){
      assert.deepEqual(answer.content,[image,...result({width:1,height:1,slide:args.slide}).content]);
    }
    if(name==='export')assert.deepEqual(answer,result({width:1,height:1,slide:0,path:png}));
    if(['agent_folders','new_presentation','open_presentation'].includes(name))continue;
    assert.equal(h.writes.length,before+1);
    const sent=h.writes[before];
    assert.deepEqual(sent.args,args);
    assert.equal(sent.request.tool,'mcp__deckcraft__'+name);
    assert.ok(Object.isFrozen(sent.request));
    assert.deepEqual(Object.keys(sent.request).sort(),['operation','tool']);
    assert.ok(!receipts.has(sent.request.operation));
    receipts.add(sent.request.operation);
    assert.deepEqual(f.actions.at(-1),{name,arguments:args});
  }
  assert.equal(h.opens.length,2);
  assert.ok(f.marks.includes('Agent using its own cursor'));
  assert.ok(f.marks.includes('Agent on slide 1 · shapes 5'));
  await assert.rejects(f.active.write('deckcraft-mcp',f.actions[0],h.writes[0].candidate,()=>{}));
});

test('only inspect_document can acquire a Files link, with no guessed, rotated or mismatched target',async t=>{
  const h=await fixture(t);
  assert.equal((await h.call('open_document',{file:source},{app:'files'})).isError,false);
  const edit=()=>h.call('set_text',{id:1,text:'Test'});
  assert.ok((await edit()).isError);
  const p=await h.select('inspect_document');
  assert.ok((await h.invoke({...p,link:h.state.linked.link})).result.isError);
  assert.equal(h.writes.length,0);
  assert.equal((await h.call('inspect_document')).isError,false);
  assert.equal((await edit()).isError,false);
  const first=h.state.linked;
  for(const delta of [{app:'wordcraft'},{window:'8'},{link:randomUUID()},{path:'Elsewhere.pptx'},{separateCursor:false}]){
    h.state.linked={...first,...delta};
    const before=h.writes.length;
    assert.ok((await edit()).isError);
    assert.equal(h.writes.length,before);
    h.state.linked=first;
    assert.equal((await h.call('inspect_document')).isError,false);
  }
  assert.equal(h.opens.length,1);
});

test('human edits and selection movement interrupt stale work until a fresh document read',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('open_presentation',{path:source});
  f.state.revision='9';
  const edit=()=>h.call('set_text',{id:1,text:'Report'});
  assert.match((await edit()).content[0].text,/inspect_document/);
  assert.ok((await edit()).isError);
  assert.equal(h.writes.length,1);
  await h.call('inspect_document');
  assert.equal((await edit()).isError,false);
  f.state.generation++;
  const type=()=>h.call('type_text',{text:'More'});
  assert.ok((await type()).isError);
  assert.ok((await type()).isError);
  await h.call('inspect_document');
  assert.equal((await type()).isError,false);
  assert.deepEqual(f.actions.map(x=>x.name),['inspect_document','set_text','inspect_document','type_text']);
});

test('only the last inspected human edit on this link can be undone once',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('open_presentation',{path:source});
  const undo=(editId=latest.editId)=>h.call('undo_human_edit',{editId},{text:'Undo my most recent edit.'});
  assert.ok((await undo()).isError);
  await h.call('inspect_document');
  assert.ok((await undo('1-8-2')).isError);
  assert.ok((await undo()).isError);
  await h.call('inspect_document');
  await h.call('set_text',{id:1,text:'Report'});
  assert.ok((await undo()).isError);
  await h.call('inspect_document');
  f.state.revision='10';
  assert.ok((await undo()).isError);
  await h.call('inspect_document');
  assert.equal((await undo()).isError,false);
  assert.ok((await undo()).isError);
  assert.equal(f.actions.filter(x=>x.name==='undo_human_edit').length,1);
});

test('refuse unrelated commands, stale IDs, malformed selections and invalid destinations',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('open_presentation',{path:source});
  for(const [name,args] of [
    ['run_command',{command:'file.open',params:{path:source}}],['run_command',{command:'edit.historyMode'}],
    ['run_command',{command:'edit.undoHuman',params:{editId:latest.editId}}],
    ['run_command',{command:'edit.undo',params:{all:true}}],['call_app',{method:'file.new'}],
    ['select',{ids:[1],range:{anchor:[0,0,0],caret:[0,0]}}],['set_text',{id:1,text:'test',window:8}],
    ['key',{key:'Z',mods:{cmd:true}}],['pointer',{events:[{kind:'down',x:1,y:2}]}],
    ['batch',{commands:[{command:'edit.undo'}]}],['render_slide',{slide:-1}],
    ['export',{slide:0,path:png,format:'pdf'}],['export',{path:png}],['export',{slide:1,path:source}],
    ['export',{slide:0,path:'/workspace/.private/a.png'}],['save_presentation',{path:png}],
    ['save_presentation',{path:'/workspace/../Other.pptx'}]
  ]){
    await h.call('inspect_document');
    assert.ok((await h.call(name,args)).isError,name);
  }
  assert.ok(f.actions.every(a=>a.name==='inspect_document'));
});

test('failed or contradictory saves, image blocks and export receipts cannot report success',async t=>{
  const h=await fixture(t);
  await h.call('new_presentation');
  assert.ok((await h.call('save_presentation')).isError);
  assert.equal(h.writes.length,0);
  const ready=h.api.deckcraft;
  const save=(path=source)=>({...result({saved:true,path}),status:'saved',savedPath:path.slice(11)});
  for(const [name,args,answer] of [
    ['save_presentation',{},()=>refused('Conflict')],
    ['save_presentation',{},()=>result({saved:true,path:source})],
    ['save_presentation',{},()=>({...save(),savedPath:dest.slice(11)})],
    ['save_presentation',{},()=>({...save(),isError:true})],
    ['save_presentation',{},()=>({...save(dest),savedPath:source.slice(11)})],
    ['save_presentation',{path:dest},()=>save(dest)],
    ['save_presentation',{path:dest},()=>{h.state.linked={app:'gridcraft'};return save(dest);}],
    ['save_presentation',{},()=>{h.state.linked=null;return save();}],
    ['save_presentation',{},()=>{throw Error('never sent');}],
    ['screenshot',{},()=>result({width:1,height:1})],
    ['screenshot',{},()=>capture(0)],
    ['screenshot',{},()=>({isError:false,content:[{...image,data:'never sent'},result({width:1,height:1}).content[0]]})],
    ['render_slide',{slide:0},()=>capture(1)],
    ['inspect_slide',{},()=>capture(0)],
    ['export',{path:png,slide:0},()=>result({width:1,height:1,path:dest,slide:0})],
    ['export',{path:png,slide:0},()=>result({width:0,height:1,path:png,slide:0})],
    ['export',{path:png,slide:0},()=>result({width:1,height:1,path:png,slide:1})],
    ['inspect_document',{},()=>result(null)],
    ['inspect_document',{},()=>{h.state.linked=null;return result({host:'never sent'});}]
  ]){
    h.api.deckcraft=ready;
    h.attach(source.slice(11));
    const refresh=await h.call('inspect_document');
    if(refresh.isError)assert.equal((await h.call('inspect_document')).isError,false);
    let attempts=0;
    h.api.deckcraft=async()=>{attempts++;return answer();};
    assert.ok((await h.call(name,args)).isError,name);
    assert.equal(attempts,1);
  }
});

test('a cancelled late command cannot replay or retire another inspected presentation',async t=>{
  const h=await fixture(t);
  await h.call('open_presentation',{path:source});
  const stop=new AbortController(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  const ready=h.api.deckcraft;
  h.api.deckcraft=async(link,name,args,signal)=>{started.resolve(signal);return finish.promise;};
  const request=await h.select('add_slide',{title:'Late'});
  const old=h.invoke(request,stop.signal),active=await started.promise;
  stop.abort();
  assert.ok(active.aborted);
  h.api.deckcraft=ready;
  h.attach(dest.slice(11));
  assert.ok((await h.call('inspect_document')).isError);
  assert.equal((await h.call('inspect_document')).isError,false);
  finish.resolve(result('never sent'));
  assert.equal(await old,null);
  assert.equal(await h.invoke(request),null);
  assert.deepEqual(await h.call('inspect_slide'),result({name:'inspect_slide'}));
  assert.equal(h.writes.length,2);
  assert.ok(h.writes.every(w=>w.link===h.state.linked.link));
});

test('the terminal offers no generic commands or history buttons for the linked deck',async t=>{
  const h=await fixture(t);
  h.attach();
  const link=h.state.linked.link;
  let calls=0,paint;
  h.api.run=h.api.tools=h.api.history=()=>calls++;
  const help=await desktopRequest(h.api,['help'],h.signal);
  assert.match(help,/\.pptx/);
  assert.match(help,/In DeckCraft, use the presentation’s Undo menu/);
  assert.match(await desktopRequest(h.api,['tools',link],h.signal),/DeckCraft/);
  for(const command of [['undo'],['redo'],['call','deckcraft-mcp','{}'],['read']])
    await assert.rejects(desktopRequest(h.api,[command[0],link,...command.slice(1)],h.signal),/DeckCraft/);
  const make=(tag,cls,textContent)=>({tag,cls,textContent,children:[],style:{},dataset:{},addEventListener(){},
    setAttribute(){},querySelectorAll(){return [];},append(...children){this.children.push(...children);},replaceChildren(){this.children=[];}});
  const {strip}=appsPanel({ui:{make},connectDesktop(opts){paint=opts.notify;return h.api;}},h.signal,{});
  paint();
  const button=name=>strip.children.find(child=>child.textContent===name);
  assert.match(button('View').title,/DeckCraft/);
  assert.equal(button('View').hidden,false);
  for(const name of ['Undo','Redo'])assert.ok(button(name).hidden&&button(name).disabled);
  h.state.linked.app='gridcraft';
  paint();
  assert.match(button('View').title,/GridCraft/);
  for(const name of ['Undo','Redo'])assert.ok(!button(name).hidden&&!button(name).disabled);
  h.state.linked.app='wordcraft';
  paint();
  assert.match(button('View').title,/WordCraft/);
  for(const name of ['Undo','Redo'])assert.ok(!button(name).hidden&&!button(name).disabled);
  assert.equal(calls,0);
});
