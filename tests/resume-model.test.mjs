import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistory,savedChoice} from '../history.mjs';
import {resumeCommand} from '../resume.mjs';
import {MODEL,resumeProfile} from '../models.mjs';
import {bytes,fixture,id,line,path,rollout,utf8} from './history-fixture.mjs';

const r730='qwen4-r730-gpu', nemo='nemochonk-llm-60-gpu';
const mount=api=>createHistory({...api,run:'offline-test',valid:()=>true});
const fields=(model=r730,effort='low')=>({model,reasoning_effort:effort,model_provider_id:'ncodex_webos'});
const update=(data,n=1)=>line('event_msg',{type:'thread_settings_applied',thread_id:id(n),thread_settings:data});
function picker(history,initial,profile=resumeProfile) {
  const invoke=resumeCommand({history,valid:()=>true,initial,profile});
  return async (...args)=>{
    let response='';
    const stdout=new WritableStream({write(data){response+=utf8(data);}});
    const result=await invoke({args,stdout,signal:new AbortController().signal});
    if (result) {
      assert.equal(response,'');
      return undefined;
    }
    return JSON.parse(response);
  };
}
async function chat(t,tail,prefix=rollout(1)) {
  const api=fixture();
  await api.put(path(1),prefix+tail);
  const history=mount(api);
  t.after(()=>history.close());
  const choice=savedChoice(api.records.get(path(1)).entry);
  return {api,history,choice};
}

test('only latest verified model and effort leave a chosen rollout, with one read',async t=>{
  const settings={...fields(),approval_policy:'never',permission_profile:'private',cwd:'/tmp',
    developer_instructions:'ignore',mcp_servers:['ignore'],collaboration_mode:{model:nemo}};
  const {history,api,choice}=await chat(t,update(fields(MODEL,'none'))+update(settings)+
    line('turn_context',{model:nemo,effort:'high'})+
    line('event_msg',{type:'user_message',message:JSON.stringify(fields(nemo,'xhigh'))}));
  const run=picker(history,choice);
  const list=await run('list');
  assert.equal(list.length,1);
  assert.deepEqual(Object.keys(list[0]).sort(),['cwd','id','title','updated']);
  assert.equal(api.calls.filter(c=>c.op==='history-read').length,0);
  const expected={model:r730,effort:'low'};
  assert.deepEqual(await history.prepare(choice,()=>true),expected);
  assert.deepEqual(history.device.readdir('/'),[]);
  assert.deepEqual(await run('select',id(1)),{selected:id(1),name:null,profile:expected});
  assert.equal(api.calls.filter(c=>c.op==='history-read').length,1);
  assert.ok(api.calls.every(c=>c.op==='history-read'||c.op==='history-list'));
  assert.ok(!Object.hasOwn(history.list()[0],'model'));
});

test('one thread can have multiple revisions. Read preferences only from the clicked revision',async t=>{
  const api=fixture(),alias=path(1).replace('.jsonl','_'+id(27)+'.jsonl');
  await api.put(path(1),rollout(1)+update(fields(r730,'low')));
  await api.put(alias,rollout(1)+update(fields(nemo,'high')));
  api.records.get(alias).entry.updated='2026-12-18T12:00:00Z';
  const h=mount(api);
  t.after(()=>h.close());
  const choice=savedChoice(api.records.get(path(1)).entry);
  const run=picker(h,choice);
  await h.prepare(choice,()=>true);
  assert.deepEqual((await run('select',id(1))).profile,{model:r730,effort:'low'});
  assert.deepEqual((await run('select',id(1))).profile,{model:nemo,effort:'high'});
});

test('an effort change split across writes survives a second typed resume without leaking to another chat',async t=>{
  const api=fixture();
  await api.put(path(1),rollout(1)+update(fields()));
  await api.put(path(2),rollout(2)+update(fields(MODEL,null),2));
  await api.put(path(3),rollout(3));
  const h=mount(api);
  t.after(()=>h.close());
  await h.ready;
  const run=picker(h), select=i=>run('select',id(i));
  assert.deepEqual((await select(1)).profile,{model:r730,effort:'low'});
  const f=h.device.open(path(1),{read:true,write:true,append:true});
  const before=api.records.get(path(1)).entry.bytes;
  const change=bytes(update(fields(r730,'high')));
  await f.write(before,change.subarray(0,17));
  await f.write(before+17,change.subarray(17));
  await f.fsync();
  await f.close();
  assert.deepEqual((await select(1)).profile,{model:r730,effort:'high'});
  assert.deepEqual((await select(2)).profile,{model:MODEL,effort:null});
  assert.deepEqual(await select(3),{selected:id(3),name:null});
  assert.deepEqual((await select(1)).profile,{model:r730,effort:'high'});
});

test('legacy turn contexts use the newest turn only when no explicit profile exists',async t=>{
  const {history}=await chat(t,line('turn_context',{model:MODEL,effort:'high'})+
    line('turn_context',{model:r730,effort:'low'}));
  await history.ready;
  assert.deepEqual((await picker(history)('select',id(1))).profile,{model:r730,effort:'low'});
});

test('old, incompatible and intentionally overridden profiles stay distinct',async t=>{
  const original=rollout(1);
  const cases=[
    ['no selection','',original,undefined],
    ['retired',update(fields('retired')),original,null],
    ['wrong thread',update(fields(),2),original,null],
    ['foreign provider',update({...fields(),model_provider_id:'foreign'}),original,null],
    ['foreign session',update(fields()),original.replace('ncodex_webos','other'),null],
    ['malformed',update(null),original,null],
    ['unsupported reasoning',update(fields(nemo,'none')),original,null],
    ['untrusted value',update(fields({id:r730},'low')),original,null],
    ['invalid effort type',update(fields(r730,[])),original,null],
    ['no older fallback',update(fields())+update(fields('missing')),original,null],
  ];
  for (const [label,body,prefix,expected] of cases) {
    const {history,choice}=await chat(t,body,prefix);
    assert.deepEqual(resumeProfile(await history.prepare(choice,()=>true)),expected,label);
    const result=await picker(history,choice)('select',id(1));
    assert.deepEqual(result.profile,expected,label);
    assert.equal(Object.hasOwn(result,'profile'),expected!==undefined,label);
    assert.deepEqual(await picker(history,undefined,null)('select',id(1)),{selected:id(1),name:null},label);
  }
});

test('profiles are bounded by the catalog and effort of the actual model',()=>{
  for (const model of [r730,MODEL,nemo]) {
    for (const effort of [null,'provider','low','high','xhigh','none','medium','max','',false,{},'low\n']) {
      const permitted=[null,'provider','low','high','xhigh'].includes(effort) || model!==nemo && effort==='none';
      assert.deepEqual(resumeProfile({model,effort,unknown:'ignored'}),permitted?{model,effort}:null);
    }
  }
});

test('changed or cancelled revisions produce no native response or model settings',async t=>{
  const {history,choice,api}=await chat(t,update(fields()));
  await history.prepare(choice,()=>true);
  await api.put(path(1),rollout(1)+update(fields(nemo,'xhigh')));
  assert.equal(await picker(history,choice)('select',id(1)),undefined);
  assert.deepEqual(history.device.readdir('/'),[]);
  const other=await chat(t,update(fields()));
  await assert.rejects(other.history.prepare(other.choice,()=>false),{code:'ESTALE'});
  assert.equal(other.api.calls.filter(c=>c.op==='history-read').length,0);
});
