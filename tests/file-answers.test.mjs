import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileAnswers,filesMcp,replyTarget} from '../files-mcp.mjs';
import {createHistory} from '../history.mjs';
import {appMcp} from '../app-mcp.mjs';
import {weatherMcp} from '../weather-mcp.mjs';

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

async function fixture(t,documents,newChat=false) {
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
  if(!newChat)await append(['session_meta',{id:thread}],start(prior),context(prior),message(exact,prior),complete(exact,prior,thread),finish());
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

test('PhotoCraft as editor does not replace an explicit project directory',()=>{
  const name='Lake.pcraft';
  assert.deepEqual(replyTarget('Open Lake.pcraft in PhotoCraft'),{name});
  assert.deepEqual(replyTarget('Show me "Morning Light.PCRAFT" in PhotoCraft.'),{name:'Morning Light.PCRAFT'});
  assert.deepEqual(replyTarget('Open Lake.pcraft from PhotoCraft'),{name,directory:'PhotoCraft'});
  assert.deepEqual(replyTarget('Open Lake.pcraft in "PhotoCraft"'),{name,directory:'PhotoCraft'});
  assert.deepEqual(replyTarget('Open Lake.pcraft in Pictures/PhotoCraft'),{name,directory:'Pictures/PhotoCraft'});
  assert.deepEqual(replyTarget('Open Lake.docx in PhotoCraft'),{name:'Lake.docx',directory:'PhotoCraft'});
  assert.deepEqual(replyTarget('Open Lake.pcraft or Copy.pcraft in PhotoCraft'),{});
});

test('a folder named PhotoCraft keeps its own one-use exact path among identical project names',async t=>{
  const documents={options:['Pictures','PhotoCraft'].map(folder=>({folder,path:'/workspace/'+folder+'/Lake.pcraft'}))};
  const {thread,turn,log,append,answers,invoke}=await fixture(t,documents);
  const path=documents.options[1].path;
  answers.submitted();
  await append(start(turn),context(turn),message(path,turn),complete(path,turn,thread));
  assert.equal(answers.begin(user(path),thread,turn).waiting,documents);
  await invoke(path);
  await invoke(path);
  assert.deepEqual(log,[{path,id:thread,next:turn,index:1}]);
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

// A number refers to the live host list only. Run through completed provider
// calls and the actual rollout device. The Desktop fixture records dispatch.
async function numberedReply(t,app,mode) {
  const {history,life,append,thread,turn}=await fixture(t);
  const {signal}=life, previous=randomUUID(), call=randomUUID();
  const labels=Object.freeze(['Portland, OR, US','Portland, ME, US']);
  const options=Object.freeze(offer.options.map(row=>Object.freeze({...row})));
  const weather=app==='weather', name=weather?'forecast':'open_document';
  const places={labels,dismiss(){}}, paths={options}, actions=[];
  const state={},verified=[];
  let control,active=true;
  const api={
    catalog:()=>[{id:app}],state:()=>state,
    directory:()=>[{window:'7',app:'weather',access:'forecast'}],
    beginFileInput:()=>active?{hasChoice:true,offer:state.documents,
      verify(cancel,id,next) {
        cancel.throwIfAborted();
        assert.equal(id,thread);assert.equal(next,turn);
        if(mode==='invalid ticket')throw Error('Selection changed');
        verified.push(next);
      },
      open(path,cancel,id,next,index) {
        this.verify(cancel,id,next);
        actions.push({path,index});
        return {status:'Ready'};
      }}:undefined,
    async weather(city,window,cancel){
      if(city==='Portland'){
        state.choices=places;
        return {app:'weather',window:'7',choices:labels};
      }
      const allowed=control?.limit?.check?.(cancel);
      if(allowed?.place!==city.toLowerCase()||allowed.window!==window)throw Error('No selection');
      actions.push(city);
      return {app:'weather',window:'7',place:city};
    },
    async openDocument(file) {
      if(file!=='Report.docx')throw Error('No selection');
      state.documents=paths;
      return {status:'Choose a document location',choices:options};
    },
  };
  const answers=fileAnswers(api,history,signal);
  const providers=weather?weatherMcp(api,{id:name,description:'Fixture',parameters:{
    type:'object',required:['city'],properties:{city:{type:'string'}}}}):filesMcp(api,descriptor,answers);
  const guest=appMcp(providers,()=>true,signal,answers);
  const command=guest.commands[app+'_mcp'];
  async function pipe(packet){
    const out=[];
    const code=await command({args:[],signal,stdin:new ReadableStream({start(c){
      c.enqueue(Buffer.from(JSON.stringify(packet)+'\n'));c.close();
    }}),stdout:new WritableStream({write(b){out.push(b);}})});
    assert.equal(code,0);
    return JSON.parse(Buffer.concat(out));
  }
  const {listing}=await pipe({method:'tools/list'});
  const namespace='mcp__'+app;
  const args=value=>weather?{city:value}:{file:value};
  async function invoke(input,id=randomUUID()){
    const item={type:'function_call',status:'completed',id:'fc_'+id,call_id:id,name,namespace,arguments:JSON.stringify(input)};
    const stream=guest.calls.start([{type:'namespace',name:namespace,tools:[{type:'function',name}]}]);
    for(const event of [{type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{status:'completed',output:[item]}}])
      stream.push(Buffer.from('data: '+JSON.stringify(event)+'\n\n'));
    const {result}=await pipe({method:'tools/call',listing,providerCall:id,params:{name,arguments:input},
      request:{operation:'op_'+randomUUID().replaceAll('-',''),tool:namespace+'__'+name}});
    return result;
  }
  answers.begin({},thread,previous);
  const initial=args(weather?'Portland':'Report.docx');
  const result=await invoke(initial,call);
  assert.equal(result._meta['ksu.codes/awaitUserInput'],weather?'weather-place-v1':'document-location-v1');
  const root={turn_id:previous,root_turn_id:previous};
  const event=(type,props)=>['event_msg',{type,...props}];
  const completed=item=>event('item_completed',{thread_id:thread,turn_id:previous,item});
  const response=(type,props)=>['response_item',{type,...props,internal_chat_message_metadata_passthrough:{turn_id:previous}}];
  const answer='Which one?', id=randomUUID(), order=mode==='other call'?randomUUID():call;
  if(mode==='different list'){
    const parsed=JSON.parse(result.content[0].text);
    parsed.choices.reverse();
    result.content[0].text=JSON.stringify(parsed);
  }
  if(mode==='unmarked')delete result._meta;
  const output={call_id:order,output:[{type:'input_text',text:result.content[0].text}]};
  const goal=mode!=='chat';
  await append(event('task_started',{...root,turn_attribution:{...root,turn_trigger:goal?'goal':'user'}}),context(previous),
    ...(goal?[response('function_call_output',{namespace:'agent',name:'goal_objective',output:'Find it'})]:
      [message('Find it',previous),complete('Find it',previous,thread)]),
    response('function_call',{namespace,name,call_id:order,status:'completed',arguments:JSON.stringify(initial)}),
    completed({type:'McpToolCall',id:order,server:app,tool:name,arguments:initial,status:'completed',result}),
    response('function_call_output',output),
    completed({type:'AgentMessage',id,content:[{type:'Text',text:answer}]}),
    response('message',{id,role:'assistant',status:'completed',content:[{type:'output_text',text:answer}]}));
  answers.begin({type:'function_call_output',...output},thread,previous);
  if(mode!=='incomplete')await append(event('task_complete',{...root,last_agent_message:answer}));
  if(mode==='later turn')await append(start(randomUUID()));
  if(mode==='cancelled')await append(event('turn_aborted',{...root}));
  if(mode==='mixed')Object.assign(state,{choices:places,documents:paths});
  if(mode==='dismissed')Object.assign(state,{choices:null,documents:undefined});
  if(mode!=='unwitnessed')answers.submitted();
  const text=({digit:'2','wrong digit':'2',oversize:'16',outside:'the third one',other:'Maybe tomorrow?',zero:'0',
    multiple:'the second one or the first',newline:'second\nfirst',replayed:'second'})[mode]??'the second one';
  await append(start(turn),context(turn),message(text,turn));
  if(mode!=='not completed')await append(complete(text,turn,thread));
  control=answers.begin(user(text),mode==='thread'||mode==='old thread'?randomUUID():thread,turn);
  if(mode==='blur')active=false;
  if(mode==='renewed'||mode==='stale offer'){
    if(weather)state.choices={...places};else state.documents={...paths};
  }
  if(mode==='aborted')await append(event('turn_aborted',{turn_id:turn}));
  if(mode==='expired')t.mock.timers.tick(120001);
  const value=weather?labels[1]:exact;
  const mismatch=mode==='wrong'||mode==='wrong digit';
  const other=mismatch||['stale offer','bad window','bad schema','old thread','extra message','invalid ticket'].includes(mode);
  const request=args(mode==='bad option'?'Not offered':other?(weather?labels[0]:options[0].path):value);
  if(mode==='other window'||mode==='bad window')request.window=8;
  if(mode==='bad schema')request.other='unexpected';
  if(mode==='extra message')await append(message('A different reply',turn));
  const refusal=await invoke(request);
  if(mismatch&&weather) {
    assert.equal(refusal.isError,false);
    assert.deepEqual(refusal._meta,{'ksu.codes/awaitUserInput':'weather-place-v1'});
    const pending=JSON.parse(refusal.content[0].text);
    assert.equal(pending.app,'weather');
    assert.equal(pending.window,'7');
    assert.deepEqual(pending.choices,labels);
    assert.equal(pending.current,undefined);
    assert.match(pending.next,/No selection/);
  }else if(mismatch){
    assert.equal(refusal.isError,false);
    assert.deepEqual(verified,[turn]);
    assert.deepEqual(refusal._meta,{'ksu.codes/awaitUserInput':'document-location-v1'});
    assert.deepEqual(JSON.parse(refusal.content[0].text),{
      status:'No document opened',next:'Ask for the full document path and stop.'
    });
    assert.equal(state.documents,paths);
  }else assert.equal(refusal._meta,undefined,mode);
  if(mode==='replayed'||mismatch){
    const retry=await invoke(args(value));
    assert.equal(retry._meta,undefined);
    assert.equal(retry.isError,true);
  }
  const expected=['chat','goal','digit','replayed'].includes(mode);
  assert.deepEqual(actions,expected?[weather?value:{path:value,index:1}]:[],mode);
}

for(const app of ['weather','files']){
  test(app+' binds a single fresh number to one completed question and one matching command',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    for(const mode of ['chat','goal','digit','replayed','wrong','outside','oversize','other','zero','multiple','newline',
        'unmarked','different list','incomplete','other call','later turn','cancelled','mixed','dismissed','unwitnessed',
        'not completed','thread','blur','renewed','aborted','expired','stale offer','bad option','bad schema',
        'old thread','extra message','invalid ticket',...(app==='weather'?['other window','bad window']:['wrong digit'])])
      await numberedReply(t,app,mode);
  });
}

// The first /goal in a new native client carries one more developer item
// than a goal in an existing thread. A model can also emit a reasoning pair.
for (const mode of ['first goal','no reasoning','wrong scope','wrong turn','wrong provenance',
  'missing pair','wrong pair','late call','changed objective','ordinary text','retained turn','repeated pair']) {
  test('first artwork request with native startup records, '+mode,async t=>{
    const {thread,turn,append,history,life}=await fixture(t,undefined,true);
    const file='/workspace/Documents/Flag.svg', output='FlagCopy.svg';
    const text='In VectorCraft mirror '+file+' horizontally into a new copy named '+output+' in the same folder. Keep the source unchanged.';
    const a=fileAnswers({beginFileInput:()=>({verify(cancel,id,next){
      cancel.throwIfAborted();
      assert.deepEqual([id,next],[thread,turn]);
    }})},history,life.signal);
    a.submitted();
    const root={turn_id:turn,root_turn_id:turn};
    const meta={internal_chat_message_metadata_passthrough:{turn_id:turn}};
    const harness=(kind,value)=>({...user(value),id:randomUUID(),internal_chat_message_metadata_passthrough:{
      turn_id:turn,content_item_kinds:[kind],content_item_metadata:[{provenance:{type:'harness'}}]}});
    const last=harness('goal.internal_context','Current goal');
    const objective={id:randomUUID(),output:text};
    const dev=['response_item',{type:'message',role:'developer',id:randomUUID(),
      content:['Client','Skills','Profile'].map(text=>({type:'input_text',text})),
      internal_chat_message_metadata_passthrough:{turn_id:turn,
        content_item_kinds:['generic.developer_instructions','host_skills.instructions','permissions.instructions'],
        content_item_metadata:[mode==='wrong provenance'?'user':'developer_instructions','skills','harness'].map(type=>({provenance:{type}}))}}];
    const id=randomUUID();
    const reasoning=[
      ['event_msg',{type:'item_completed',thread_id:mode==='wrong scope'?randomUUID():thread,
        turn_id:turn,item:{type:'Reasoning',id,raw_content:[],summary_text:[]}}],
      ['response_item',{type:'reasoning',id:mode==='wrong pair'?randomUUID():id,summary:[],
        internal_chat_message_metadata_passthrough:{turn_id:mode==='wrong turn'?randomUUID():turn}}]
    ];
    const call=['response_item',{type:'function_call',namespace:'mcp__vectorcraft',name:'flip_copy',call_id:randomUUID(),...meta}];
    const rows=[
      ['session_meta',{id:thread}],['event_msg',{type:'thread_settings_applied'}],
      ['response_item',harness('user.goal',text)],
      ['event_msg',{type:'thread_goal_updated',threadId:thread,goal:{threadId:thread,status:'active',objective:text}}],
      ['event_msg',{type:'task_started',...root,turn_attribution:{...root,turn_trigger:'goal'}}],
      dev,['response_item',harness('environments.environment_context','Workspace')],['world_state',{}],
      context(turn),['event_msg',{type:'thread_settings_applied'}],
      ['response_item',{type:'function_call_output',namespace:'agent',name:'goal_objective',...objective,...meta}],
      ['world_state',{}],['response_item',last],
      ...(mode==='no reasoning'?[]:mode==='missing pair'?[reasoning[0]]:reasoning),
      ...(mode==='repeated pair'?reasoning:[]),
      ...(mode==='ordinary text'?[message(text,turn)]:[]),
      call,['token_usage_record',{turn_id:turn}]
    ];
    if(mode==='late call')rows.push(call);
    await append(...rows);
    if(mode==='changed objective')objective.output=text.replace('FlagCopy','OtherCopy');
    if(mode==='retained turn')a.submitted();
    const pick=a.begin(last,thread,turn,objective);
    const valid=mode==='first goal'||mode==='no reasoning';
    if(valid)assert.deepEqual(pick.vector,{file,output});
    assert.deepEqual(pick.limit.check(life.signal),valid?{ordinary:true}:undefined);
    assert.equal(pick.limit.check(life.signal),undefined);
  });
}
