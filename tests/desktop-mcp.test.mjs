import test from 'node:test';
import assert from 'node:assert/strict';
import {appMcp} from '../app-mcp.mjs';
import {desktopMcp} from '../desktop-mcp.mjs';

const field={type:'string',minLength:1,maxLength:64};
const tool=(id,properties={},required=Object.keys(properties))=>({
  id,description:'Fixture for '+id,parameters:{type:'object',properties,required,additionalProperties:false}
});
const windowCommands=[tool('list_apps',{filter:field},[]),tool('list_windows'),tool('launch_app',{app:field}),
  tool('focus_window',{target:field}),tool('arrange_window',{target:field,layout:{type:'string',enum:['left','right']}})];

test('Desktop availability follows the trusted host, with no fallback to shell or guessed files',async()=>{
  assert.deepEqual(desktopMcp(null),[]);
  assert.deepEqual(desktopMcp({windowCommands}),[]);
  assert.deepEqual(desktopMcp({manageWindow(){}}),[]);
  const controller=new AbortController(),log=[];
  const providers=desktopMcp({windowCommands,async manageWindow(name,args,signal){
    assert.equal(signal,controller.signal);
    log.push([name,args]);
    if(name==='focus_window')return {error:'Window or layout changed.'};
    return {ok:true};
  }});
  const [{server}]=providers;
  const guest=appMcp(providers,()=>true,controller.signal);
  assert.deepEqual(Object.keys(guest.commands),['desktop_mcp']);
  const {result:{tools}}=await server({method:'tools/list'},controller.signal);
  assert.deepEqual(tools.map(t=>t.name),windowCommands.map(t=>t.id));
  const invoke=(name,args,link=null)=>server({method:'tools/call',params:{name,arguments:args},link},controller.signal);
  for (const [name,args,link] of [
    ['unknown',{}],['launch_app',{app:''}],['launch_app',{path:'Documents/File'}],
    ['arrange_window',{target:1,layout:'left'}],['arrange_window',{target:'w1',layout:'guess'}],
    ['arrange_window',{target:'w1',layout:'left',app:'files'}],['list_windows',{},'document-handle']
  ]) assert.ok((await invoke(name,args,link)).result.isError);
  assert.deepEqual(log,[]);
  assert.deepEqual(JSON.parse((await invoke('list_windows',{})).result.content[0].text),{ok:true});
  const args={target:'w7-observed',layout:'right'};
  assert.equal((await invoke('arrange_window',args)).result.isError,false);
  assert.ok((await invoke('focus_window',{target:args.target})).result.isError);
  assert.deepEqual(log,[['list_windows',{}],['arrange_window',args],['focus_window',{target:args.target}]]);
  controller.abort();
  await assert.rejects(invoke('list_windows',{}),{name:'AbortError'});
});

test('losing the terminal while the host is opening never returns a false launch receipt',async()=>{
  const cancel=new AbortController();
  const [{server}]=desktopMcp({windowCommands,async manageWindow(){cancel.abort();return {status:'Launched'};}});
  const task=server({method:'tools/call',params:{name:'launch_app',arguments:{app:'files'}}},cancel.signal);
  await assert.rejects(task,{name:'AbortError'});
});

test('each desktop tool hands the verified arguments to the host once',async()=>{
  const controller=new AbortController(),log=[];
  const [{server}]=desktopMcp({windowCommands,async manageWindow(name,args){
    log.push([name,args]);
    return {ok:true};
  }});
  for(const [name,args] of [
    ['list_apps',{}],['launch_app',{app:'files'}],['list_windows',{}],
    ['focus_window',{target:'w1'}],['arrange_window',{target:'w1',layout:'left'}]
  ]){
    const before=log.length;
    const reply=await server({method:'tools/call',params:{name,arguments:args}},controller.signal);
    assert.equal(reply.result.isError,false,name);
    assert.equal(log.length,before+1);
    assert.deepEqual(log.at(-1),[name,args]);
  }
  controller.abort();
});
