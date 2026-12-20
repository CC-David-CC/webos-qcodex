import test from 'node:test';
import assert from 'node:assert/strict';
import {documentReply,filesMcp} from '../files-mcp.mjs';
import {appMcp} from '../app-mcp.mjs';
import {weatherMcp} from '../weather-mcp.mjs';
import {desktopRequest} from '../desktop.mjs';
const descriptor={id:'open_document',description:'Fixture',parameters:{type:'object',required:['file'],
  properties:{file:{type:'string',minLength:1,maxLength:2059}},additionalProperties:false}};
const offer={options:['North Office','South Office'].map(folder=>({folder,path:'/workspace/Documents/'+folder+'/Report.docx'}))};
const user=text=>({role:'user',type:'message',content:[{type:'input_text',text}]});
const row=offer.options[1];
test('only a whole, unambiguous displayed choice can match the current reply',()=>{
  for(const text of [row.path,row.folder])assert.deepEqual(documentReply(offer,user(text)),{offer,index:1});
  for(const text of ['Report.docx','South',' South Office','Do not use '+row.folder,'"'+row.path+'"','Choose '+row.path,row.path+'\n']){
    assert.equal(documentReply(offer,user(text)),undefined);
  }
  for(const invalid of [{},null,undefined,{error:'Stale'},{options:[row,row]}])assert.equal(documentReply(invalid,user(row.folder)),undefined);
  for(const part of [{...user(row.path),role:'assistant'},{...user(row.path),type:'function_call_output'},
    {type:'message',role:'user',content:[...user(row.path).content,...user(row.folder).content]},null,undefined]){
    assert.equal(documentReply(offer,part),undefined);
  }
});
test('discovery of Files and Weather does not read any files, and only the registered tool runs',async()=>{
  const controller=new AbortController(),log=[];
  const api={catalog:()=>[{id:'weather'},{id:'files'}],weather:async()=>assert.fail(),
    async openDocument(file,signal){signal.throwIfAborted();log.push(file);return {choices:offer.options};}};
  const registrations=filesMcp(api,descriptor);
  const wx=weatherMcp(api,{id:'forecast',description:'Forecast',parameters:{type:'object',properties:{city:{type:'string'}}}});
  const guest=appMcp([...registrations,...wx],()=>true,controller.signal);
  assert.deepEqual(Object.keys(guest.commands).sort(),['files_mcp','weather_mcp']);
  const server=registrations[0].server;
  const list=await server({method:'tools/list'},controller.signal);
  assert.deepEqual(list.result.tools[0].inputSchema,descriptor.parameters);
  assert.deepEqual(log,[]);
  const invoke=(args,name='open_document',link=null)=>server({method:'tools/call',params:{name,arguments:args},link},controller.signal);
  for(const bad of [{},{file:''},{file:'Report.docx',folder:'West'},{file:42},{file:['a']}])assert.ok((await invoke(bad)).result.isError);
  assert.ok((await invoke({file:'Report.docx'},'forecast')).result.isError);
  assert.ok((await invoke({file:'Report.docx'},'open_document','unused')).result.isError);
  assert.deepEqual(log,[]);
  assert.deepEqual(JSON.parse((await invoke({file:'Report.docx'})).result.content[0].text),{choices:offer.options});
  assert.deepEqual(log,['Report.docx']);
  controller.abort();
  await assert.rejects(invoke({file:'Report.docx'}),{name:'AbortError'});
  assert.deepEqual(filesMcp({...api,catalog:()=>[]},descriptor),[]);
  assert.deepEqual(filesMcp({},descriptor),[]);
});
test('window enumeration and service errors never reveal an unshared file or its revision',async()=>{
  const api={state:()=>({paused:false,linked:null,documents:offer}),directory:()=>[{app:'wordcraft',window:'4',path:row.path}],
    catalog:()=>[{id:'files'}],openDocument:async()=>{throw Error('Private '+row.path);}};
  const signal=new AbortController().signal;
  const rows=await desktopRequest(api,['windows'],signal);
  assert.doesNotMatch(JSON.stringify(rows),/Office|Report/);
  const [provider]=filesMcp(api,descriptor);
  const reply=await provider.server({method:'tools/call',params:{name:'open_document',arguments:{file:'Report.docx'}}},signal);
  assert.ok(reply.result.isError);
  assert.doesNotMatch(JSON.stringify(reply),/Office|Report|Private/);
});

test('only a live, distinct Files choice stops automatic goal continuation',async()=>{
  const choices=offer.options;
  const status='Choose a document location';
  let shown=offer, answer={status,choices};
  const api={catalog:()=>[{id:'files'}],state:()=>({documents:shown}),openDocument:async()=>answer};
  const [{server}]=filesMcp(api,descriptor);
  const signal=new AbortController().signal;
  const invoke=async()=> (await server({method:'tools/call',params:{
    name:'open_document',arguments:{file:'Report.docx'}}},signal)).result;
  const yes=await invoke();
  assert.deepEqual(yes._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
  assert.equal(yes.isError,false);
  assert.deepEqual(yes.content,[{type:'text',text:JSON.stringify(answer)}]);
  for(const invalid of [null,{options:[]},{options:choices.map(r=>({...r}))},{options:choices.toReversed()},{options:[choices[0],choices[0]]}]){
    shown=invalid;
    assert.equal((await invoke())._meta,undefined);
  }
  for(const rows of [[],[row],[row,row],Array.from({length:9},(_,i)=>({path:row.path+i,folder:'folder'+i})),
                     [{path:'Report.docx',folder:'A'},row]]){
    shown={options:rows};answer={status,choices:rows};
    assert.equal((await invoke())._meta,undefined);
  }
  shown=offer;
  for(const v of [{status:'Ready',choices},{status},{linked:true,app:'wordcraft'}, {status:'document-location-v1'}]){
    answer=v;
    assert.equal((await invoke())._meta,undefined);
  }
});

test('a cancelled Files reply clears only its own location options',async()=>{
  for(const replaced of [false,true]){
    let shown,clears=0;
    const ctl=new AbortController();
    const next={options:offer.options.map(r=>({...r}))};
    const api={catalog:()=>[{id:'files'}],state:()=>({documents:shown}),
      dismissDocuments(){shown=undefined;clears++;},
      async openDocument(){
        shown=offer;
        ctl.abort();
        if(replaced)shown=next;
        return {status:'Choose a document location',choices:offer.options};
      }};
    const [{server}]=filesMcp(api,descriptor);
    await assert.rejects(server({method:'tools/call',params:{name:'open_document',
      arguments:{file:'Report.docx'}}},ctl.signal),{name:'AbortError'});
    assert.equal(shown,replaced?next:undefined);
    assert.equal(clears,replaced?0:1);
  }
});
