import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {appMcp,result,refused} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell} from '../desktop.mjs';
import {fileAnswers,filesMcp} from '../files-mcp.mjs';
import {wordcraftMcp} from '../wordcraft-mcp.mjs';

// Use the WordCraft build output itself. No model, account or service.
// WORDCRAFT_MCP_CATALOG=/absolute/path/to/wordcraft/mcp-tools.json node --test tests/wordcraft-mcp.integration.mjs
assert.ok(process.env.WORDCRAFT_MCP_CATALOG,'Set WORDCRAFT_MCP_CATALOG to the built WordCraft mcp-tools.json');
const catalog=readFileSync(process.env.WORDCRAFT_MCP_CATALOG);
const group='mcp__wordcraft',path='/workspace/Documents/Team.docx';
const fileTool={id:'open_document',description:'Fixture Files opener',parameters:{
  type:'object',properties:{file:{type:'string'}},required:['file']}};
const transport=()=>new AbortController();
const packet=(body,signal=transport().signal)=>{
  const writes=[];
  return {args:[],signal,writes,stdin:new ReadableStream({start(r){r.enqueue(Buffer.from(JSON.stringify(body)+'\n'));r.close();}}),
    stdout:new WritableStream({write(bytes){writes.push(bytes);}})};
};
function assets(t,reply=()=>new Response(catalog)){
  globalThis.document={baseURI:'https://desktop.invalid/test/'};
  t.after(()=>{delete globalThis.document;});
  return t.mock.method(globalThis,'fetch',reply);
}

async function fixture(t){
  const lifetime=transport(),{signal}=lifetime;
  t.after(()=>lifetime.abort());
  const send=assets(t);
  const state={linked:null,documents:null},writes=[],opens=[],marks=[],bills=[],auth=[];
  function attach(file='Untitled'){
    state.linked={app:'wordcraft',window:'8',link:'8-'+randomUUID(),path:file,separateCursor:true};
    return {app:'wordcraft',window:'8',linked:true,status:'Ready',path:'/workspace/'+file};
  }
  const api={catalog:()=>[{id:'wordcraft'},{id:'files'}],state:()=>state,
    newWordcraft:async(signal,request)=>{opens.push({signal,request});return attach();},
    openDocument:async file=>{opens.push(file);return attach(file.slice(11));},
    dismissDocuments:()=>{state.documents=null;},
    wordcraft:async(link,name,args,signal,request)=>{
      writes.push({link,name,args,signal,request});
      return {...result({name}),privateMetadata:'never sent'};
    }};
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=await wordcraftMcp(api,answers,signal);
  assert.equal(providers.length,1);
  assert.equal(send.mock.callCount(),1);
  const [url,opts]=send.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/test/wordcraft/mcp-tools.json');
  assert.equal(opts.credentials,'omit');
  assert.equal(opts.redirect,'error');
  assert.equal(opts.mode,'same-origin');
  const guest=appMcp([...filesMcp(api,fileTool,answers),...providers],()=>true,signal);
  const invoke=async(body,cmdSignal,app='wordcraft')=>{
    const p=packet(body,cmdSignal);
    const code=await guest.commands[app+'_mcp'](p);
    if(code){assert.equal(p.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(p.writes).toString());
  };
  const listed=await invoke({method:'tools/list'});
  const files=await invoke({method:'tools/list'},undefined,'files');
  const tools=[listed,files].map((row,i)=>({type:'namespace',name:i?'mcp__files':group,
    tools:row.result.tools.map(t=>({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))}));
  let response,link=null;
  const run=randomUUID(),thread=randomUUID();
  const relay=webosCommand({run,lifetime:signal,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},mark:(...args)=>marks.push(args),bill:id=>bills.push(id),
    files:{async request(op,data){auth.push([op,data]);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},options={}){
    const id=randomUUID(),call_id='call_'+id,operation='op_'+id.replaceAll('-','');
    const item={type:'function_call',id:'fc_'+id,namespace:group,name,call_id,arguments:JSON.stringify(args)};
    const output=[item,...options.siblings??[]];
    const events=output.map((item,output_index)=>({type:'response.output_item.done',output_index,item}));
    events.push({type:'response.completed',response:{status:'completed',
      output:[{...item,...options.final},...output.slice(1)]}});
    response=new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {status:options.status??200,headers:{'content-type':'text/event-stream'}});
    const message={v:1,thread,turn:randomUUID(),requestId:randomUUID(),
      body:{model:MODEL,input:[{type:'message',id:randomUUID(),role:'user',
        content:[{type:'input_text',text:options.text??'Fixture'}]}],stream:true,store:false,tools}};
    assert.equal(await relay(packet(message)),0);
    assert.deepEqual(marks.at(-1),[message.requestId,'Model',run,MODEL]);
    assert.equal(bills.at(-1),message.requestId);
    assert.equal(auth.at(-1)[0],'authorize');
    assert.equal(auth.at(-1)[1].digest,createHash('sha256').update(JSON.stringify(message)+'\n').digest('hex'));
    return {method:'tools/call',listing:listed.listing,providerCall:call_id,params:{name,arguments:args},
      request:{operation,tool:group+'__'+name},link};
  }
  async function call(name,args,options){
    const request=await select(name,args,options),answer=await invoke(request);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,request.request);
    assert.doesNotMatch(JSON.stringify(answer.result),/providerCall|never sent|op_[0-9a-f]{32}/);
    if(Object.hasOwn(answer,'link'))link=answer.link;
    return answer.result;
  }
  return {call,select,invoke,listed,api,attach,writes,opens,marks,state,guest,answers,signal,
    server:providers[0].server};
}

test('fresh and resumed shells discover precisely the pinned native tools without opening an editor',async t=>{
  const h=await fixture(t),tools=JSON.parse(catalog);
  assert.deepEqual(h.listed.result.tools,tools);
  assert.equal(tools.length,20);
  assert.equal(h.marks.length+h.opens.length+h.writes.length,0);
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__wordcraft.*list_documents.*get_text/);
    assert.doesNotMatch(config,/webos insert LINK/);
    assert.equal(config.match(/\[mcp_servers\.wordcraft\]/g).length,1);
    for(const tool of tools)assert.ok(config.includes('[mcp_servers.wordcraft.tools.'+tool.name+']\napproval_mode = "approve"'));
  }
  assert.deepEqual((await h.call('agent_folders')),result({read_folder:'/workspace',write_folder:'/workspace'}));
  assert.deepEqual(JSON.parse((await h.call('list_documents')).content[0].text).documents,[]);
  assert.equal(h.writes.length+h.opens.length,0);
});

test('unavailable, changed or cancelled catalog cannot install a partial registry or change Files',async t=>{
  const api={catalog:()=>[{id:'wordcraft'},{id:'files'}],wordcraft(){},newWordcraft(){},openDocument(){}};
  const answers={take(){}},life=transport();
  let response;
  const send=assets(t,async()=>response());
  assert.deepEqual(await wordcraftMcp({...api,wordcraft:undefined},answers,life.signal),[]);
  assert.equal(send.mock.callCount(),0);
  for(response of [()=>new Response(catalog,{status:404}),()=>new Response(catalog.toString()+' '),
      ()=>new Response('[]'),()=>{throw Error('offline');}]){
    const wc=await wordcraftMcp(api,answers,life.signal);
    assert.deepEqual(wc,[]);
    const guest=appMcp([...filesMcp(api,fileTool,answers),...wc],()=>true,life.signal);
    assert.deepEqual(Object.keys(guest.commands),['files_mcp']);
    assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,guest.config)[5],/mcp__wordcraft/);
  }
  response=()=>{life.abort();return new Response(catalog);};
  await assert.rejects(wordcraftMcp(api,answers,life.signal),{name:'AbortError'});
});

test('only the exact completed, unspent call opens a blank linked document',async t=>{
  const h=await fixture(t);
  const invalid=await h.select('new_document',{}, {final:{arguments:'{"template":"blank"}'}});
  assert.equal(await h.invoke(invalid),null);
  assert.equal(await h.invoke(await h.select('new_document',{}, {status:403})),null);
  const p=await h.select('new_document');
  assert.ok((await h.server({...p,request:Object.freeze(p.request)},h.signal)).result.isError);
  for(const bad of [{providerCall:'wrong'},{listing:randomUUID()},{request:{...p.request,tool:'mcp__files__open_document'}},
      {params:{...p.params,arguments:{template:'blank'}}}])
    assert.equal(await h.invoke({...p,...bad}),null);
  assert.equal(h.opens.length,0);
  const answer=await h.invoke(p);
  assert.deepEqual(answer.result,result({id:8,active:true,path:null}));
  assert.equal(answer.link,h.state.linked.link);
  assert.deepEqual(h.opens[0].request,p.request);
  assert.ok(Object.isFrozen(h.opens[0].request));
  assert.equal(h.opens[0].signal.aborted,false);
  assert.equal(await h.invoke(p),null);
  assert.equal(h.opens.length,1);
});

test('creation cannot accept an existing file, a switched window, uncertain readiness or a competing editor',async t=>{
  const h=await fixture(t);
  let attempts=0;
  for(const variation of [{status:'Launched'},{linked:false},{window:'4'},{app:'other'},{file:'Documents/Other.docx'}]){
    h.api.newWordcraft=async()=>{attempts++;return {...h.attach(variation.file),...variation};};
    assert.equal((await h.call('new_document')).isError,true);
    assert.equal((await h.call('new_document')).isError,true);
    h.state.linked=null;
  }
  assert.equal((await h.call('new_document',{template:'sample'})).isError,true);
  assert.equal(attempts,5);
});

test('registered edits and history share the exact window and frozen operation, including typed table cells',async t=>{
  const h=await fixture(t);
  assert.equal((await h.call('new_document',{template:'blank'})).isError,false);
  for(const [name,args] of [['get_text',{doc:8}],['list_commands',{}],['type_text',{text:'One'}],
    ['select_text',{text:'One',occurrence:1}],['execute',{command:'format.set',params:{props:{bold:true}}}],
    ['insert_table',{values:[['A',1],[null,true]]}],['batch',{commands:[{command:'caret.docEnd'}]}],
    ['execute',{command:'edit.undo'}],['execute',{command:'edit.redo'}],['inspect_document',{}],
    ['undo_human_edit',{editId:'synthetic-latest'}],['key',{key:'Home'}],['click',{x:2,y:3}],['ui_inspect',{}],['parity',{}]]){
    const n=h.writes.length;
    assert.deepEqual(await h.call(name,args),result({name}));
    assert.equal(h.writes.length,n+1);
    const sent=h.writes[n];
    assert.deepEqual(Object.keys(sent.request).sort(),['operation','tool']);
    assert.equal(sent.request.tool,group+'__'+name);
    assert.ok(Object.isFrozen(sent.request));
    assert.equal(sent.link,h.state.linked.link);
    assert.deepEqual(sent.args,args);
  }
  const n=h.writes.length;
  for(const [name,args] of [['insert_table',{values:[[{x:1}]]}],['insert_table',{values:[[['x']]]}],
      ['type_text',{text:'x',link:'wrong'}],['type_text',{text:4}],['batch',{commands:[]}],
      ['undo_human_edit',{}],['save_document',{}],['type_text',{text:'bad',doc:9}]])
    assert.equal((await h.call(name,args)).isError,true);
  assert.equal(h.writes.length,n);
});

test('both open_document names preserve the Files answer guard, duplicate marker and cancellation',async t=>{
  const h=await fixture(t);
  const options=['Blue','Gold'].map(folder=>({folder,path:'/workspace/'+folder+'/Team.docx'}));
  const offer={options},status='Choose a document location';
  let probes=0,chosen=0;
  h.api.openDocument=async file=>{
    probes++;
    h.state.documents=offer;
    return {status,choices:options};
  };
  for(const invalid of [{path:'Team.docx'},{path:'/workspace/../Team.docx'},{path:path+'.pdf'},
    {path,password:'test'},{path:'/workspace/Documents//Team.docx'},{path:'/workspace/hidden\\Team.docx'}])
    assert.ok((await h.call('open_document',invalid)).isError);
  assert.equal(probes,0);
  const reply=await h.call('open_document',{path:options[1].path});
  assert.equal(reply.isError,false);
  assert.deepEqual(reply._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.deepEqual(JSON.parse(reply.content[0].text),{status,choices:options});
  h.api.beginFileInput=()=>({offer:h.state.documents,async open(file,signal,thread,turn,index){
    signal.throwIfAborted();
    chosen++;
    assert.equal(index,1);
    assert.equal(file,options[1].path);
    return h.attach(file.slice(11));
  }});
  h.answers.submitted();
  const selected=await h.call('open_document',{path:options[1].path},{text:'Gold'});
  assert.deepEqual(selected,result({id:8,active:true,path:options[1].path}));
  assert.equal(probes,1);
  assert.equal(chosen,1);
  assert.equal((await h.call('get_text')).isError,false);
  assert.ok((await h.call('open_document',{path})).isError);
  h.state.linked=null;
  h.state.documents=null;
  await h.call('list_documents');
  h.answers.submitted();
  assert.ok((await h.call('open_document',{path},{text:options[0].path})).isError);
  assert.equal(probes,1);
  assert.equal(chosen,1);
  for(const replace of [false,true]){
    const stop=transport();
    h.api.openDocument=async()=>{h.state.documents=offer;stop.abort();return {status,choices:options};};
    let clears=0;
    h.api.dismissDocuments=()=>{clears++;h.state.documents=null;};
    const p=await h.select('open_document',{path});
    if(replace)h.api.openDocument=async()=>{
      h.state.documents={options:structuredClone(options)};
      stop.abort();
      return {status,choices:options};
    };
    assert.equal(await h.invoke(p,stop.signal),null);
    assert.equal(clears,replace?0:1);
    assert.equal(!!h.state.documents,replace);
  }
});

test('a link must have been issued here and match the current independent cursor and exact revision',async t=>{
  const h=await fixture(t);
  h.attach('Documents/Team.docx');
  const unlisted=await h.select('type_text',{text:'Guess'});
  assert.ok((await h.invoke({...unlisted,link:h.state.linked.link})).result.isError);
  assert.equal(h.writes.length,0);
  assert.deepEqual(JSON.parse((await h.call('list_documents')).content[0].text).documents,[{id:8,active:true,path}]);
  const prior=h.state.linked;
  h.state.linked={...prior,separateCursor:false};
  assert.ok((await h.call('get_text')).isError);
  h.state.linked={...prior,app:'gridcraft'};
  assert.deepEqual(JSON.parse((await h.call('list_documents')).content[0].text).documents,[]);
  h.state.linked=prior;
  await h.call('list_documents');
  h.state.linked={...prior,link:randomUUID()};
  assert.ok((await h.call('type_text',{text:'Different window'})).isError);
  assert.equal(h.writes.length,0);
  await h.call('list_documents');
  let called=0;
  h.api.wordcraft=async()=>{
    called++;
    h.state.linked={...prior,link:randomUUID()};
    return {status:'document-changed',applied:false,current:{text:'never sent'},link:h.state.linked.link};
  };
  const stale=await h.call('type_text',{text:'Changed'});
  assert.ok(stale.isError);
  assert.match(stale.content[0].text,/list_documents.*get_text or inspect_document/);
  assert.ok((await h.call('get_text')).isError);
  assert.equal(called,1);
  await h.call('list_documents');
  h.api.wordcraft=async()=>{h.state.linked=null;return result('never sent');};
  assert.ok((await h.call('get_text')).isError);
});

test('an in-place save requires a confirmed matching path and Save As retires the old link',async t=>{
  const h=await fixture(t);
  assert.deepEqual(await h.call('open_document',{path}),result({id:8,active:true,path}));
  assert.deepEqual(h.opens,[path]);
  const other='/workspace/Documents/New.docx';
  let attempts=0;
  h.api.wordcraft=async(link,name,args)=>{
    attempts++;
    assert.equal(name,'save_document');
    if(args.path===other)h.state.linked=null;
    return {...result({saved:true,path:args.path??path}),status:'saved',savedPath:(args.path??path).slice(11)};
  };
  for(const changed of ['Draft.docx',path+'/../Draft.docx','/workspace/.private/Draft.docx','/workspace/test.pdf'])
    assert.ok((await h.call('save_document',{path:changed})).isError);
  assert.equal(attempts,0);
  assert.deepEqual(await h.call('save_document'),result({saved:true,path}));
  const saved=await h.call('save_document',{path:other});
  assert.equal(saved.isError,false);
  assert.deepEqual(saved.content[0],result({saved:true,path:other}).content[0]);
  assert.equal(saved.content.length,2);
  assert.match(saved.content[1].text,/Save As.*open_document.*list_documents.*get_text.*inspect_document/);
  assert.equal(h.opens.length,1);
  assert.ok((await h.call('get_text')).isError);
  assert.equal(attempts,2);
  h.attach('Documents/Team.docx');
  for(const uncertain of [()=>refused('Conflict'),()=>result('not a commit'),
      ()=>({...result('wrong path'),status:'saved',savedPath:'Another.docx'}),()=>{throw Error('never sent');}]){
    await h.call('list_documents');
    h.api.wordcraft=async()=>{attempts++;return uncertain();};
    const before=attempts;
    assert.ok((await h.call('save_document')).isError);
    assert.equal(attempts,before+1);
  }
});

test('verifying a saved copy identifies an existing window and only uses a newly opened link',async t=>{
  const h=await fixture(t);
  await h.call('new_document');
  const prior=h.state.linked.link;
  const call=h.api.wordcraft;
  h.api.wordcraft=async link=>{
    assert.equal(link,prior);
    h.state.linked=null;
    return {...result({saved:true,path,recoveryIncomplete:false}),status:'saved',savedPath:path.slice(11)};
  };
  const saved=await h.call('save_document',{path});
  assert.deepEqual(JSON.parse(saved.content[0].text),{saved:true,path,recoveryIncomplete:false});
  assert.equal(h.state.linked,null);
  assert.equal(h.opens.length,1);
  h.api.wordcraft=call;
  assert.ok((await h.call('list_commands',{query:'file.save'})).isError);
  assert.equal(h.writes.length,0);
  h.api.openDocument=async file=>{
    assert.equal(file,path);
    return {...h.attach(file.slice(11)),status:'Already open. May include unsaved changes.'};
  };
  const reopened=await h.call('open_document',{path});
  assert.deepEqual(reopened,result({id:8,active:true,path,alreadyOpen:true,mayIncludeUnsavedChanges:true}));
  assert.notEqual(h.state.linked.link,prior);
  for(const name of ['list_documents','get_text','inspect_document'])assert.equal((await h.call(name)).isError,false);
  assert.deepEqual(h.writes.map(w=>w.name),['get_text','inspect_document']);
  assert.ok(h.writes.every(w=>w.link===h.state.linked.link));
});

test('a different linked window after saving never gets automatic verification advice',async t=>{
  const h=await fixture(t);
  await h.call('new_document');
  h.api.wordcraft=async()=>{
    h.attach('Other.docx');
    return {...result({saved:true,path}),status:'saved',savedPath:path.slice(11)};
  };
  assert.deepEqual(await h.call('save_document',{path}),result({saved:true,path}));
  assert.equal(h.state.linked.path,'Other.docx');
  assert.ok((await h.call('get_text')).isError);
  assert.equal(h.writes.length,0);
});

test('rendering returns only the native image block and document text stays data',async t=>{
  const h=await fixture(t);
  await h.call('new_document');
  const png={type:'image',mimeType:'image/png',data:'iVBORw0KGgo='};
  h.api.wordcraft=async()=>({content:[{...png,private:'never sent'}],isError:false,_meta:{private:'never sent'}});
  for(const name of ['render_page','screenshot'])
    assert.deepEqual(await h.call(name),{content:[png],isError:false});
  assert.ok((await h.call('get_text')).isError);
  await h.call('list_documents');
  const text='Some document contents';
  h.api.wordcraft=async()=>({content:[{type:'text',text,extra:'never sent'}],isError:false,request:'never sent'});
  assert.deepEqual(await h.call('get_text'),{content:[{type:'text',text}],isError:false});
});

test('interrupting a writer retires delivery once, preserving the editor without reopening or retrying',async t=>{
  const h=await fixture(t);
  await h.call('new_document');
  const original=h.state.linked;
  const stop=transport(),started=Promise.withResolvers(),finish=Promise.withResolvers();
  let attempts=0;
  h.api.wordcraft=async(link,name,args,signal)=>{attempts++;started.resolve(signal);return finish.promise;};
  const p=await h.select('execute',{command:'edit.undo'});
  const pending=h.invoke(p,stop.signal);
  const active=await started.promise;
  stop.abort();
  assert.equal(active.aborted,true);
  finish.resolve(result('never sent'));
  assert.equal(await pending,null);
  assert.equal(await h.invoke(p),null);
  assert.equal(attempts,1);
  assert.equal(h.state.linked,original);
  assert.equal(h.opens.length,1);
});

for (const name of ['get_text','inspect_document']) {
  test(name+' returns a verified new draft and retires queued actions on that response',async t=>{
    const h=await fixture(t);
    const {id}=JSON.parse((await h.call('open_document',{path})).content[0].text);
    const old=h.state.linked.link;
    const newer=id+'-'+randomUUID();
    let count=0;
    const original=h.api.wordcraft;
    h.api.wordcraft=async(link,tool)=>{
      assert.equal(link,old);
      assert.equal(tool,name);
      count++;
      h.state.linked={...h.state.linked,link:newer};
      return {...result('3 orders\nHuman note'),refreshed:true,link:newer};
    };
    const args={text:'stale'};
    const sibling={type:'function_call',id:'fc_'+randomUUID(),namespace:group,name:'type_text',
      call_id:'call_'+randomUUID(),arguments:JSON.stringify(args)};
    const mixed={commands:[{command:'document.text'},{command:'text.insert',params:{text:'stale'}}]};
    const batch={...sibling,id:'fc_'+randomUUID(),call_id:'call_'+randomUUID(),name:'batch',arguments:JSON.stringify(mixed)};
    const read=await h.call(name,{doc:id},{siblings:[sibling,batch]});
    assert.equal(read.isError,false);
    assert.equal(count,1);
    assert.equal(JSON.parse(read.content[0].text),'3 orders\nHuman note');
    assert.equal(read._meta['ksu.codes/wordcraftRevisionChanged'],true);
    assert.match(read.content[1].text,/select.*again/i);
    assert.ok(!JSON.stringify(read).includes(newer));
    h.api.wordcraft=original;
    // stdio stores the new link when the first result arrives. It cannot
    // make a second call planned in the old response a fresh instruction.
    const queued=await h.invoke({method:'tools/call',listing:h.listed.listing,providerCall:sibling.call_id,
      params:{name:'type_text',arguments:args},request:{operation:'op_'+randomUUID().replaceAll('-',''),
        tool:group+'__type_text'},link:newer});
    assert.equal(queued,null);
    assert.equal(await h.invoke({method:'tools/call',listing:h.listed.listing,providerCall:batch.call_id,
      params:{name:'batch',arguments:mixed},request:{operation:'op_'+randomUUID().replaceAll('-',''),
        tool:group+'__batch'},link:newer}),null);
    assert.equal(h.writes.length,0);
    assert.equal((await h.call('select_text',{text:'3 orders',doc:id})).isError,false);
    assert.equal(h.writes.at(-1).link,newer);
    const write=await h.select('type_text',args);
    assert.equal(write.link,newer);
    assert.ok((await h.invoke({...write,link:old})).result.isError);
    assert.equal(h.writes.length,1);
  });
}

test('only a verified read refresh of the same linked WordCraft document can update its handle',async t=>{
  const h=await fixture(t);
  for(const mode of ['window','path','app','cursor','old','wrong','failure','stale','write','no-marker','missing']){
    h.attach('Documents/Team.docx');
    await h.call('list_documents');
    const next='8-'+randomUUID();
    h.api.wordcraft=async link=>{
      const g=h.state.linked;
      h.state.linked={...g,link:next};
      if(mode==='window')h.state.linked.window='9';
      if(mode==='path')h.state.linked.path='Documents/Other.docx';
      if(mode==='app')h.state.linked.app='other';
      if(mode==='cursor')h.state.linked.separateCursor=false;
      if(mode==='old')h.state.linked.link=link;
      if(mode==='missing')h.state.linked=null;
      return {...result('never sent'),refreshed:mode!=='no-marker',link:mode==='wrong'?link:next,
        isError:mode==='failure',...(mode==='stale'?{applied:false}:{})};
    };
    const answer=mode==='write'?await h.call('type_text',{text:'stale'}):await h.call('get_text');
    assert.equal(answer.isError,true,mode);
    assert.equal(answer._meta,undefined);
    assert.doesNotMatch(JSON.stringify(answer),/never sent/);
  }
});

test('WordCraft uses the Documents label shown in Files without changing the provider request',async t=>{
  const h=await fixture(t);
  const target='Documents/Team notes/Équipe 1.docx',absolute='/workspace/'+target;
  assert.deepEqual(await h.call('open_document',{path:target}),result({id:8,active:true,path:absolute}));
  assert.deepEqual(h.opens,[absolute]);
  const names=['Documents/Team Update.docx','Documents/Team Copy.docx'],seen=[];
  h.api.wordcraft=async(link,name,args,signal,request)=>{
    assert.equal(name,'save_document');
    assert.equal(args.doc,8);
    assert.equal(args.path,'/workspace/'+names[seen.length]);
    assert.equal(request.tool,'mcp__wordcraft__save_document');
    assert.ok(Object.isFrozen(request));
    seen.push(request.operation);
    if(seen.length===1)return refused('That file already exists. Choose a different name.');
    h.state.linked=null;
    return {...result({saved:true,path:args.path}),status:'saved',savedPath:args.path.slice(11)};
  };
  const pending=await h.select('save_document',{path:names[0],doc:8});
  assert.equal(await h.invoke({...pending,params:{...pending.params,
    arguments:{path:'/workspace/'+names[0],doc:8}}}),null);
  assert.deepEqual(seen,[]);
  const first=await h.call('save_document',{path:names[0],doc:8});
  assert.equal(first.isError,true);
  assert.match(first.content[0].text,/already exists/);
  assert.equal(h.state.linked.path,target);
  const second=await h.call('save_document',{path:names[1],doc:8});
  assert.equal(second.isError,false);
  assert.deepEqual(second.content[0],result({saved:true,path:'/workspace/'+names[1]}).content[0]);
  assert.match(second.content[1].text,/open_document/);
  assert.ok(!second.content[1].text.includes(names[1]));
  assert.equal(new Set(seen).size,2);
  assert.equal(h.state.linked,null);
});

test('the Files label retains all DOCX path checks and only applies to the Documents folder',async t=>{
  const h=await fixture(t);
  const invalid=['Team.docx','documents/Team.docx','Unknown/Team.docx','/Documents/Team.docx',
    'Documents/','Documents//Team.docx','Documents/../Team.docx','Documents/.draft.docx',
    'Documents/ Team.docx','Documents/Team.docx ','Documents/Team.xlsx','Documents/Team\\X.docx',
    'Documents/x\u0000.docx','Documents/\u202eteam.docx','Documents/'+('a'.repeat(2040))+'.docx'];
  for(const f of invalid)assert.equal((await h.call('open_document',{path:f})).isError,true);
  assert.equal(h.opens.length,0);
  await h.call('new_document');
  for(const f of invalid)assert.equal((await h.call('save_document',{path:f})).isError,true);
  assert.equal(h.writes.length,0);
});
