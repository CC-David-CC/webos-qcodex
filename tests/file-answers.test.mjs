import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileAnswers,filesMcp,replyTarget} from '../files-mcp.mjs';
import {createHistory} from '../history.mjs';

const offer={options:['One','Two'].map(folder=>({folder,path:'/workspace/'+folder+'/Report.docx'}))};
const exact=offer.options[1].path;
const user=text=>({id:'fixture',type:'message',role:'user',content:[{type:'input_text',text}]});
const start=turn_id=>['event_msg',{type:'task_started',turn_id,turn_attribution:{turn_id,turn_trigger:'user'}}];
const context=turn_id=>['turn_context',{turn_id}];
const finish=()=>['event_msg',{type:'task_complete'}];
const message=(text,turn_id,origin='user')=>['response_item',{...user(text),internal_chat_message_metadata_passthrough:{
  turn_id,content_item_kinds:['user.text'],content_item_metadata:[{provenance:{type:origin}}]}}];
const complete=(text,turn_id,thread_id)=>['event_msg',{type:'item_completed',turn_id,thread_id,
  item:{type:'UserMessage',id:'event',content:[{type:'text',text}]}}];
const descriptor={id:'open_document',description:'Test',parameters:{type:'object',required:['file'],
  properties:{file:{type:'string',minLength:1,maxLength:2059}},additionalProperties:false}};

async function fixture(t,documents) {
  const thread=randomUUID(), turn=randomUUID(),life=new AbortController(),{signal}=life;
  const log=[];
  t.after(()=>life.abort());
  const history=createHistory({files:{request:async op=>{
    assert.equal(op,'history-list');
    return {entries:[]};
  }},run:randomUUID(),valid:()=>true,signal});
  await history.ready;
  for(const dir of ['/2026','/2026/12','/2026/12/20'])history.device.mkdir(dir);
  const file=history.device.create('/2026/12/20/rollout-2026-12-20T12-00-00-'+thread+'.jsonl');
  let size=0;
  async function append(...records) {
    const data=records.map(([type,payload])=>JSON.stringify({timestamp:'2026-12-20T12:00:00Z',type,payload})+'\n').join('');
    size+=await file.write(size,new TextEncoder().encode(data));
  }
  const prior=randomUUID();
  await append(['session_meta',{id:thread}],start(prior),context(prior),message(exact,prior),complete(exact,prior,thread),finish());
  const api={
    catalog:()=>[{id:'files'}],
    state:()=>({documents}),
    beginFileInput:()=>({offer:documents,verify(cancel,id,next){
      cancel.throwIfAborted();
      assert.equal(id,thread);
      assert.equal(next,turn);
    },async open(path,cancel,id,next,index){
      cancel.throwIfAborted();
      log.push({path,id,next,index});
      return {status:'Ready'};
    }}),
    async openDocument(){return {status:'Choose a document location',choices:offer.options};},
  };
  const answers=fileAnswers(api,history,signal);
  const [{server}]=filesMcp(api,descriptor,answers);
  const invoke=async(path=exact)=>(await server({method:'tools/call',params:{name:'open_document',arguments:{file:path}}},signal)).result;
  return {thread,turn,log,append,answers,invoke,history,life};
}

test('restored literal path requires a fresh human submit and current rollout, then works once',async t=>{
  const {thread,turn,log,append,answers,invoke}=await fixture(t);
  answers.submitted();
  await append(start(turn),message('Context about the environment'),context(turn));
  answers.begin(user(exact),thread,turn);
  await append(message(exact,turn),complete(exact,turn,thread));
  assert.equal(JSON.parse((await invoke()).content[0].text).status,'Ready');
  await invoke();
  assert.deepEqual(log,[{path:exact,id:thread,next:turn,index:undefined}]);
});
test('preserve the choices through a non-human turn, accept a fresh exact folder',async t=>{
  const {thread,turn,log,append,answers,invoke}=await fixture(t,offer);
  assert.equal(answers.begin(user(exact),thread,randomUUID()).waiting,offer);
  await invoke();
  assert.deepEqual(log,[]);
  answers.submitted();
  await append(start(turn),context(turn),message('Two',turn),complete('Two',turn,thread));
  assert.equal(answers.begin(user('Two'),thread,turn).waiting,offer);
  await invoke('Report.docx');
  assert.deepEqual(log,[{path:'Report.docx',id:thread,next:turn,index:1}]);
});

for(const reason of ['no submit','old tail','wrong thread','wrong task','wrong context','no context','wrong path',
  'multiple messages','multiple tasks','no task','interrupted','completed','aborted','superseded','assistant',
  'ambiguous input','first call differs','automatic continuation','reset','different turn','null turn','newline',
  'goal','no completion','twice completed','completed elsewhere','completed other turn','different completion',
  'forged ID','harness provenance','foreign provenance turn','nested turn','missing event ID','duplicate event ID']){
  test('never choose a duplicate from '+reason,async t=>{
    const {thread,turn,log,append,answers,invoke}=await fixture(t);
    const other=randomUUID();
    if(reason!=='no submit')answers.submitted();
    if(reason!=='old tail'){
      const task=start(reason==='wrong task'?other:turn);
      if(reason==='nested turn')task[1].turn_attribution.turn_id=other;
      if(reason==='goal')task[1].turn_attribution.turn_trigger='goal';
      if(reason!=='no task')await append(task);
      if(reason!=='no context')await append(context(reason==='wrong context'?other:turn));
      await append(message(reason==='wrong path'?offer.options[0].path:exact,
        reason==='foreign provenance turn'?other:turn,reason==='harness provenance'?'harness':'user'));
      const event=complete(reason==='different completion'?'Different':exact,
        reason==='completed other turn'?other:turn,reason==='completed elsewhere'?other:thread);
      if(reason==='missing event ID')delete event[1].item.id;
      if(reason==='duplicate event ID')event[1].item.id='fixture';
      if(reason!=='no completion')await append(event);
      if(reason==='twice completed')await append(complete(exact,turn,thread));
    }
    if(reason==='multiple messages')await append(message(exact));
    if(reason==='multiple tasks')await append(start(other));
    if(reason==='interrupted')await append(['event_msg',{type:'turn_aborted'}]);
    if(reason==='completed')await append(finish());
    const last=user(reason==='newline'?exact+'\n':exact);
    if(reason==='forged ID')last.id=other;
    if(reason==='assistant')last.role='assistant';
    if(reason==='ambiguous input')last.content.push({...last.content[0]});
    answers.begin(last,reason==='wrong thread'?other:thread,reason==='different turn'?other:reason==='null turn'?null:turn);
    if(reason==='aborted')await assert.rejects(async()=>answers.take(exact,AbortSignal.abort()),{name:'AbortError'});
    if(reason==='superseded')answers.submitted();
    if(reason==='first call differs')await invoke(offer.options[0].path);
    if(reason==='automatic continuation')answers.begin(last,thread,other);
    if(reason==='reset')answers.reset();
    await invoke();
    assert.deepEqual(log,[]);
  });
}

test('a standalone path cannot silently open a different unique file',async t=>{
  const {thread,turn,log,append,answers,invoke}=await fixture(t);
  answers.submitted();
  await append(start(turn),context(turn),message(exact,turn),complete(exact,turn,thread));
  const choice=answers.begin(user(exact),thread,turn);
  const reply=await invoke('/workspace/One/Other.docx');
  assert.equal(reply.isError,true);
  assert.match(reply.content[0].text,/selection/);
  assert.equal(choice.selectionOnly,true);
  assert.deepEqual(log,[]);
});

test('a stale rollout cannot fall through to ordinary open',async t=>{
  const {thread,turn,log,answers,invoke}=await fixture(t);
  answers.submitted();
  answers.begin(user(exact),thread,turn);
  assert.equal((await invoke()).isError,true);
  assert.deepEqual(log,[]);
});

test('a stale or dismissed choice can only narrow an open, never authorize another file',async t=>{
  const {thread,turn,log,answers,invoke}=await fixture(t,offer);
  assert.equal(answers.begin(user(exact),thread,turn).selectionOnly,true);
  await invoke();
  assert.deepEqual(log,[]);
  const life=new AbortController();
  t.after(()=>life.abort());
  let documents=offer;
  const control=fileAnswers({
    beginFileInput:()=>({offer:documents}),
    state:()=>({documents}),
  },{submittedInput:()=>()=>assert.fail('stale ticket used')},life.signal);
  control.submitted();
  documents=undefined;
  assert.equal(control.begin(user('Two'),thread,turn).selectionOnly,true);
  assert.equal(control.take('Other.docx',life.signal),undefined);
});

test('direct target comparisons retain the entire place, filename and directory',()=>{
  assert.equal(replyTarget('Portland, OR').place,'portland, or');
  assert.equal(replyTarget('South Portland, Maine').place,'south portland, maine');
  assert.equal(replyTarget('Will it rain in Portland tomorrow?').place,'portland');
  assert.equal(replyTarget('Weather in München today?').place,'münchen');
  assert.equal(replyTarget('Weather in Portland, Maine in window 27').window,'27');
  assert.equal(replyTarget('Forecast for "London" please.').place,'london');
  assert.equal(replyTarget('South Office').folder,'South Office');
  assert.deepEqual(replyTarget('Open "Field Brief.docx" from Documents'),{name:'Field Brief.docx',directory:'Documents'});
  assert.deepEqual(replyTarget('Show me Field Brief.docx in WordCraft.'),{name:'Field Brief.docx'});
  for(const input of ['Portland, Maine or Oregon?','Forecast for Paris or Rome','Do not show weather in Berlin.',
    'Open Memo.docx or Brief.docx', 'Open Memo.docx instead of Brief.docx']){
    assert.deepEqual(replyTarget(input),{});
  }
});

test('an expired reply, a different app or a retry cannot reuse a fresh literal', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController(),calls=[];
  t.after(()=>controller.abort());
  const desktop={
    state:()=>({documents:offer}),
    beginFileInput:()=>({offer,verify:()=>calls.push('verify'),open:()=>calls.push('open')})
  };
  const history={restored:()=>true,submittedInput:()=>{
    const witness=()=>true;
    witness.intent=()=>{calls.push('read');return 'text';};
    return witness;
  }};
  const answers=fileAnswers(desktop,history,controller.signal);
  answers.submitted();
  t.mock.timers.tick(120001);
  assert.deepEqual(answers.begin(user('Two'),'chat','turn').limit,{});
  assert.equal(answers.take(exact,controller.signal),undefined);
  answers.submitted();
  const first=answers.begin(user('Portland'),'chat','turn1');
  t.mock.timers.tick(120001);
  assert.deepEqual(first.limit,{});
  answers.submitted();
  const path=answers.begin(user(exact),'chat','turn2');
  assert.equal(path.limit.check(controller.signal).listOnly,exact);
  assert.equal(answers.take(exact,controller.signal),undefined);
  assert.deepEqual(calls,['verify']);
});

test('a PPTX request keeps the complete name, separates locations and refuses alternatives',()=>{
  assert.deepEqual(replyTarget('Show me Friday shipping.PPTX in DeckCraft.'),{name:'Friday shipping.PPTX'});
  assert.deepEqual(replyTarget('Open "Friday shipping.pptx" from Documents'),
    {name:'Friday shipping.pptx',directory:'Documents'});
  for(const text of ['Open Friday.pptx or Monday.pptx', 'Open Friday.pptx and Monday.xlsx',
    'Do not open Monday.pptx', 'Open Friday.docx instead of Monday.pptx'])
    assert.deepEqual(replyTarget(text),{});
});

test('part names preserve spaces and reject multiple targets',()=>{
  assert.deepEqual(replyTarget('Open "First plate.SC" in SolidCraft.'),{name:'First plate.SC'});
  assert.deepEqual(replyTarget('Show me "First plate.sc" from Production'),
    {name:'First plate.sc',directory:'Production'});
  assert.deepEqual(replyTarget('Open First.sc and Second.sc'),{});
  assert.deepEqual(replyTarget('Open First.sc instead of First.pdf'),{});
});

test('a conversion reply keeps the identical source and copy even in a question or long instruction',()=>{
  const audio={file:'/workspace/Audio/Clip.wav',output:'Clip.flac'};
  for(const text of [
    'Convert /workspace/Audio/Clip.wav to Clip.flac',
    'Could you convert /workspace/Audio/Clip.wav to Clip.flac?',
    'Can you please convert /workspace/Audio/Clip.wav to Clip.flac?',
    'Convert the recording /workspace/Audio/Clip.wav and save it as Clip.flac.',
    'Please convert /workspace/Audio/Clip.wav and save as Clip.flac',
    'Can /workspace/Audio/Clip.wav be converted to Clip.flac?',
    'Please convert the original recording /workspace/Audio/Clip.wav to Clip.flac and save as a new file without changing the original. Report the duration in seconds.',
    'Convert /workspace/Audio/Clip.wav to Clip.flac but do not overwrite the original.',
    'Please convert "/workspace/Audio/Clip.wav" into "Clip.flac".',
    'Convert /workspace/Audio/Clip.wav to Clip.flac. Keep the original and tell me how long my recording is after you finish the conversion.'
  ])assert.deepEqual(replyTarget(text),{audio});
  assert.deepEqual(replyTarget('Convert "/workspace/My Audio/Back to work.flac" to "Back to work.wav"'),
    {audio:{file:'/workspace/My Audio/Back to work.flac',output:'Back to work.wav'}});
  for(const text of [
    'Convert Clip.wav to Clip.flac',
    'Convert /workspace/Audio/Clip.wav to Clip.wav',
    'Convert /workspace/Audio/Clip.wav to ../Clip.flac',
    'Convert /workspace/Audio/Clip.wav to Clip.flac or Other.flac',
    'Convert /workspace/A.wav and /workspace/B.wav to Clip.flac',
    'Convert /workspace/A.wav to Clip.flac.exe'
  ])assert.deepEqual(replyTarget(text),{});
});

for(const restored of [false,true])for(const witnessed of [true,false]){
  test('conversion matches the submitted pair on '+(restored?'resume':'a new chat')+
       (witnessed?' with a fresh user turn':' and rejects a missing completion'),async t=>{
    const {thread,turn,append,history,life}=await fixture(t);
    const checks=[];
    const api={state:()=>({}),beginFileInput:()=>({verify:(cancel,id,next)=>{
      cancel.throwIfAborted();
      checks.push([id,next]);
    }})};
    const answers=fileAnswers(api,{restored:()=>restored,submittedInput:()=>history.submittedInput()},life.signal);
    const text='Could you convert /workspace/Audio/Clip.wav to Clip.flac?';
    answers.submitted();
    await append(start(turn),context(turn),message(text,turn));
    if(witnessed)await append(complete(text,turn,thread));
    const pick=answers.begin(user(text),thread,turn);
    assert.deepEqual(pick.recording,{file:'/workspace/Audio/Clip.wav',output:'Clip.flac'});
    assert.deepEqual(pick.limit.check(life.signal),witnessed?{audio:pick.recording}:undefined);
    assert.deepEqual(checks,[[thread,turn]]);
  });
}

for(const [ext,kind] of [['svg','vector'],['png','photo']]){
  for(const mode of ['typed','goal','changed goal']){
    test(kind+' copy binds the two literal paths to a fresh '+mode+' after an ordinary reply',async t=>{
      const {thread,turn,append,answers,life}=await fixture(t);
      const file='/workspace/Pictures/Flag.'+ext,output='Copy.'+ext;
      const text='Flip '+file+' horizontally and save as '+output+'.';
      answers.submitted();
      let last=user(text),objective;
      if(mode==='typed'){
        await append(start(turn),context(turn),message(text,turn),complete(text,turn,thread));
      }else{
        const harness=(kind,content,turn_id)=>({...user(content),id:randomUUID(),
          internal_chat_message_metadata_passthrough:{turn_id,content_item_kinds:[kind],
            content_item_metadata:[{provenance:{type:'harness'}}]}});
        const root={turn_id:turn,root_turn_id:turn};
        const meta={internal_chat_message_metadata_passthrough:{turn_id:turn}};
        last=harness('goal.internal_context','Current goal',turn);
        objective={id:randomUUID(),output:text};
        await append(['response_item',harness('user.goal',text,randomUUID())],
          ['event_msg',{type:'thread_goal_updated',threadId:thread,goal:{threadId:thread,status:'active',objective:text}}],
          ['event_msg',{type:'task_started',...root,turn_attribution:{...root,turn_trigger:'goal'}}],
          context(turn),['response_item',{type:'function_call_output',namespace:'agent',name:'goal_objective',...objective,...meta}],
          ['world_state',{}],['response_item',last],
          ['response_item',{type:'function_call',namespace:'mcp__'+kind+'craft',name:'flip_copy',call_id:randomUUID(),...meta}],
          ['token_usage_record',{turn_id:turn}]);
        if(mode==='changed goal')objective.output=text.replace('Copy.','Other.');
      }
      const pick=answers.begin(last,thread,turn,objective);
      if(mode!=='changed goal')assert.deepEqual(pick[kind],{file,output});
      const expected=mode==='typed'?{[kind]:{file,output}}:mode==='goal'?{ordinary:true}:undefined;
      assert.deepEqual(pick.limit.check(life.signal),expected);
      assert.equal(pick.limit.check(life.signal),undefined);
    });
  }
}
