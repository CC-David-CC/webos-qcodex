import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {createHistory,savedChoice} from '../history.mjs';

const timestamp='2026-01-01T12:00:00Z';
const encode=rows=>Buffer.from(rows.map(row=>JSON.stringify(row)+'\n').join(''));
const sha=data=>createHash('sha256').update(data).digest('hex');
const event=(type,fields={})=>({timestamp,type:'event_msg',payload:{type,...fields}});
const mark='ksu.codes/awaitUserInput';
function fixture(server='weather',thread=randomUUID()) {
  const turn=randomUUID(), actor={thread_id:thread,turn_id:turn}, root={turn_id:turn,root_turn_id:turn};
  const call=randomUUID(), answer=randomUUID(), weather=server==='weather';
  const kind=weather?'weather-place-v1':'document-location-v1',tool=weather?'forecast':'open_document';
  const response=(type,fields)=>({timestamp,type:'response_item',payload:{
    type,internal_chat_message_metadata_passthrough:{turn_id:turn},...fields}});
  const result={isError:false,_meta:{[mark]:kind},content:[{type:'text',text:'opaque output'}]};
  const rows=[
    {timestamp,type:'session_meta',payload:{id:thread,cwd:'/workspace'}},
    event('thread_goal_updated',{threadId:thread,goal:{threadId:thread,status:'active',objective:'Goal'}}),
    event('task_started',{...root,turn_attribution:{...root,turn_trigger:'goal'}}),
    response('function_call_output',{namespace:'agent',name:'goal_objective',output:'Goal'}),
    response('function_call',{namespace:'mcp__'+server,name:tool,call_id:call,status:'completed'}),
    event('item_completed',{...actor,item:{type:'McpToolCall',id:call,server,tool,status:'completed',result}}),
    response('function_call_output',{call_id:call,output:[{type:'input_text',text:'opaque output'}]}),
    event('item_completed',{...actor,item:{type:'AgentMessage',id:answer,content:[{type:'Text',text:'Answer'}]}}),
    response('message',{role:'assistant',status:'completed',id:answer,content:[{type:'output_text',text:'Answer'}]}),
    event('task_complete',{...root,last_agent_message:'Answer'}),
  ];
  return {thread,turn,kind,rows};
}

async function mount(samples,read) {
  const control=new AbortController(), calls=[], saved=new Map();
  for (const {thread,rows} of samples) {
    const data=encode(rows),path='/2026/01/01/rollout-2026-01-01T12-00-00-'+thread+'.jsonl';
    const entry={path,bytes:data.length,sha256:sha(data),nameVersion:randomUUID(),cwd:'/workspace',
      updated:timestamp,name:null,title:'Saved conversation'};
    saved.set(path,{entry,data});
  }
  const files={async request(action,args) {
    calls.push(action);
    if (action==='history-list') return {entries:[...saved.values()].map(x=>({...x.entry}))};
    const r=saved.get(args.path);
    assert.equal(args.expected,r.entry.sha256);
    if (action==='history-read') {
      if (read) await read(r);
      return {...r.entry,data:r.data.toString('base64')};
    }
    assert.equal(action,'history-save');
    r.data=Buffer.from(args.data,'base64');
    return Object.assign(r.entry,{sha256:sha(r.data),bytes:r.data.length});
  }};
  const h=createHistory({files,run:randomUUID(),valid:()=>true,signal:control.signal});
  assert.equal(h.pendingQuestion(),null);
  await h.ready;
  return {h,control,calls,saved,choices:h.list().map(savedChoice)};
}

test('a verified saved selection gives one stable, frozen kind and nothing else',async()=>{
  const {h,calls,choices}=await mount([fixture(),fixture('files')]);
  const [weather,files]=choices, ok=()=>true;
  await h.prepare(weather,ok);
  assert.equal(h.pendingQuestion(),null);
  const row=await h.resume(weather.path,ok,weather);
  const first=h.pendingQuestion();
  assert.equal('question' in row,false);
  assert.deepEqual(Reflect.ownKeys(first),['kind']);
  assert.deepEqual(first,{kind:'weather-place-v1'});
  assert.equal(h.pendingQuestion(),first);
  assert.ok(Object.isFrozen(first));
  assert.deepEqual(calls,['history-list','history-read','history-list']);
  h.unselect();
  assert.equal(h.pendingQuestion(),null);
  h.select(files.path);
  const file=h.device.open(files.path,{read:true});
  await file.read(0,1);
  assert.equal(h.pendingQuestion(),null);
  await file.close();
  await h.resume(files.path);
  const second=h.pendingQuestion();
  assert.deepEqual(second,{kind:'document-location-v1'});
  assert.ok(Object.isFrozen(second));
  assert.notEqual(first,second);
  await h.resume(weather.path);
  assert.notEqual(h.pendingQuestion(),first);
  assert.deepEqual(h.pendingQuestion(),first);
  await h.close();
  assert.equal(h.pendingQuestion(),null);
});

test('no hint from prose, incomplete, conflicting or stale records',async()=>{
  const sample=fixture(), end=sample.rows.length;
  for (let cut=1;cut<end;cut++) {
    const {h,choices:[choice]}=await mount([{...sample,rows:sample.rows.slice(0,cut)}]);
    await h.resume(choice.path);
    assert.equal(h.pendingQuestion(),null,'cut at '+cut);
    await h.close();
  }
  const invalid=[
    p=>{p[1].goal.status='paused';},p=>{p[1].threadId=randomUUID();},
    p=>{p[2].turn_attribution.turn_trigger='user';},p=>{p[2].root_turn_id=randomUUID();},
    p=>{p[3].namespace='wrong';},p=>{p[3].internal_chat_message_metadata_passthrough.turn_id=randomUUID();},
    p=>{p[4].call_id=randomUUID();},p=>{p[4].namespace='mcp__files';},
    p=>{p[5].thread_id=randomUUID();},p=>{p[5].turn_id=randomUUID();},
    p=>{p[5].item.server='other';},p=>{p[5].item.tool='other';},
    p=>{p[5].item.status='failed';},p=>{p[5].item.error={};},
    p=>{p[5].item.result.isError=true;},p=>{delete p[5].item.result.isError;},
    p=>{delete p[5].item.result._meta;},p=>{p[5].item.result._meta.extra=true;},
    p=>{p[5].item.result._meta[mark]='document-location-v1';},
    p=>{p[5].item.result._meta[mark]='weather-place-v2';},
    p=>{p[5].item.result.content[0].text='weather-place-v1';},
    p=>{p[6].call_id=randomUUID();},p=>{p[6].output=[];},
    p=>{p[2].thread_id=randomUUID();},p=>{p[3].output='A different goal';},
    p=>{p[5].item.result.error={};},p=>{p[6].status='failed';},
    p=>{p[7].item.status='incomplete';},p=>{p[9].status='failed';},
    p=>{p[7].item.id=randomUUID();},p=>{p[8].status='incomplete';},
    p=>{p[9].type='turn_aborted';},p=>{p[9].turn_id=randomUUID();},
  ];
  for (const change of invalid) {
    const altered=structuredClone(sample);
    change(altered.rows.map(row=>row.payload));
    const {h,choices:[choice]}=await mount([altered]);
    await h.resume(choice.path);
    assert.equal(h.pendingQuestion(),null,String(change));
    await h.close();
  }
});

test('only the newest unambiguous goal turn counts',async()=>{
  const first=fixture(), next=fixture('files',first.thread);
  const later=[event('turn_aborted'),event('thread_rolled_back'),event('task_started'),
    event('item_completed',{item:{type:'UserMessage'}}),event('unknown'),
    ...first.rows.slice(1),...['user.goal','user.text'].map(kind=>({timestamp,type:'response_item',
      payload:{type:'message',role:'user',internal_chat_message_metadata_passthrough:{content_item_kinds:[kind]}}}))];
  for (const row of later) {
    const {h,choices:[choice]}=await mount([{...first,rows:[...first.rows,row]}]);
    await h.resume(choice.path);
    assert.equal(h.pendingQuestion(),null,row.payload.type);
    await h.close();
  }
  const {h,choices:[choice]}=await mount([{...first,rows:[...first.rows,...next.rows.slice(2)]}]);
  await h.resume(choice.path);
  assert.deepEqual(h.pendingQuestion(),{kind:next.kind});
  await h.close();
});

test('a changed selection, digest mismatch or lost owner cannot reveal a pending question',async()=>{
  const bad=await mount([fixture()],r=>{r.data[0]^=1;});
  await assert.rejects(bad.h.resume(bad.choices[0].path),{code:'EIO'});
  assert.equal(bad.h.pendingQuestion(),null);
  await bad.h.close();
  const stale=await mount([fixture()]), ok=()=>true;
  const choice=stale.choices[0];
  await stale.h.prepare(choice,ok);
  stale.saved.delete(choice.path);
  await assert.rejects(stale.h.resume(choice.path,ok,choice),{code:'ESTALE'});
  assert.equal(stale.h.pendingQuestion(),null);
  await stale.h.close();
  const {h,control,choices:[r]}=await mount([fixture()]);
  await h.resume(r.path);
  assert.ok(h.pendingQuestion());
  control.abort();
  assert.equal(h.pendingQuestion(),null);
});

test('the first appended byte clears a hint even before a complete line is saved',async()=>{
  const {h,choices:[choice]}=await mount([fixture()]);
  await h.resume(choice.path);
  assert.ok(h.pendingQuestion());
  const file=h.device.open(choice.path,{write:true,append:true});
  const data=encode([event('token_count')]);
  await file.write(0,data.subarray(0,1));
  assert.equal(h.pendingQuestion(),null);
  await file.write(1,data.subarray(1));
  await file.close();
  await h.flush();
  assert.equal(h.pendingQuestion(),null);
  await h.close();
});

test('only known CLI startup records can precede the goal result',async()=>{
  const {thread,turn,rows,kind}=fixture();
  const context=(role,kinds,origins)=>({timestamp,type:'response_item',payload:{
    type:'message',role,content:kinds.map(()=>({type:'input_text',text:'Context'})),
    internal_chat_message_metadata_passthrough:{turn_id:turn,content_item_kinds:kinds,
      content_item_metadata:origins.map(type=>({provenance:{type}}))}}});
  const host=context('developer',['host_skills.instructions','permissions.instructions'],['skills','harness']);
  const environment=context('user',['environments.environment_context'],['harness']);
  const goal=context('user',['goal.internal_context'],['harness']);
  const state={timestamp,type:'world_state',payload:{}};
  const usage={timestamp,type:'token_usage_record',payload:{turn_id:turn,thread_id:thread}};
  const start={timestamp,type:'turn_context',payload:{turn_id:turn}};
  const settings=event('thread_settings_applied'), tokens=event('token_count');
  for(const [startup,extra,valid] of [
    [[host,environment,state,start,settings],[goal],true],
    [[start],[goal],true],
    [[host,context('user',['user.text'],['user']),start],[goal],false],
    [[start],[context('user',['goal.internal_context'],['user'])],false],
    [[start],[context('user',['goal.internal_context','user.text'],['harness','user'])],false],
    [[start],[context('user',['user.goal'],['harness'])],false],
    [[start],[environment],false],
    [[start],[{...usage,payload:{...usage.payload,thread_id:randomUUID()}}],false],
  ]) {
    const events=[rows[0],settings,context('user',['user.goal'],['harness']),rows[1],rows[2],...startup,
      rows[3],state,...extra,rows[4],usage,rows[5],rows[6],tokens,rows[7],rows[8],usage,tokens,rows[9]];
    const {h,choices:[choice]}=await mount([{thread,rows:events}]);
    await h.resume(choice.path);
    assert.deepEqual(h.pendingQuestion(),valid?{kind}:null);
    await h.close();
  }
});

test('malformed optional fields suppress only the hint, preserving every saved byte',async()=>{
  const sample=fixture();
  for (const value of [undefined,null,0,false,'text',{},[],[null],{0:{type:'text'},length:1}]) {
    for (const edit of [
      p=>{p[1].goal=value;},p=>{p[2].turn_attribution=value;},
      p=>{p[3].internal_chat_message_metadata_passthrough=value;},p=>{p[4].namespace=value;},
      p=>{p[5].item=value;},p=>{p[5].item.result=value;},p=>{p[5].item.result._meta=value;},
      p=>{p[5].item.result.content=value;},p=>{p[5].item.result.content[0]=value;},
      p=>{p[6].output=value;},p=>{p[7].item.content=value;},p=>{p[8].content=value;},
      p=>{p[9].last_agent_message=value;},
    ]) {
      const altered=structuredClone(sample);
      edit(altered.rows.map(row=>row.payload));
      const {h,choices:[choice]}=await mount([altered]);
      await h.resume(choice.path);
      assert.equal(h.pendingQuestion(),null,String(edit));
      const file=h.device.open(choice.path,{read:true});
      assert.deepEqual(Buffer.from(await file.read(0,choice.bytes)),encode(altered.rows));
      await file.close();
      await h.close();
    }
  }
});

test('a new branch in the selected thread cannot inherit the saved hint',async()=>{
  const {h,choices:[choice]}=await mount([fixture()]);
  await h.resume(choice.path);
  assert.ok(h.pendingQuestion());
  const branch=h.device.create(choice.path.replace('.jsonl','_'+randomUUID()+'.jsonl'));
  assert.equal(h.pendingQuestion(),null);
  await branch.close();
  await h.close();
});

test('a newly entered /goal releases an old veto but never chooses a document',async()=>{
  for(const mode of ['new','replayed','continuation','clear','paused','other-thread','other-turn','no-context',
                    'mixed','untrusted','wrong-objective','aborted','after-call','rolled-back','truncated']){
    const sample=fixture('files'), {thread}=sample;
    const {turn,rows}=fixture('weather',thread);
    const {h,choices:[choice]}=await mount([sample]);
    await h.resume(choice.path);
    const file=h.device.open(choice.path,{write:true,append:true});
    const context=kind=>({timestamp,type:'response_item',payload:{type:'message',role:'user',id:randomUUID(),
      content:[{type:'input_text',text:'A synthetic context'}],internal_chat_message_metadata_passthrough:{
        turn_id:turn,content_item_kinds:[kind],content_item_metadata:[{provenance:{type:'harness'}}]}}});
    const instruction=context('user.goal'), active=rows[1], start=rows[2], objective=rows[3];
    objective.payload.id=randomUUID();
    const last=context('goal.internal_context'), prior={id:objective.payload.id,output:objective.payload.output};
    const fresh=[event('thread_settings_applied'),instruction,active,start,
      {timestamp,type:'turn_context',payload:{turn_id:turn}},objective,
      {timestamp,type:'world_state',payload:{}},last,rows[4],
      {timestamp,type:'token_usage_record',payload:{turn_id:turn}}];
    if(mode==='continuation')fresh.splice(1,1);
    if(mode==='clear')fresh.splice(2);
    if(mode==='paused')active.payload.goal.status='paused';
    if(mode==='other-thread')active.payload.threadId=randomUUID();
    if(mode==='other-turn')start.payload.turn_id=randomUUID();
    if(mode==='no-context')fresh.splice(4,1);
    if(mode==='mixed')fresh.splice(6,0,context('user.text'));
    if(mode==='untrusted')instruction.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type='model';
    if(mode==='wrong-objective')objective.payload.output='Changed';
    if(mode==='aborted')fresh.splice(8,0,event('turn_aborted'));
    if(mode==='after-call')fresh.push(event('turn_aborted'));
    if(mode==='rolled-back')fresh.push(event('thread_rolled_back'));
    const bytes=encode(fresh);
    if(mode==='replayed')await file.write(0,bytes);
    const read=h.submittedInput(), consume=h.submittedInput();
    if(mode!=='replayed')await file.write(0,mode==='truncated'?bytes.subarray(0,-2):bytes);
    assert.equal(read.intent(thread,turn,'A synthetic context',last.payload.id,prior),mode==='new'?'goal':false,mode);
    assert.equal(read.intent(thread,turn,'A synthetic context',last.payload.id,prior),false);
    assert.equal(consume(thread,turn,'/workspace/Documents/A.docx','id'),false);
    if(mode==='truncated')await file.write(bytes.length-2,bytes.subarray(-2));
    await file.close();
    await h.flush();
    await h.close();
  }
});

test('WordCraft waits use the same inert location hint with exact server and tool pairing',async()=>{
  for(const mode of ['wait','other','swap','save','failed']){
    const sample=fixture('wordcraft');
    const call=sample.rows[4].payload, item=sample.rows[5].payload.item;
    if(mode==='other')call.namespace='mcp__files';
    if(mode==='swap')item.server='files';
    if(mode==='save')call.name=item.tool='save_document';
    if(mode==='failed')item.result.isError=true;
    const {h,choices:[choice]}=await mount([sample]);
    await h.resume(choice.path);
    assert.deepEqual(h.pendingQuestion(),mode==='wait'?{kind:'document-location-v1'}:null,mode);
    await h.close();
  }
});

for(const [app,open,create] of [
  ['gridcraft','open_workbook','new_workbook'],
  ['deckcraft','open_presentation','new_presentation'],
  ['pdfcraft','doc_open','doc_save_copy'],
  ['solidcraft','open','new_design']
])test('only the matching '+app+' opener can restore a location question',async()=>{
  for(const mode of ['wait','wrong-tool','files','new','failed','mismatch']){
    const sample=fixture(app);
    const call=sample.rows[4].payload, item=sample.rows[5].payload.item;
    if(mode!=='wrong-tool')call.name=item.tool=open;
    if(mode==='files')call.namespace='mcp__files';
    if(mode==='new')call.name=item.tool=create;
    if(mode==='failed')item.result.isError=true;
    if(mode==='mismatch')item.id=randomUUID();
    const {h,choices:[choice]}=await mount([sample]);
    await h.resume(choice.path);
    assert.deepEqual(h.pendingQuestion(),mode==='wait'?{kind:'document-location-v1'}:null,mode);
    await h.close();
  }
});
