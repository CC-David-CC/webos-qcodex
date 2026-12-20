import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopShell,returnShell} from '../desktop.mjs';
import {createHistory,savedChoice} from '../history.mjs';
import {resumeCommand,resumeDirectory,resumeInput} from '../resume.mjs';
import {fixture,path,id,rollout,utf8} from './history-fixture.mjs';

const mount=api=>createHistory({...api,valid:()=>true,run:'new-terminal'});
const reads=api=>api.calls.filter(c=>c.op==='history-read').map(c=>c.path);
async function invoke(command,args){
  let data='';
  const stdout=new WritableStream({write(bytes){data+=utf8(bytes);}});
  const result=await command({args,stdout,signal:new AbortController().signal});
  if(result){assert.equal(data,'');return null;}
  return JSON.parse(data);
}

test('direct launch binds a frozen revision and passes only a validated thread argument',async()=>{
  const api=fixture();await api.seed(1);
  const row={...api.records.get(path(1)).entry};
  const choice=savedChoice(row);
  assert.ok(Object.isFrozen(choice));
  row.path=path(2);row.nameVersion=id(99);
  assert.equal(choice.path,path(1));
  assert.notEqual(choice.nameVersion,row.nameVersion);
  const command=desktopShell(id(5),'qwen4-r730-gpu',choice.id);
  assert.equal(command.at(-1),id(1));
  assert.match(command[3],/command qcodex resume "\$2"/);
  assert.ok(!command[3].includes(id(1)));
  assert.ok(!command[3].includes('exec /bin/bash'));
  assert.deepEqual(returnShell(),['--noprofile','--rcfile','/opt/webos-qcodex-home/editor.bashrc','-i']);
  assert.ok(!command.some(arg=>arg.includes(path(1))||arg.includes(row.title)));
  for(const invalid of [null,1,[],id(1)+' extra',id(1)+'\n','invocation',path(1)])
    assert.throws(()=>desktopShell(id(5),'qwen4-r730-gpu',invalid),/Invalid saved chat/);
  for(const change of [{path:'/tmp/notes'}, {path:row.path.replace('/12/','/13/')}, {bytes:0},
    {bytes:65*1024*1024},{nameVersion:'unknown'},{sha256:'bad'}])
    assert.throws(()=>savedChoice({...row,...change}));
});

test('the exact clicked rollout wins even with a newer duplicate ID, then ordinary resume works',async()=>{
  const api=fixture();await api.seed(3);
  const alias=path(1).replace('.jsonl','_'+id(17)+'.jsonl');
  await api.put(alias,rollout(1,'Same thread, different rollout'),'Latest');
  api.records.get(alias).entry.updated='2026-12-18T12:00:00Z';
  const choice=savedChoice(api.records.get(path(1)).entry);
  const history=mount(api);
  await history.prepare(choice,()=>true);
  assert.deepEqual(reads(api),[path(1)]);
  assert.deepEqual(history.device.readdir('/'),[]);
  const cmd=resumeCommand({history,initial:choice,valid:()=>true});
  const rows=await invoke(cmd,['list']);
  assert.deepEqual(rows.map(row=>row.id),[id(1)]);
  assert.equal(rows[0].title,'Grove 1');
  assert.equal(await invoke(cmd,['select',id(2)]),null);
  assert.equal(await invoke(cmd,['name',id(1)]),null);
  assert.deepEqual(await invoke(cmd,['select',id(1)]),{selected:id(1),name:null});
  assert.deepEqual(reads(api),[path(1)]);
  assert.equal((await invoke(cmd,['list']))[0].title,'Latest');
  assert.deepEqual(await invoke(cmd,['select',id(3)]),{selected:id(3),name:null});
  assert.deepEqual(reads(api),[path(1),path(3)]);
  await history.close();
});

test('renamed, replaced, removed or cancelled rows cannot start a new terminal',async()=>{
  for(const edit of ['name','body','removed','cancelled','title','updated']){
    const api=fixture();await api.seed(2);
    const row=api.records.get(path(1)).entry;
    const choice=savedChoice(row);
    if(edit==='name')row.nameVersion=id(91);
    if(edit==='title')row.title='Changed title';
    if(edit==='updated')row.updated='2026-12-20T11:00:00Z';
    if(edit==='body')await api.put(path(1),rollout(1,'Different body'));
    if(edit==='removed')api.records.delete(path(1));
    const history=mount(api);
    await assert.rejects(history.prepare(choice,()=>edit!=='cancelled'),{code:'ESTALE'});
    assert.deepEqual(reads(api),[]);
    await history.close();
  }
});

test('a conflict during the actual read or an inconsistent thread body fails closed',async()=>{
  for(const edit of ['after-list','wrong-thread']){
    const api=fixture();await api.seed(2);
    if(edit==='wrong-thread')await api.put(path(1),rollout(2));
    const row=api.records.get(path(1)).entry;
    const choice=savedChoice(row);
    const history=mount(api);
    await history.ready;
    if(edit==='after-list')row.nameVersion=id(91);
    await assert.rejects(history.prepare(choice,()=>true),{code:edit==='after-list'?'ESTALE':'EINVAL'});
    assert.deepEqual(history.device.readdir('/'),[]);
    assert.deepEqual(reads(api),[path(1)]);
    await history.close();
  }
});

test('restored chats cannot send model traffic before the focused user submits',()=>{
  for(const action of ['keyboard','phone']){
    const doc={},listeners={};
    const textarea={ownerDocument:doc,readOnly:false,addEventListener(name,fn){listeners[name]=fn;}};
    const enabled=resumeInput(textarea,new AbortController().signal);
    const enter={type:'keydown',key:'Enter',isTrusted:true};
    listeners.keydown(enter);
    assert.equal(enabled(),false);
    doc.activeElement=textarea;
    for(const change of [{isTrusted:false},{isComposing:true},{repeat:true},{key:'Escape'},{key:'q'}])
      listeners.keydown({...enter,...change});
    listeners.beforeinput({type:'beforeinput',isTrusted:true,inputType:'insertFromPaste'});
    textarea.readOnly=true;
    listeners.keydown(enter);
    assert.equal(enabled(),false);
    textarea.readOnly=false;
    if(action==='keyboard')listeners.keydown(enter);
    else listeners.beforeinput({type:'beforeinput',isTrusted:true,inputType:'insertLineBreak'});
    assert.equal(enabled(),true);
  }
});

test('the displayed directory must also match the authenticated rollout',async()=>{
  const api=fixture();await api.seed(1);
  const row=api.records.get(path(1)).entry;
  row.cwd='/workspace/Other';
  const history=mount(api);
  await assert.rejects(history.prepare(savedChoice(row),()=>true),{code:'ESTALE'});
  assert.deepEqual(history.device.readdir('/'),[]);
  await history.close();
});

test('only existing workspace directories become structured guest working directories',async()=>{
  const probes=[];
  const device={getattr:async path=>{probes.push(path);return {type:'dir'};}};
  const cwd="/workspace/Documents/Éva's $Budget (2026)";
  assert.equal(await resumeDirectory({cwd},device),cwd);
  for(const path of ['/workspace','/tmp','/workspace//Documents','/workspace/../tmp','/workspace/.env','/workspace/a/'])
    assert.equal(await resumeDirectory({cwd:path},device),'/workspace');
  assert.deepEqual(probes,["/Documents/Éva's $Budget (2026)"]);
  assert.equal(await resumeDirectory({cwd},{getattr:async()=>{throw Error('missing');}}),'/workspace');
  assert.equal(await resumeDirectory({cwd},{getattr:async()=>({type:'file'})}),'/workspace');
});

test('the trusted terminal Enter button supports touch without enabling automatic traffic',()=>{
  let activate;
  const button={textContent:'Enter',disabled:true,addEventListener(type,fn){assert.equal(type,'click');activate=fn;}};
  const terminal={querySelectorAll:()=>[{textContent:'Paste'},button]};
  const input={readOnly:false,addEventListener(){}};
  const enabled=resumeInput(input,new AbortController().signal,terminal);
  activate({isTrusted:true});
  button.disabled=false;
  activate({isTrusted:false});
  assert.equal(enabled(),false);
  activate({isTrusted:true});
  assert.equal(enabled(),true);
});

test('a deletion, replacement or rename during guest boot blocks native selection without another body read',async()=>{
  for(const kind of ['removed','replaced','renamed']){
    const api=fixture();await api.seed(2);
    const item=api.records.get(path(1)).entry;
    const choice=savedChoice(item);
    const history=mount(api);
    await history.prepare(choice,()=>true);
    assert.deepEqual(history.device.readdir('/'),[]);
    if(kind==='removed')api.records.delete(path(1));
    if(kind==='replaced')await api.put(path(1),rollout(1,'New content'));
    if(kind==='renamed')item.nameVersion=id(88);
    const cmd=resumeCommand({history,initial:choice,valid:()=>true});
    assert.equal(await invoke(cmd,['select',id(1)]),null);
    assert.deepEqual(history.device.readdir('/'),[]);
    assert.deepEqual(reads(api),[path(1)]);
    assert.equal(api.statuses.at(-1).state,'error');
    await history.close();
  }
});
