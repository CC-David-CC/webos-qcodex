// Synthetic history transport. PostgreSQL transaction semantics are covered
// by test_goals.py. No login, external server or model request is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistory,savedChoice,sameRevision} from '../history.mjs';
import {resumeCommand} from '../resume.mjs';
import {fixture,bytes,day,event,id,line,path,rollout,utf8} from './history-fixture.mjs';

const mount = api => createHistory({...api,valid:()=>true,run:crypto.randomUUID()});
const marker = line('response_item',{type:'message',role:'user',content:[],
  internal_chat_message_metadata_passthrough:{content_item_kinds:['user.goal']}});
const sample = Object.freeze({threadId:id(1),goalId:id(7),status:'paused',objective:'Test a résumé 🌳',
  tokenBudget:'9223372036854775807',tokensUsed:'9007199254740993',timeUsedSeconds:'55',
  createdAtMs:'10',updatedAtMs:'19'});
const conflict = () => {throw Object.assign(Error('changed'),{status:409});};
const goals = api => api.calls.filter(c=>c.op==='history-goal');

async function account(snapshot=sample) {
  const api=fixture();
  await api.seed(2);
  const seeded=api.records.get(path(1));
  seeded.entry.goalVersion=crypto.randomUUID();
  seeded.goal=snapshot;
  const request=api.files.request;
  const seen=new Map();
  api.files.request=async (op,fields)=>{
    const current=api.records.get(fields.path);
    const stamp=current?.entry.goalVersion;
    if(op==='history-goal'){
      api.calls.push({op,...fields});
      if(seen.has(fields.mutation)){
        const before=seen.get(fields.mutation);
        assert.deepEqual(fields,before.fields);
        if(stamp!==before.reply.goalVersion)conflict();
        return before.reply;
      }
      if(!current||fields.nameVersion!==current.entry.nameVersion||fields.expected!==current.entry.sha256||
         fields.goalVersion!==(stamp??null))conflict();
      const reply={goalVersion:crypto.randomUUID(),nameVersion:fields.nameVersion,sha256:fields.expected};
      current.entry.goalVersion=reply.goalVersion;
      current.goal=fields.goal;
      seen.set(fields.mutation,{fields,reply});
      if(api.lose){api.lose=false;throw Object.assign(Error('dropped'),{status:503});}
      return reply;
    }
    if(op!=='history-read'&&op!=='history-save')return request(op,fields);
    if((fields.goalVersion??null)!==(stamp??null)||
        (fields.nameVersion&&current.entry.nameVersion!==fields.nameVersion))conflict();
    const result=await request(op,fields);
    if(stamp) {
      result.goalVersion=stamp;
      const row=api.records.get(fields.path);
      row.entry.goalVersion=stamp;
      row.goal=current.goal;
      if(op==='history-read'){
        if(api.interrupted)result.goalPending=true;
        else result.goal=current.goal;
      }
    }
    return result;
  };
  return api;
}

async function invoke(cmd,args,text=''){
  const output=[];
  const stdin=new ReadableStream({start(c){if(text)c.enqueue(bytes(text));c.close();}});
  const stdout=new WritableStream({write(value){output.push(...value);}});
  const code=await cmd({args,stdin,stdout,signal:new AbortController().signal});
  if(code){assert.deepEqual(output,[]);return undefined;}
  return JSON.parse(utf8(new Uint8Array(output)));
}
async function open(api) {
  const h=mount(api);
  await h.ready;
  await h.resume(path(1));
  return {h,...await h.goalOpen(id(1))};
}

test('protected choices bind opaque revision, state never appears in picker, restore is inert',async()=>{
  for(const status of ['active','paused','blocked','usage_limited','budget_limited','complete']){
    const api=await account({...sample,status});
    const h=mount(api);
    await h.ready;
    const row=h.list()[0];
    const initial=savedChoice(row);
    assert.ok(initial.goalVersion);
    assert.ok(!JSON.stringify(h.list()).includes(sample.objective));
    assert.equal(sameRevision({...row,goalVersion:id(88)},initial),false);
    assert.throws(()=>savedChoice({...row,goalVersion:null}));
    const cmd=resumeCommand({history:h,valid:()=>true,initial});
    await h.prepare(initial,()=>true);
    assert.equal(await invoke(cmd,['goal-open',id(1)]),undefined);
    assert.deepEqual(await invoke(cmd,['select',id(1)]),{selected:id(1),name:null});
    assert.equal(await invoke(cmd,['goal-open',id(2)]),undefined);
    const info=await invoke(cmd,['goal-open',id(1)]);
    assert.deepEqual(info.goal,{...sample,status:status==='active'?'paused':status});
    assert.deepEqual(Object.keys(info).sort(),['goal','ticket','unavailable']);
    assert.equal(info.unavailable,null);
    const body=JSON.stringify({ticket:info.ticket,goal:info.goal})+'\n';
    assert.deepEqual(await invoke(cmd,['goal-write',id(1)],body),{ticket:info.ticket});
    assert.equal(goals(api).length,0);
    await h.close();
  }
});

test('same bytes and name with different goal revisions refuse boot and stale siblings',async()=>{
  const api=await account();
  const pending=mount(api);await pending.ready;
  const initial=savedChoice(pending.list()[0]);
  await pending.prepare(initial,()=>true);
  const a=await open(api),b=await open(api);
  const reply=await a.h.goalWrite(id(1),{ticket:a.ticket,goal:null});
  assert.notEqual(reply.ticket,a.ticket);
  await assert.rejects(pending.resume(path(1),()=>true,initial),{code:'ESTALE'});
  await assert.rejects(b.h.goalWrite(id(1),{ticket:b.ticket,goal:{...sample,status:'active'}}),{code:'ESTALE'});
  await assert.rejects(b.h.close(),{code:'ESTALE'});
  await assert.rejects(a.h.goalWrite(id(1),{ticket:a.ticket,goal:sample}),{code:'ESTALE'});
  const restored=await open(api);
  assert.equal(restored.goal,null);
  assert.equal(restored.unavailable,null);
  await Promise.all([pending.close(),a.h.close(),restored.h.close()]);
});

test('lost receipt retries the exact mutation, replay does not alter state, selection invalidates old tickets',async()=>{
  const api=await account();
  api.lose=true;
  const {h,ticket}=await open(api);
  const update={ticket,goal:{...sample,objective:'new'}};
  const saved=await h.goalWrite(id(1),update);
  assert.deepEqual(goals(api).map(x=>x.mutation),[goals(api)[0].mutation,goals(api)[0].mutation]);
  assert.deepEqual(await h.goalWrite(id(1),update),saved);
  assert.equal(goals(api).length,2);
  await h.resume(path(2));
  await assert.rejects(h.goalWrite(id(1),{ticket:saved.ticket,goal:null}));
  await h.resume(path(1));
  await assert.rejects(h.goalWrite(id(1),{ticket:saved.ticket,goal:null}));
  assert.deepEqual((await h.goalOpen(id(1))).goal,update.goal);
  await h.close();
});

test('unconfirmed goal marker is distinct from a clear and from plain text',async()=>{
  const api=await account();
  api.interrupted=true;
  const a=await open(api);
  assert.equal(a.goal,null);
  assert.equal(a.unavailable,'interrupted');
  await a.h.close();
  for (const record of [marker,event('/goal resume')]) {
    const api=fixture();await api.put(path(1),rollout(1)+record);
    const {h,goal,unavailable}=await open(api);
    assert.equal(goal,null);
    assert.equal(unavailable,record===marker?'legacy':null);
    assert.equal(goals(api).length,0);
    await h.close();
  }
});

test('new chat is persisted before first goal, appends and later markers serialize with checkpoints',async()=>{
  const api=await account();
  const h=mount(api);await h.ready;
  for(const folder of ['/2026','/2026/12',day])h.device.mkdir(folder);
  const file=h.device.create(path(9));
  await file.write(0,bytes(rollout(9)+marker));
  const {ticket}=await h.goalOpen(id(9));
  const goal={...sample,threadId:id(9)};
  let result=await h.goalWrite(id(9),{ticket,goal});
  const first=goals(api)[0];
  assert.equal(first.goalVersion,null);
  assert.equal(first.path,path(9));
  assert.equal(first.expected,api.records.get(path(9)).entry.sha256);
  assert.equal(first.nameVersion,api.records.get(path(9)).entry.nameVersion);
  await file.write(file.getattr().size,bytes(event('ordinary question')));
  await file.fsync();
  assert.deepEqual(await h.goalWrite(id(9),{...result,goal}),result);
  assert.equal(goals(api).length,1);
  await file.write(file.getattr().size,bytes(marker));
  // The current row can still be present between a clear instruction
  // and the native delete. A periodic sample cannot confirm that row.
  assert.deepEqual(await h.goalWrite(id(9),{...result,goal}),{...result,pending:true});
  assert.deepEqual(await h.goalWrite(id(9),{...result,goal:{...goal,timeUsedSeconds:'56'}}),{...result,pending:true});
  assert.equal(goals(api).length,1);
  await file.write(file.getattr().size,bytes(line('event_msg',{type:'thread_goal_updated',threadId:id(9),goal})));
  result=await h.goalWrite(id(9),{...result,goal});
  assert.equal(goals(api).length,2);
  await h.goalWrite(id(9),{...result,goal:null});
  assert.equal(goals(api).length,3);
  const calls=api.calls.filter(item=>item.op==='history-save');
  assert.ok(calls.slice(1).every(item=>item.goalVersion&&item.nameVersion));
  await file.close();
  await h.close();
});

test('an outage across all immediate retries replays a single committed mutation',async()=>{
  const api=await account();
  const {h,ticket}=await open(api);
  const request=api.files.request;
  let failures=3;
  api.files.request=async(op,fields)=>{
    const reply=await request(op,fields);
    if(op==='history-goal' && failures-- > 0) throw Object.assign(Error('offline'),{status:503});
    return reply;
  };
  const clear={ticket,goal:null};
  await assert.rejects(h.goalWrite(id(1),clear));
  const version=api.records.get(path(1)).entry.goalVersion;
  await assert.rejects(h.goalWrite(id(1),{ticket,goal:sample}),{code:'EBUSY'});
  const result=await h.goalWrite(id(1),clear);
  assert.notEqual(result.ticket,ticket);
  assert.equal(h.list()[0].goalVersion,version);
  assert.equal(goals(api).length,4);
  assert.equal(new Set(goals(api).map(item=>item.mutation)).size,1);
  await h.close();
});

test('bridge rejects malformed snapshots, extra grants, sibling requests and oversized envelopes',async()=>{
  const api=await account();
  const {h,ticket}=await open(api);
  const cmd=resumeCommand({history:h,valid:()=>true});
  const invalid=[{threadId:id(2)},{goalId:undefined},{status:'other'},{objective:' '},{objective:'\0'},
    {objective:'🌳'.repeat(4001)},{choices:[]},{grant:true},{tokensUsed:1},{tokenBudget:'0'},
    {timeUsedSeconds:'01'},{updatedAtMs:'9223372036854775808'}];
  for(const bad of invalid){
    assert.equal(await invoke(cmd,['goal-write',id(1)],JSON.stringify({ticket,goal:{...sample,...bad}})+'\n'),undefined);
  }
  for(const body of ['\n','x'.repeat(65537),JSON.stringify({ticket,goal:null}),
    '{"ticket":"'+ticket+'","goal":null,"goal":null}\n']){
    assert.equal(await invoke(cmd,['goal-write',id(1)],body),undefined);
  }
  assert.equal(goals(api).length,0);
  await h.close();
});
