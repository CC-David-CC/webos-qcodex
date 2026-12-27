import {requiredFields} from './schema-sample.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {result,refused} from '../app-mcp.mjs';
import {linkedPhotoMcp} from '../photo-editor-mcp.mjs';
import {photoSession} from './photo-session.mjs';
const bytes=readFileSync(process.env.PHOTOCRAFT_MCP_CATALOG);
const tools=JSON.parse(bytes);
const path='/workspace/Pictures/Lake.pcraft';

async function setup(t) {
  const life=new AbortController(),state={linked:null},ops=[];
  t.after(()=>{life.abort();delete globalThis.document;});
  globalThis.document={baseURI:'https://desktop.invalid/viewer/'};
  const request=t.mock.method(globalThis,'fetch',async()=>new Response(bytes));
  function attach(file) {
    state.linked={app:'photocraft',window:'5',link:randomUUID(),path:file?.slice(11)??'Untitled',sharedView:true};
    return {linked:true,window:'5',app:'photocraft',status:'Ready',...(file?{path:file}:{})};
  }
  const api={catalog:()=>[{id:'photocraft'},{id:'files'}],state:()=>state,
    async newPhotocraft(args,signal,request){ops.push(request);return attach();},
    async openDocument(file){ops.push(file);return attach(file);},
    async flipPhoto(file,output,signal,request){ops.push(request);return {file,output};},
    async photocraft(link,name,args,signal,request){
      assert.equal(link,state.linked.link);
      assert.ok(Object.isFrozen(request));
      assert.equal(request.tool,'mcp__photocraft__'+name);
      ops.push(request);
      if(name==='doc_close'){
        state.linked=null;
        return {...result({closed:true,path}),status:'closed'};
      }
      if(["doc_export_layers","doc_export_data_sets"].includes(name))return result({files:[args.dir+"/test.png"],count:1});
      if(['render_preview','ui_screenshot'].includes(name)){
        const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        return {content:[{type:'image',mimeType:'image/png',data}],isError:false};
      }
      if(name==='doc_save'){
        state.linked=null;
        return {...result({path:args.path??path}),status:'saved',savedPath:(args.path??path).slice(11)};
      }
      if(name==='doc_export')return result({path:args.path,bytes:487});
      return {...result({name}),private:'never returned'};
    }};
  const h=await photoSession(api,life.signal);
  const [url,options]=request.mock.calls[0].arguments;
  assert.equal(url.href,'https://desktop.invalid/viewer/photocraft/mcp-tools.json');
  assert.deepEqual([options.credentials,options.mode,options.redirect],['omit','same-origin','error']);
  return {...h,api,life,request,ops,state,attach};
}

test('a detached canvas does not suggest an impossible inspection or replay',async t=>{
  const h=await setup(t);
  for(const name of ['session_list','doc_inspect']){
    const r=await h.call(name);
    assert.equal(r.isError,true);
    assert.match(r.content[0].text,/No PhotoCraft project is linked/);
    assert.doesNotMatch(r.content[0].text,/Use doc_inspect/);
    assert.equal(h.ops.length,0);
  }
  assert.ok(!(await h.call('doc_new',{width:64,height:64})).isError);
  assert.ok(!(await h.call('doc_inspect')).isError);
});

test('the guest lists the signed native catalog including exactly one flip_copy',async t=>{
  const h=await setup(t);
  assert.deepEqual(h.names,tools.map(t=>t.name));
  assert.equal(h.names.filter(n=>n==='flip_copy').length,1);
  for(const n of h.names)assert.ok(h.config.includes('[mcp_servers.photocraft.tools.'+n+']\napproval_mode = "approve"'));
  assert.ok(!tools.find(t=>t.name==='control_call').inputSchema.properties.method.enum.includes('app.quit'));
  for(const body of [new Response('[]'),new Response(bytes.toString()+' '),new Response('',{status:404})]){
    h.request.mock.mockImplementation(async()=>body);
    assert.deepEqual(await linkedPhotoMcp(h.api,{take(){}},h.life.signal),[]);
  }
});
test('only a matching completed call reaches a linked inspected canvas, exactly once',async t=>{
  const h=await setup(t);
  assert.ok((await h.call('doc_new',{width:4096,height:4096})).isError);
  assert.ok(!(await h.call('doc_new',{width:64,height:48})).isError);
  assert.ok((await h.call('command_run',{id:'layer.new.layer'})).isError);
  assert.ok(!(await h.call('doc_inspect')).isError);
  assert.equal(h.ops.length,2);
  const packet=await h.select('command_run',{id:'image.adjustments.invert'});
  const first=await h.invoke(packet);
  assert.equal(first.result.isError,false);
  assert.doesNotMatch(JSON.stringify(first.result),/never returned/);
  assert.equal(await h.invoke(packet),null);
  assert.equal(h.ops.length,3);
  const mismatch=await h.select('command_run',{id:'select.all'},{name:'doc_close'});
  assert.equal(await h.invoke(mismatch),null);
  assert.equal(h.ops.length,3);
});
test('manual link requires inspection and shared undo requires a new read after an edit',async t=>{
  const h=await setup(t);
  h.attach(path);
  assert.ok((await h.call('command_run',{id:'edit.undo'})).isError);
  assert.ok(!(await h.call('doc_inspect')).isError);
  assert.ok(!(await h.call('command_run',{id:'select.all'})).isError);
  assert.ok((await h.call('command_run',{id:'edit.undo'})).isError);
  await h.call('doc_inspect');
  assert.ok((await h.call('command_batch',{steps:[{id:'edit.undo'}]})).isError);
  assert.ok(!(await h.call('ui_menu_invoke',{id:'edit.undo'})).isError);
  h.attach('/workspace/Pictures/Elsewhere.pcraft');
  assert.ok((await h.call('command_run',{id:'select.all'})).isError);
  assert.equal(h.ops.length,4);
});
test('exact project and PNG destinations, no retarget, save consumes the link',async t=>{
  const h=await setup(t);
  for(const bad of ['../a.pcraft','/workspace/../b.pcraft','/workspace/.d/b.pcraft','/workspace/a.pdf'])
    assert.ok((await h.call('doc_open',{path:bad})).isError);
  assert.equal(h.ops.length,0);
  assert.ok(!(await h.call('doc_open',{path})).isError);
  await h.call('doc_inspect');
  assert.ok((await h.call('doc_open',{path})).isError);
  assert.ok((await h.call('doc_export',{path})).isError);
  assert.ok(!(await h.call('doc_export',{path:'/workspace/Views/Lake.png'})).isError);
  assert.ok(!(await h.call('doc_save')).isError);
  assert.equal(h.state.linked,null);
  assert.ok((await h.call('doc_save')).isError);
  assert.equal(h.ops.length,4);
});
test('shape, bounds and an unconfirmed write do not fall back to another tool',async t=>{
  const h=await setup(t);
  h.attach(path);
  await h.call('doc_inspect');
  for(const [name,args] of [['doc_inspect',{index:1}],['command_batch',{steps:Array(17).fill({id:'select.all'})}],
    ['command_run',{id:'select.all',wait:false}],['doc_export',{path,window:1}],['render_preview',{max_side:1025}]])
    assert.ok((await h.call(name,args)).isError);
  assert.equal(h.ops.length,1);
  h.api.photocraft=async()=>result({path});
  assert.ok((await h.call('doc_save')).isError);
  h.api.photocraft=async()=>refused('check');
  assert.ok((await h.call('doc_inspect')).isError);
});

test('every linked canvas command crosses the provider with only its advertised fields',async t=>{
  const h=await setup(t);
  assert.equal((await h.call('doc_open',{path})).isError,false);
  for(const {name,inputSchema} of tools){
    if(['flip_copy','doc_open','doc_new','doc_inspect','doc_export','doc_save','doc_close'].includes(name))continue;
    assert.equal((await h.call('doc_inspect')).isError,false);
    const args=requiredFields(inputSchema);
    if(args.dir)args.dir='/workspace/Pictures';
    if('path' in args)args.path='/workspace/Pictures/Example.'+(name==='doc_import_data_sets'?'csv':'png');
    const before=h.ops.length;
    assert.equal((await h.call(name,args)).isError,false,name);
    assert.equal(h.ops.length,before+1,name);
    assert.equal(h.ops.at(-1).tool,'mcp__photocraft__'+name);
    assert.equal((await h.call(name,{...args,unknownFixtureField:1})).isError,true);
    assert.equal(h.ops.length,before+1);
  }
  assert.equal((await h.call('doc_inspect')).isError,false);
  assert.equal((await h.call('doc_close')).isError,false);
  assert.equal(h.state.linked,null);
});
