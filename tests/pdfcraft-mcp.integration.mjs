import {requiredFields} from './schema-sample.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pdfWriter} from '../../pdfcraft/webos/mcp.mjs';
import {pdfcraftMcp} from '../pdfcraft-mcp.mjs';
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

// Run in the pinned WebOS checkout with PDFCRAFT_MCP_CATALOG, DECKCRAFT_MCP_CATALOG, GRIDCRAFT_MCP_CATALOG and
// WORDCRAFT_MCP_CATALOG set to the respective built mcp-tools.json files.
// Only synthetic Files, Desktop and Responses data. No network or accounts.
const bytes=app=>readFileSync(process.env[app.toUpperCase()+'_MCP_CATALOG']);
const pdf=bytes('pdfcraft'),deck=bytes('deckcraft'),grid=bytes('gridcraft'),word=bytes('wordcraft');
// Optional synthetic 0.179 tools/list projection captured from the CLI.
const native=process.env.PDFCRAFT_MCP_NAMESPACE&&JSON.parse(readFileSync(process.env.PDFCRAFT_MCP_NAMESPACE));
const source='/workspace/Documents/Orchard.pdf',dest='/workspace/Documents/Orchard copy.pdf';
const doc=7;
const data=answer=>JSON.parse(answer.content.at(-1).text);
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
  const send=assets(t,async url=>new Response(({pdfcraft:pdf,deckcraft:deck,gridcraft:grid,wordcraft:word})[url.pathname.split('/')[2]]));
  const state={linked:null},opens=[],writes=[],marks=[],bills=[],auth=[];
  function attach(file=source.slice(11)){
    state.linked={app:'pdfcraft',link:randomUUID(),window:'7',path:file,sharedView:true};
    return {app:'pdfcraft',window:'7',linked:true,status:'Ready',...(file==='Untitled'?{}:{path:'/workspace/'+file})};
  }
  const api={state:()=>state,catalog:()=>['weather','files','wordcraft','gridcraft','deckcraft','pdfcraft'].map(id=>({id})),
    windowCommands:[tool('list_windows')],manageWindow:async()=>({windows:[]}),
    weather(){},wordcraft(){},newWordcraft(){},gridcraft(){},newGridcraft(){},
    deckcraft(){},newDeckcraft(){},
    openDocument:async path=>{opens.push(path);return attach(path.slice(11));},
    dismissDocuments:()=>{state.documents=null;},
    pdfcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      if(['doc_open','doc_list'].includes(name))return result({documents:[{doc:42,path:'native'}],currentPage:1});
      if(name==='doc_inspect')return result({document:{doc:42,path:'native'}});
      return {...result({name}),private:'never sent'};
    }};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=await pdfcraftMcp(api,answers,signal);
  assert.equal(providers.length,1);
  const [url,opts]=send.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/viewer/pdfcraft/mcp-tools.json');
  assert.deepEqual([opts.credentials,opts.redirect,opts.mode],['omit','error','same-origin']);
  const guest=appMcp([...providers,...await deckcraftMcp(api,answers,signal),...await gridcraftMcp(api,answers,signal),...await wordcraftMcp(api,answers,signal),...desktopMcp(api),
    ...filesMcp(api,tool('open_document',{file:{type:'string'}}),answers),
    ...weatherMcp(api,tool('forecast',{city:{type:'string'}}))],()=>true,signal);
  const invoke=async(body,stop,app='pdfcraft')=>{
    const io=message(body,stop),code=await guest.commands[app+'_mcp'](io);
    if(code){assert.equal(io.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(io.writes).toString());
  };
  const listings={},tools=[];
  for(const app of ['pdfcraft','deckcraft','gridcraft','wordcraft','desktop','files','weather']){
    const listed=listings[app]=await invoke({method:'tools/list'},signal,app);
    tools.push({type:'namespace',name:'mcp__'+app,tools:listed.result.tools.map(t=>
      ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))});
  }
  if(native){
    assert.equal(native.name,'mcp__pdfcraft');
    const normalize=(key,value)=>{
      if(['minimum','maximum','exclusiveMinimum','maxItems','uniqueItems','default','maxLength','minLength'].includes(key)&&typeof value!=='object')return;
      if(value?.description&&!value.type&&Object.keys(value).length===1)return {};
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
  async function select(name,args={},{app='pdfcraft',final,status=200,text='Fixture'}={}){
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
    const app=options?.app??'pdfcraft',p=await select(name,args,options);
    const answer=await invoke(p,signal,app);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,p.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/never sent|providerCall|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))links[app]=answer.link;
    return answer.result;
  }
  return {api,state,opens,writes,marks,attach,answers,guest,signal,listings,select,call,invoke,server:providers[0].server};
}

test('all 150 browser tools register with the exact native catalog beside the other apps',async t=>{
  const h=await fixture(t),catalog=JSON.parse(pdf);
  assert.equal(catalog.length,150);
  assert.deepEqual(h.listings.pdfcraft.result.tools,catalog);
  assert.deepEqual(h.listings.deckcraft.result.tools,JSON.parse(deck));
  assert.deepEqual(h.listings.gridcraft.result.tools,JSON.parse(grid));
  assert.deepEqual(h.listings.wordcraft.result.tools,JSON.parse(word));
  assert.equal(h.writes.length+h.opens.length,0);
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__pdfcraft.*doc_open.*doc_list.*doc_inspect.*text_find.*page_rotate.*doc_save_copy/);
    assert.match(config,/explicitly asked to undo a human edit.*document.latestHumanEdit.label.*undo_human_edit once/);
    assert.match(config,/page_show moves the shared page view/);
    assert.doesNotMatch(config,/pdf-inspect-pages|pdf-go-to-page|pdf-rotate-page|pdf-history/);
    assert.ok(Buffer.byteLength(config)<131072);
    for(const app of Object.keys(h.listings))assert.equal(config.split('[mcp_servers.'+app+']').length,2);
    for(const {name} of catalog)
      assert.ok(config.includes('[mcp_servers.pdfcraft.tools.'+name+']\napproval_mode = "approve"'));
  }
  assert.deepEqual(await h.call('doc_list'),result({documents:[]}));
  assert.deepEqual(await h.call('list_windows',{}, {app:'desktop'}),result({windows:[]}));
  assert.equal(h.writes.length+h.opens.length,0);
});

test('only an exact completed doc_open invokes Files and the selected writer once',async t=>{
  const h=await fixture(t);
  for(const options of [{status:403},{final:{name:'doc_list'}},{final:{namespace:'mcp__files'}}])
    assert.equal(await h.invoke(await h.select('doc_open',{path:source},options)),null);
  const p=await h.select('doc_open',{path:source});
  assert.ok((await h.server({...p,request:Object.freeze(p.request)},h.signal)).result.isError);
  for(const bad of [{providerCall:'wrong'},{listing:h.listings.files.listing},
    {request:{...p.request,tool:'mcp__files__open_document'}},{params:{...p.params,arguments:{path:dest}}}])
    assert.equal(await h.invoke({...p,...bad}),null);
  assert.equal(h.opens.length+h.writes.length,0);
  const answer=await h.invoke(p);
  assert.deepEqual(answer.result,result({doc,path:source}));
  assert.equal(answer.link,h.state.linked.link);
  assert.deepEqual(h.writes[0].request,p.request);
  assert.ok(Object.isFrozen(h.writes[0].request));
  assert.equal(h.writes[0].signal.aborted,false);
  assert.equal(await h.invoke(p),null);
  assert.deepEqual(h.opens,[source]);
  assert.equal(h.writes.length,1);
});

test('unavailable or altered catalog and older Desktop disable PdfCraft only',async t=>{
  const api={state:()=>({}),pdfcraft(){},openDocument(){},catalog:()=>[{id:'pdfcraft'},{id:'wordcraft'}],
    wordcraft(){},newWordcraft(){}};
  const answers={take(){}},life=new AbortController();
  let reply;
  const send=assets(t,async url=>url.pathname.endsWith('/wordcraft/mcp-tools.json')?new Response(word):reply());
  assert.deepEqual(await pdfcraftMcp({...api,pdfcraft:null},answers,life.signal),[]);
  assert.equal(send.mock.callCount(),0);
  for(reply of [()=>new Response(pdf,{status:404}),()=>new Response(pdf.toString()+' '),
      ()=>new Response('[]'),()=>{throw Error('offline');}]){
    const registrations=await pdfcraftMcp(api,answers,life.signal);
    assert.deepEqual(registrations,[]);
    const guest=appMcp([...registrations,...await wordcraftMcp(api,answers,life.signal)],()=>true,life.signal);
    assert.deepEqual(Object.keys(guest.commands),['wordcraft_mcp']);
    assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,guest.config)[5],/mcp__pdfcraft/);
  }
  reply=()=>{life.abort();return new Response(pdf);};
  await assert.rejects(pdfcraftMcp(api,answers,life.signal),{name:'AbortError'});
});

test('wrong app, changed path and partial Files results cannot attach a PDF',async t=>{
  const h=await fixture(t);
  for(const path of ['Other.pdf',source+'.docx','/workspace/.private/A.pdf','/workspace/../A.pdf',
    '/workspace/A\\B.pdf','/workspace/A//B.pdf','/workspace/A\u202e/B.pdf','/workspace/ A.pdf'])
    assert.ok((await h.call('doc_open',{path})).isError);
  assert.equal(h.opens.length,0);
  for(const change of [{app:'wordcraft'},{path:dest},{status:'Launched'},{window:'8'},{linked:false}]){
    h.api.openDocument=async()=>({...h.attach(),...change});
    assert.ok((await h.call('doc_open',{path:source})).isError);
    h.state.linked=null;
  }
  assert.equal(h.writes.length,0);
  h.api.openDocument=async()=>({...h.attach(),status:'Already open. May include unsaved changes.'});
  assert.deepEqual(data(await h.call('doc_open',{path:source})),{doc,path:source});
  assert.ok((await h.call('doc_open',{path:dest})).isError);
  assert.equal(h.writes.length,1);
});

test('doc_open shares the Files chooser and consumes only the exact fresh location',async t=>{
  const h=await fixture(t),options=['North','South'].map(folder=>({folder,path:'/workspace/'+folder+'/Orchard.pdf'}));
  const offer={options},status='Choose a document location';
  let searches=0,chosen=0;
  h.api.openDocument=async()=>{searches++;h.state.documents=offer;return {status,choices:options};};
  const ask=await h.call('doc_open',{path:options[0].path});
  assert.deepEqual(ask._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.deepEqual(data(ask),{status,choices:options});
  h.api.beginFileInput=()=>({offer:h.state.documents,async open(file,signal,thread,turn,index){
    signal.throwIfAborted();
    if(index!==1||file!==options[index].path)throw Error('The requested file does not match your selection. Reply with its full path.');
    chosen++;h.state.documents=null;
    return h.attach(file.slice(11));
  }});
  h.answers.submitted();
  assert.ok((await h.call('doc_open',{path:options[0].path},{text:'South'})).isError);
  assert.equal(chosen+h.writes.length,0);
  h.answers.submitted();
  await h.call('doc_list',{},{text:'South'});
  assert.deepEqual(data(await h.call('doc_open',{path:options[1].path})),{status,choices:options});
  assert.equal(chosen+h.writes.length,0);
  h.answers.submitted();
  const answer=await h.call('doc_open',{path:options[1].path},{text:'South'});
  assert.deepEqual(data(answer),{doc,path:options[1].path});
  assert.equal(chosen,1);
  assert.equal(searches,2);
  assert.equal(h.writes.length,1);
  h.state.linked=null;
  await h.call('doc_list');
  for(const replace of [false,true]){
    const stop=new AbortController();
    h.api.openDocument=async()=>{
      h.state.documents=replace?{options:structuredClone(options)}:offer;
      stop.abort();return {status,choices:options};
    };
    assert.equal(await h.invoke(await h.select('doc_open',{path:source}),stop.signal),null);
    assert.equal(!!h.state.documents,replace);
  }
});

// Synthetic engine and Files store. The PdfCraft writer, one-use candidate
// checks, document ID mapping and stale-revision fence are real.
const phrase='Violet Orchard 427';
const rotations=[0,0,0];
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
async function writer(h){
  const grants=new WeakSet(),actions=[],copies=new Map(),history=[];
  const state={owner:{instanceId:'editor',sessionId:'fixture',documentId:'42',resourceId:source.slice(11)},
    revision:'1',input:0,binding:'test'};
  const model={pages:rotations.slice(),page:1,historyMode:'Separate',latestHumanEdit:null};
  const summary=()=>({doc:42,path:'native',historyMode:model.historyMode,latestHumanEdit:model.latestHumanEdit,dirty:history.length>0});
  const advance=()=>{state.revision=String(Number(state.revision)+1);};
  const human=()=>{
    state.input++;advance();model.pages[0]+=90;
    model.latestHumanEdit={editId:'42-'+state.revision+'-0-1',label:'Rotate'};
  };
  const image={base64:pixel,width:1,height:1};
  const open=pdfWriter({
    read:async()=>structuredClone(state),context:()=>state,
    readRevision:async doc=>{assert.equal(String(doc),state.owner.documentId);return state.revision;},
    authorize:async(candidate,target)=>target.documentId==='42'&&target.operation==='pdfcraft-mcp'&&
      target.resourceId===state.owner.resourceId&&grants.delete(candidate),
    async dispatch(call){
      const {name,arguments:args}=call;
      assert.equal(call.documentId,'42');
      assert.equal(call.revision,state.revision);
      actions.push(call);
      if(name==='doc_list')return {documents:[summary()],currentPage:model.page};
      assert.equal(args.doc,42);
      switch(name){
        case 'doc_inspect':return {document:summary(),currentPage:model.page,pages:model.pages.map(rotation=>({rotation}))};
        case 'text_find':return {count:1,complete:true,matches:[{text:phrase,page:2}]};
        case 'page_show':model.page=args.page;return {page:args.page};
        case 'page_rotate':
          for(const page of args.pages)model.pages[page-1]+=args.degrees;
          history.push(args.pages[0]);advance();
          return {document:summary()};
        case 'edit_undo':
          if(!history.length)throw Error('No edits');
          model.pages[history.pop()-1]-=90;advance();
          return {undone:'Rotate',document:summary()};
        case 'edit_redo':
          history.push(2);model.pages[1]+=90;advance();
          return {redone:'Rotate',document:summary()};
        case 'undo_human_edit':
          assert.equal(args.editId,model.latestHumanEdit?.editId);
          model.pages[0]=0;model.latestHumanEdit=null;advance();
          return {undone:'Rotate',document:summary()};
        case 'doc_save_copy':return {copy:model.pages.slice()};
        case 'ui_state':return {active:summary(),documents:[summary()],profile:'never sent',recent:'never sent'};
        case 'page_render':case 'model_render':case 'render_preview':case 'ui_screenshot':case 'comment_image_preview':return image;
        default:return {name};
      }
    },
    async saveCopy(path,before,signal,guard,snapshot){
      assert.equal(before.binding,'test');
      guard();
      const value=await snapshot();
      guard();
      if(copies.has(path))throw Error('Copy exists');
      copies.set(path,value.copy);
      if(model.lost)throw Error('never sent');
      return {bytes:137,sha256:'a'.repeat(64),acceptedRevision:'01234567-89ab-4cde-8000-111111111111.1'};
    }
  });
  const active=await open(h.signal,()=>!!h.state.linked,()=>{});
  h.api.pdfcraft=async(link,name,args,signal,request)=>{
    assert.equal(link,h.state.linked.link);
    const candidate=Object.freeze({});
    grants.add(candidate);
    h.writes.push({link,name,args,signal,request,candidate});
    const {doc:window,...input}=args;
    if(window!==undefined)assert.equal(window,doc);
    const answer=await active.write('pdfcraft-mcp',{name,arguments:input},candidate,()=>signal.throwIfAborted());
    if(answer.applied===false){h.state.linked.link=randomUUID();return {...answer,link:h.state.linked.link};}
    return answer;
  };
  return {actions,copies,state,active,model,human};
}
const rotate={doc,pages:[2],degrees:90};

test('search, page two, ordinary undo and a new copy preserve the original and its binding',async t=>{
  const h=await fixture(t),f=await writer(h);
  const open=await h.call('doc_open',{path:source});
  assert.deepEqual(data(open),{doc,path:source});
  assert.deepEqual(f.actions.map(a=>a.name),['doc_list']);
  const linked=h.state.linked;
  const summary=data(await h.call('doc_list')).documents[0];
  assert.equal(summary.doc,doc);
  assert.equal(summary.path,source);
  const found=data(await h.call('text_find',{doc,query:phrase}));
  assert.equal(found.matches[0].page,2);
  assert.equal(data(await h.call('page_show',{doc,page:2})).page,2);
  assert.equal(data(await h.call('doc_inspect',{doc})).currentPage,2);
  assert.equal((await h.call('page_rotate',rotate)).isError,false);
  assert.equal(data(await h.call('edit_undo',{doc})).undone,'Rotate');
  assert.deepEqual(f.model.pages,rotations);
  assert.equal(data(await h.call('edit_redo',{doc})).redone,'Rotate');
  assert.deepEqual(data(await h.call('doc_inspect')).documents[0].pages.map(p=>p.rotation),[0,90,0]);
  const original=await h.call('doc_save_copy',{doc,path:source});
  assert.ok(original.isError);
  assert.equal(f.copies.size,0);
  const copy=await h.call('doc_save_copy',{doc,path:dest});
  assert.deepEqual(data(copy),{doc,savedCopy:true,path:dest,bytes:137});
  assert.deepEqual([...f.copies],[[dest.slice(11),[0,90,0]]]);
  assert.equal(h.state.linked,linked);
  assert.equal(f.state.owner.resourceId,source.slice(11));
  assert.deepEqual(rotations,[0,0,0]);
  assert.equal(data(await h.call('doc_inspect',{doc})).document.dirty,true);
  assert.equal(new Set(h.writes.map(w=>w.request.operation)).size,h.writes.length);
  for(const w of h.writes){
    assert.ok(Object.isFrozen(w.request));
    assert.equal(w.request.tool,'mcp__pdfcraft__'+w.name);
  }
  await assert.rejects(f.active.write('pdfcraft-mcp',{name:'doc_list',arguments:{}},h.writes[0].candidate,()=>{}));
});

test('Files grants only the selected editor and doc_list confirms its external document number',async t=>{
  const h=await fixture(t),f=await writer(h);
  assert.equal((await h.call('open_document',{file:source},{app:'files'})).isError,false);
  const add=()=>h.call('page_rotate',rotate);
  const guessed=await h.select('page_rotate',rotate);
  assert.ok((await h.invoke({...guessed,link:h.state.linked.link})).result.isError);
  assert.ok((await add()).isError);
  assert.equal(f.actions.length,0);
  const original=h.state.linked;
  for(const delta of [{app:'gridcraft'},{window:'8'},{link:randomUUID()},{path:'Other.pdf'},
    {sharedView:false},{separateCursor:true}]){
    h.state.linked=original;
    const linked=data(await h.call('doc_list')).documents;
    assert.deepEqual(linked.map(d=>[d.doc,d.path]),[[doc,source]]);
    const n=f.actions.length;
    h.state.linked={...original,...delta};
    assert.ok((await add()).isError);
    assert.equal(f.actions.length,n);
  }
  h.state.linked=original;
  await h.call('doc_list');
  const before=h.writes.length;
  for(const extra of [{doc:42},{doc:'7'},{doc:8},{window:7}]){
    const reply=await h.call('page_rotate',{...rotate,...extra});
    assert.ok(reply.isError);
  }
  assert.equal(h.writes.length,before);
  for(const name of ['doc_close','doc_save','doc_print','ui_open','command_run','pdf-inspect-pages','pdf-history']){
    assert.equal(await h.invoke(await h.select(name,{})),null);
  }
  assert.equal(h.writes.length,before);
  assert.deepEqual(f.model.pages,rotations);
});

test('a changed revision requires a new read, and only one latest inspected human edit can be undone',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('doc_open',{path:source});
  const change=()=>h.call('page_rotate',rotate);
  const undo=editId=>h.call('undo_human_edit',{doc,editId},{text:'Undo my last change.'});
  f.human();
  const link=h.state.linked.link;
  const stale=await change();
  assert.ok(stale.isError);
  assert.match(stale.content[0].text,/doc_list.*doc_inspect/);
  assert.notEqual(h.state.linked.link,link);
  assert.ok((await change()).isError);
  assert.deepEqual(f.actions.map(a=>a.name),['doc_list']);
  const listed=data(await h.call('doc_list')).documents[0];
  assert.ok((await undo(listed.latestHumanEdit.editId)).isError);
  const inspect=async()=>data(await h.call('doc_inspect',{doc})).document;
  const confirmed=await inspect();
  assert.equal(confirmed.historyMode,'Separate');
  assert.equal(confirmed.latestHumanEdit.editId,'7-'+f.model.latestHumanEdit.editId);
  assert.ok((await undo('8-'+f.model.latestHumanEdit.editId)).isError);
  assert.ok((await undo(confirmed.latestHumanEdit.editId)).isError);
  const old=(await inspect()).latestHumanEdit.editId;
  assert.equal((await change()).isError,false);
  assert.ok((await undo(old)).isError);
  f.model.historyMode='Shared';
  const inspected=data(await h.call('doc_inspect')).documents[0].document;
  assert.equal(inspected.historyMode,'Shared');
  const answer=await undo(inspected.latestHumanEdit.editId);
  assert.equal(data(answer).undone,'Rotate');
  assert.equal(f.actions.at(-1).arguments.editId,inspected.latestHumanEdit.editId.slice(2));
  assert.ok((await undo(inspected.latestHumanEdit.editId)).isError);
  assert.equal(f.actions.filter(a=>a.name==='undo_human_edit').length,1);
  assert.deepEqual(f.model.pages,[0,90,0]);
});

test('lost copy acknowledgement is not a success and never triggers a second write',async t=>{
  const h=await fixture(t),f=await writer(h);
  await h.call('doc_open',{path:source});
  const original=h.state.linked;
  f.model.lost=true;
  const request=await h.select('doc_save_copy',{doc,path:dest});
  const answer=await h.invoke(request);
  assert.ok(answer.result.isError);
  assert.equal(answer.link,null);
  assert.match(answer.result.content[0].text,/Check Files/);
  assert.doesNotMatch(JSON.stringify(answer),/never sent/);
  assert.equal(await h.invoke(request),null);
  assert.equal(f.copies.size,1);
  assert.equal(f.actions.filter(a=>a.name==='doc_save_copy').length,1);
  assert.equal(h.state.linked,original);
  assert.equal(f.state.owner.resourceId,source.slice(11));
});

test('malformed and contradictory receipts, private metadata or a replaced link cannot claim success',async t=>{
  const h=await fixture(t);
  const original=h.api.pdfcraft;
  const copy={doc:42,path:dest,savedCopy:true,bytes:137};
  const step={document:{doc:42},undone:'Rotate page'};
  const candidate=value=>({...result(value),status:'copied'});
  const image={type:'image',mimeType:'image/png',data:pixel};
  const bad=[
    ['doc_save_copy',()=>result(copy)],
    ['doc_save_copy',()=>candidate({...copy,doc:51})],
    ['doc_save_copy',()=>candidate({...copy,bytes:0})],
    ['doc_save_copy',()=>candidate({...copy,path:source})],
    ['doc_save_copy',()=>candidate({...copy,savedCopy:false})],
    ['doc_save_copy',()=>({...candidate(copy),isError:true})],
    ['doc_save_copy',()=>{h.state.linked=null;return candidate(copy);}],
    ['doc_save_copy',()=>{h.state.linked.path=dest.slice(11);return candidate(copy);}],
    ['doc_save_copy',()=>{throw Error('never sent');}],
    ['edit_undo',()=>result({})],['edit_undo',()=>result({...step,undone:''})],
    ['edit_undo',()=>result({...step,redone:'Rotate page'})],['edit_redo',()=>result(step)],
    ['edit_undo',()=>result({...step,document:{doc:8}})],
    ['doc_inspect',()=>result({document:{doc:8}})],
    ['doc_inspect',()=>({isError:false,content:[image,...result(step).content]})],
    ['ui_screenshot',()=>({isError:false,content:[{...image,data:'never sent'},...result({}).content]})]
  ];
  for(const [name,send] of bad){
    h.api.pdfcraft=original;
    h.attach();
    assert.equal((await h.call('doc_list')).isError,false);
    let sent=0;
    h.api.pdfcraft=async()=>{sent++;return send();};
    const args=name==='doc_save_copy'?{doc,path:dest}:name==='ui_screenshot'?{}:{doc};
    assert.ok((await h.call(name,args)).isError,name);
    assert.equal(sent,1);
  }
});

test('five native image operations keep PNG content and window state omits private settings',async t=>{
  const h=await fixture(t);
  await writer(h);
  await h.call('doc_open',{path:source});
  const state=data(await h.call('ui_state'));
  assert.deepEqual(Object.keys(state).sort(),['active','documents']);
  assert.equal(state.active.doc,doc);
  for(const [name,args] of [['page_render',{doc,page:2}],['render_preview',{doc,page:2}],['model_render',{doc,page:1}],
    ['comment_image_preview',{doc,id:'caption'}],['ui_screenshot',{}]]){
    const reply=await h.call(name,args);
    assert.equal(reply.isError,false,name);
    assert.deepEqual(reply.content[0],{type:'image',mimeType:'image/png',data:pixel});
    assert.deepEqual(data(reply),{width:1,height:1});
  }
});

test('only the matching native PDF fields admit flexible values and descriptor limits still apply',async t=>{
  const h=await fixture(t);
  await h.call('doc_open',{path:source});
  for(const [name,args] of [
    ['layer_set',{layer:1,visible:true}],['layer_set',{layer:'Roads',visible:false}],
    ['measure_scale',{page:1,distance:'12 mm'}],['measure_scale',{page:1,distance:12}],
    ['link_add',{page:1,rect:[1,1,8,8],to_page:2,zoom:'fit_width'}],
    ['link_edit',{page:1,index:1,zoom:125}],
    ['doc_initial_view',{magnification:'fit_page'}],['page_transition_set',{direction:'none'}],
    ['form_set_props',{field:'Total',calculate:'none',format:{type:'number'},validate:{min:0}}]
  ]){
    const before=h.writes.length;
    assert.equal((await h.call(name,{doc,...args})).isError,false,name);
    assert.equal(h.writes.length,before+1);
  }
  const before=h.writes.length;
  for(const [name,args] of [
    ['layer_set',{layer:false,visible:true}],['layer_set',{layer:1.1,visible:false}],
    ['measure_scale',{page:1,distance:null}],['measure_scale',{page:1,distance:{}}],
    ['form_set_props',{field:'Total',validate:true}],['form_set_props',{fields:['x','x']}],
    ['page_transition_set',{direction:12}],['doc_initial_view',{magnification:[]}],
    ['page_render',{page:2,dpi:601}],['page_rotate',{pages:[0],degrees:90}],
    ['model_render',{page:1,direction:[1,2,3,4]}],['model_render',{page:1,orbit:{zoom:0}}]
  ])assert.ok((await h.call(name,{doc,...args})).isError,name);
  assert.equal(h.writes.length,before);
});

test('a pending command cannot be replayed after cancellation or disturb a new listing',async t=>{
  const h=await fixture(t);
  await h.call('doc_open',{path:source});
  const stop=new AbortController(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  const ready=h.api.pdfcraft;
  h.api.pdfcraft=async(link,name,args,signal)=>{started.resolve(signal);return finish.promise;};
  const request=await h.select('page_rotate',rotate);
  const old=h.invoke(request,stop.signal),active=await started.promise;
  stop.abort();
  assert.ok(active.aborted);
  h.api.pdfcraft=ready;
  h.attach(dest.slice(11));
  assert.ok((await h.call('doc_list')).isError);
  assert.equal(data(await h.call('doc_list')).documents[0].path,dest);
  finish.resolve(result('never sent'));
  assert.equal(await old,null);
  assert.equal(await h.invoke(request),null);
  assert.equal((await h.call('doc_inspect',{doc})).isError,false);
  assert.equal(h.writes.at(-1).link,h.state.linked.link);
});

test('shell history uses only the three linked controls and the panel describes the shared view',async t=>{
  const h=await fixture(t);
  h.attach();
  const link=h.state.linked.link;
  let commands=0,paint;
  h.api.run=()=>commands++;
  assert.match(await desktopRequest(h.api,['tools',link],h.signal),/webos read, undo or redo/);
  for(const args of [['call',link,'edit_undo','{}'],['read',link,'2'],['undo','other'],['redo',link,'twice']])
    await assert.rejects(desktopRequest(h.api,args,h.signal));
  assert.equal(commands,0);
  const make=(tag,cls,textContent)=>({tag,cls,textContent,children:[],style:{},dataset:{},addEventListener(){},
    setAttribute(){},querySelectorAll(){return [];},append(...children){this.children.push(...children);},replaceChildren(){this.children=[];}});
  const {strip}=appsPanel({ui:{make},connectDesktop(opts){paint=opts.notify;return h.api;}},h.signal,{});
  paint();
  const button=name=>strip.children.find(child=>child.textContent===name);
  assert.match(button('View').title,/linked PDF/);
  for(const name of ['Undo','Redo']){
    assert.ok(!button(name).hidden&&!button(name).disabled);
    assert.match(button(name).title,/Separate mode.*Shared mode/);
  }
});

// These checks exercise the browser provider up to a synthetic editor.
// An argument derived from a schema does not establish meaningful PDF output.
test('every remaining PDF tool passes its registered arguments to the linked writer exactly once',async t=>{
  const h=await fixture(t);
  await h.call('doc_open',{path:source});
  const special=['doc_open','doc_save_copy','doc_list','edit_undo','edit_redo','doc_inspect','undo_human_edit',
    'comment_image_preview','model_render','page_render','render_preview','ui_screenshot'];
  const visited=[];
  for(const {name,inputSchema} of h.listings.pdfcraft.result.tools){
    if(special.includes(name))continue;
    const args=requiredFields(inputSchema);
    if(inputSchema.properties.doc)args.doc=doc;
    const n=h.writes.length;
    const reply=await h.call(name,args);
    assert.equal(h.writes.length,n+1,name);
    assert.equal(h.writes.at(-1).name,name);
    assert.equal(reply.isError,false,name);
    visited.push(name);
    const refused=await h.call(name,{...args,unknownFixtureField:1});
    assert.equal(refused.isError,true,name);
    assert.equal(h.writes.length,n+1,name);
  }
  assert.equal(visited.length,150-special.length);
});
