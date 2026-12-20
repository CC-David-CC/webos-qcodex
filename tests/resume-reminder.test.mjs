import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {resumeCommand,resumeReminder} from '../resume.mjs';

const id=randomUUID();
const item={path:'/2026/12/20/rollout-2026-12-20T01-01-01-'+id+'.jsonl',cwd:'/workspace',
  title:'Example',updated:'2026-12-20T08:01:01Z',name:'Example'};
function fixture(kind){
  const messages=[];
  let question=kind?Object.freeze({kind}):null;
  const history={
    list:()=>[item],flush:async()=>{},resume:async()=>item,
    pendingQuestion:()=>question,
  };
  const picker=resumeCommand({history,valid:()=>true});
  const life=new AbortController();
  const reminder=resumeReminder(history,life.signal,()=>messages.push(reminder.text()));
  const control=new AbortController();
  let wire='';
  const request={args:['select',id],signal:control.signal,stdout:new WritableStream({
    write(bytes){wire+=new TextDecoder().decode(bytes);}
  })};
  return {life,control,history,picker,reminder,request,messages,wire:()=>wire,change:value=>{question=value;}};
}

for(const [kind,part] of [['weather-place-v1','city and region'],['document-location-v1','/workspace/']]){
  test('only show '+kind+' after a successful host selection with unchanged native reply',async()=>{
    const f=fixture(kind);
    assert.equal(f.reminder.text(),'');
    assert.equal(await f.reminder.select(f.picker,f.request),0);
    assert.equal(f.wire(),JSON.stringify({selected:id,name:'Example'})+'\n');
    assert.ok(f.reminder.text().includes(part));
    assert.equal(f.messages.length,1);
    f.reminder.clear();
    assert.equal(f.reminder.text(),'');
    assert.equal(f.messages.length,2);
    f.reminder.clear();
    assert.equal(f.messages.length,2);
  });
}
test('ignore unrelated, malformed or unverified history without echoing content',async()=>{
  for(const q of [null,{kind:'other'},Object.freeze({kind:'weather-place-v1',path:'secret'}),
                    {kind:'document-location-v1'},Object.create({kind:'weather-place-v1'})]){
    const f=fixture();
    f.change(q);
    assert.equal(await f.reminder.select(f.picker,f.request),0);
    assert.equal(f.reminder.text(),'');
    assert.deepEqual(f.messages,[]);
  }
});
test('a prompt never changes a guest reply or reappears on late completion',async()=>{
  for(const action of ['fail','submit','close','abort','other','disconnected','no output']){
    const f=fixture('weather-place-v1');
    const request=f.request;
    let complete;
    const pending=f.reminder.select(()=>new Promise(resolve=>{complete=resolve;}),request);
    assert.equal(f.reminder.text(),'');
    if(action==='abort')f.control.abort();
    if(action==='close')f.life.abort();
    if(action==='submit')f.reminder.clear();
    if(action==='other')assert.equal(await f.reminder.select(async()=>1,request),1);
    if(action==='disconnected')f.history.pendingQuestion=()=>{throw Error('closed');};
    if(action==='no output')f.change(null);
    const expected=action==='fail'?1:0;
    complete(expected);
    assert.equal(await pending,expected);
    assert.equal(f.reminder.text(),'');
    assert.deepEqual(f.messages,[]);
  }
});
test('the selected hint cannot survive a different history entry, a write, or exit',async()=>{
  for(const event of ['close','replace','append','next']){
    const f=fixture('document-location-v1');
    await f.reminder.select(f.picker,f.request);
    assert.ok(f.reminder.text());
    if(event==='close')f.life.abort();
    if(event==='replace')f.change(Object.freeze({kind:'document-location-v1'}));
    if(event==='append')f.change(null);
    if(event==='next')await f.reminder.select(async()=>1,f.request);
    assert.equal(f.reminder.text(),'');
  }
});

test('declining to render never interrupts Linux, naming or history',async()=>{
  const f=fixture('weather-place-v1');
  const notice=resumeReminder(f.history,f.life.signal,()=>{throw Error('renderer detached');});
  assert.equal(await notice.select(f.picker,f.request),0);
  assert.equal(f.wire(),JSON.stringify({selected:id,name:'Example'})+'\n');
  assert.equal(notice.text(),'');
  for(const op of ['list','name']){
    const value={args:[op],signal:f.control.signal};
    assert.equal(await notice.select(async req=>{assert.equal(req,value);return 0;},value),0);
    assert.equal(notice.text(),'');
  }
});
