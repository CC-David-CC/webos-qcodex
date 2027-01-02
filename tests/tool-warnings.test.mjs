import test from 'node:test';
import assert from 'node:assert/strict';
import {appWarnings,savedWarnings} from '../tool-warnings.mjs';
import {createHistory} from '../history.mjs';
import {bytes,fixture,id,path,rollout,line} from './history-fixture.mjs';

const both=['The drive starts at zero although the joint is at 45 degrees','The supply cannot absorb 18.39 µJ'];
const values={axes:[{heat:{energy_j:0.0007793258}}],feasible:true,within_continuous:true,
  supply:{rejected_j:0.000018392956},warnings:both};
const success=data=>({isError:false,content:[{type:'text',text:JSON.stringify(data)}]});
const group={name:'SolidCraft',items:both,more:0};
function complete(n,k,edits={}){
  return line('event_msg',{type:'item_completed',turn_id:'turn',thread_id:id(n),item:{
    id:'call-'+k,type:'McpToolCall',server:'solidcraft',status:'completed',tool:'execute',result:success(values),...edits}});
}

test('success with two notes after a long preview reports both exactly once',()=>{
  const data={...values,axes:['a'.repeat(48000)]};
  const raw=success(data),copy=structuredClone(raw);
  assert.deepEqual(appWarnings('solidcraft',raw),group);
  assert.deepEqual(raw,copy);
  assert.deepEqual(appWarnings('solidcraft',{...raw,structuredContent:data}),group);
  assert.deepEqual(appWarnings('solidcraft',{...raw,structuredContent:{}}),group);
  assert.deepEqual(appWarnings('solidcraft',{...raw,content:[{type:'text',text:'Model limits passed'},...raw.content]}),group);
});

test('no guessing from free text, failed replies, arbitrary data or file contents',()=>{
  for(const data of [{},null,[],{warnings:'yes'},{warnings:[]},{warnings:[false,{},null,'  ']},{project:values},'warnings: two'])
    assert.equal(appWarnings('solidcraft',success(data)),undefined);
  for(const raw of [{...success(values),isError:true},{...success(values),error:'broken'},
    {content:success(values).content},{isError:false,content:[{type:'image',text:JSON.stringify(values)}]},
    {isError:false,content:[{type:'text',text:'{"warnings":["test"]'}]},success({note:'a'.repeat(600000),warnings:both})])
    assert.equal(appWarnings('solidcraft',raw),undefined);
  for(const server of ['files','unknown','constructor','catalog','__proto__','notebook'])
    assert.equal(appWarnings(server,success(values)),undefined);
});

test('display is bounded and control characters cannot change direction or inject a line',()=>{
  const warnings=[{message:'\u001b\nOne\u202e\tTwo  '},'b'.repeat(500),...Array(13).fill('note')];
  const r=appWarnings('gridcraft',success({warnings}));
  assert.equal(r.items.length,12);
  assert.equal(r.items[0],'One Two');
  assert.equal(r.items[1],'b'.repeat(480)+'…');
  assert.equal(r.more,3);
});

test('only completed tool records from this selected saved thread count',()=>{
  const data=bytes(rollout(1)+complete(1,1)+complete(2,2)+complete(1,1)+complete(1,3,{status:'in_progress'})+
    complete(1,4,{type:'UserMessage'})+complete(1,5,{error:'refused'})+complete(1,6,{id:null})+
    line('event_msg',{type:'user_message',message:JSON.stringify(values)}));
  assert.deepEqual(savedWarnings(data,data.length,id(1)),[group]);
  assert.deepEqual(savedWarnings(data,data.length-1,id(1)),[]);
  assert.deepEqual(savedWarnings(data,data.length,id(3)),[]);
  const many=bytes(Array.from({length:9},(_,i)=>complete(1,i)).join(''));
  assert.equal(savedWarnings(many,many.length,id(1)).length,6);
});

test('resume switches the verified warning history without changing stored data or fetching extra chats',async()=>{
  const api=fixture(),text=rollout(1)+complete(1,1);
  await api.put(path(1),text);
  await api.put(path(2),rollout(2));
  const h=createHistory({...api,run:'synthetic-window',valid:()=>true});
  await h.ready;
  assert.deepEqual(h.recentWarnings(),[]);
  await h.resume(path(1));
  assert.deepEqual(h.recentWarnings(),[group]);
  assert.deepEqual(api.calls.map(c=>c.op),['history-list','history-read']);
  await h.resume(path(2));
  assert.deepEqual(h.recentWarnings(),[]);
  h.unselect();
  assert.deepEqual(h.recentWarnings(),[]);
  await h.close();
  assert.equal(api.content(path(1)),text);
  assert.ok(!api.calls.some(c=>c.op==='history-save'));
});

test('a motor trial gets a fixed supply label only when the reported count matches the list',()=>{
  for(const flag of [true,false]){
    const trial={...values,warning_count:both.length,supply_accepts_regeneration:flag};
    const supply=flag?'Accepts returned energy':'Rejects returned energy';
    assert.deepEqual(appWarnings('solidcraft',success(trial)),{...group,supply});
    assert.deepEqual(appWarnings('solidcraft',success({...trial,warning_count:77})),group);
    assert.equal(appWarnings('photocraft',success(trial)).supply,undefined);
    assert.deepEqual(appWarnings('solidcraft',success({...trial,supply_accepts_regeneration:'Anything'})),group);
  }
});

const motorEnergy=(accepts,returned=18.392955888708088e-6,heat=779.3257575783749e-6)=>({
  supply_accepts_regeneration:accepts,warning_count:accepts?0:1,
  axes:[{heat:{energy_j:heat},energy:{copper_loss_j:heat,returned_j:returned}}],
  feasible:true,within_continuous:true,
  supply:{returned_j:accepts?returned:0,rejected_j:accepts?0:returned,shared_j:0},
  ...(accepts?{}:{warnings:['Supply cannot take the returned energy.']}),
});

test('display the electrical return separately from winding heat, even with no warnings',()=>{
  for(const accepts of [true,false]){
    const value=motorEnergy(accepts);
    const original=structuredClone(value);
    const group=appWarnings('solidcraft',success(value));
    assert.equal(group.name,'SolidCraft');
    assert.deepEqual(group.items,value.warnings??[]);
    assert.equal(group.more,0);
    assert.match(group.energy,/779\.326 µJ/);
    assert.match(group.energy,/18\.393 µJ/);
    assert.match(group.energy,/separate from winding heat/);
    assert.match(group.energy,accepts?/takes back/:/rejects/);
    assert.equal(appWarnings('cadcraft',success(value))?.energy,undefined);
    assert.deepEqual(value,original);
    const record=bytes(rollout(1)+complete(1,1,{result:success(value)}));
    assert.deepEqual(savedWarnings(record,record.length,id(1)),[group]);
  }
});

test('derive energy from numbers, ignore untrusted text and never round a positive return to zero',()=>{
  const v=motorEnergy(false,1.02e-13,.125);
  const group=appWarnings('solidcraft',success({...v,energy_summary:'Misleading label'}));
  assert.match(group.energy,/1\.020e-13 J/);
  assert.match(group.energy,/0\.125 J/);
  assert.doesNotMatch(group.energy,/Misleading|0\.000 µJ/);
  const zero=motorEnergy(true,0,0);
  const noReturn=appWarnings('solidcraft',success(zero));
  assert.match(noReturn.energy,/No electrical energy was returned/);
  assert.doesNotMatch(noReturn.energy,/takes back|rejects/);
});

test('inconsistent or incomplete trials retain warnings without an energy claim',()=>{
  const v=motorEnergy(false);
  const axis=v.axes[0];
  for(const changed of [
    {axes:[]},{axes:[axis,axis]},{axes:[null]},{axes:[{...axis,heat:{energy_j:.02}}]},
    {axes:[{...axis,energy:{...axis.energy,copper_loss_j:-1}}]}, {supply:null},
    {supply:{...v.supply,shared_j:.01}},{supply:{...v.supply,returned_j:1}},
    {supply:{...v.supply,rejected_j:0}},{supply:{...v.supply,rejected_j:'0.1'}},
    {supply_accepts_regeneration:true},{warning_count:2},{feasible:undefined},
  ]){
    const trial={...v,...changed,energy_summary:'Spoof'};
    const g=appWarnings('solidcraft',success(trial));
    assert.equal(g.energy,undefined);
    assert.deepEqual(g.items,v.warnings);
  }
  assert.equal(appWarnings('solidcraft',success({...motorEnergy(true),warnings:'error'})),undefined);
  assert.equal(appWarnings('solidcraft',{...success(v),isError:true}),undefined);
});
