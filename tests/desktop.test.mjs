import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopShell,desktopRequest,desktopCommand} from '../desktop.mjs';

function fixture(app='wordcraft') {
  const calls=[],ctl=new AbortController();
  let linked=null;
  const api={
    catalog:()=>[{id:'wordcraft',name:'WordCraft',editor:true},{id:'weather',name:'Weather',editor:false}],
    choices:()=>[{window:'2',app,path:'Private article.docx',busy:false,linked:!!linked}],
    state:()=>({linked,paused:false}),
    open:(query,signal)=>calls.push(['open',query,signal]),
    share:(window,signal)=>{
      calls.push(['share',window,signal]);
      return linked={link:'2-ad74bd89',app};
    },
    tools:()=>['read-document'],
    run:(link,id,args,signal)=>{calls.push([link,id,args,signal]);return {status:'done'};},
    stop:()=>{linked=null;},
  };
  return {api,calls,ctl,req:(...args)=>desktopRequest(api,args,ctl.signal)};
}

test('guide belongs to the disposable guest, including for chats launched below /workspace',()=>{
  const args=desktopShell();
  assert.match(args[3],/\/opt\/webos-qcodex-home\/config\.toml/);
  assert.doesNotMatch(args[3],/\/workspace|\/usr\/local\/bin/);
  assert.match(args.at(-1),/developer_instructions.*webos apps.*webos windows.*webos use/);
  assert.match(args.at(-1),/PATH = ".*:\/run\/kw\/bin"/);
  assert.deepEqual(args,desktopShell());
});

test('app discovery, explicit launches and a separate choice of window',async()=>{
  const {req,calls,ctl}=fixture();
  assert.match(await req('apps','woRd'),/WordCraft.*live editing/);
  assert.doesNotMatch(await req('apps','wea'),/WordCraft|live editing/);
  assert.match(await req('apps','absent'),/No matching/);
  assert.doesNotMatch(JSON.stringify(await req('windows')),/Private|article/);
  assert.equal(calls.length,0);
  await req('open','/workspace/Documents/a b.docx');
  assert.deepEqual(calls,[['open','/workspace/Documents/a b.docx',ctl.signal]]);
  await assert.rejects(req('insert','2','wrong'));
  await assert.rejects(req('use','2','3'));
  assert.equal(calls.length,1);
  const {link}=await req('use','2');
  assert.deepEqual(await req('tools',link),['read-document']);
  await req('insert',link,'Two\nlines');
  await req('read',link);
  await req('call',link,'move-cursor','{"position":"start"}');
  await req('undo',link);
  assert.deepEqual(calls.slice(2),[
    [link,'insert-text',{mode:'at-cursor',text:'Two\nlines'},ctl.signal],
    [link,'read-document',{scope:'body'},ctl.signal],
    [link,'move-cursor',{position:'start'},ctl.signal],
    [link,'word-history',{direction:'undo'},ctl.signal],
  ]);
  await req('stop');
  await assert.rejects(req('read',link));
  assert.equal(calls.length,6);
});

test('commands for different editors never borrow a link or accept unbounded arguments',async()=>{
  const {calls,req}=fixture('gridcraft');
  const {link}=await req('use','2');
  for(const args of [['set','2-old','B2','30'],['insert',link,'ignored'],['read',link],
    ['call',link,'other','[]'],['call',link,'other','null'],['call',link,'other','{'],
    ['call',link,'other',JSON.stringify({x:'x'.repeat(2000)})],
    ['undo',link,'other'],['open','a\0b'],['apps','x'.repeat(4097)],['stop','1']])
    await assert.rejects(req(...args));
  assert.equal(calls.length,1);
  await req('set',link,'B2','3');
  await req('read',link,'A1:B2');
  await req('redo',link);
  assert.deepEqual(calls.slice(1).map(row=>row.slice(1,3)),[
    ['grid-set-cell',{cell:'B2',input:'3'}],['grid-read-cells',{range:'A1:B2'}],['grid-history',{direction:'redo'}],
  ]);
  const pdf=fixture('pdfcraft');
  await pdf.req('use','2');
  await pdf.req('read',link);
  assert.deepEqual(pdf.calls.at(-1).slice(1,3),['pdf-inspect-pages',{}]);
});

test('only the linked drawing receives typed numeric CAD commands', async()=>{
  const {req,calls}=fixture('cadcraft');
  const {link}=await req('use','2');
  for (const bad of [['circle',link,'1','2','0'],['circle',link,'1','2','-2'],['line',link,'','1','3','2'],
      ['rectangle',link,'0','0','0','1'],['dimension',link,'1','2'],['fit','old'],['set',link,'A1','2'],
      ['line',link,'2','2','3','1e50'],['circle',link,'1','2','1;echo'],['read',link,'A1']]) {
    await assert.rejects(req(...bad));
  }
  assert.equal(calls.length,1);
  await req('line',link,'-2','.5','3','2');
  await req('rectangle',link,'0','0','40','20');
  await req('circle',link,'20','10','5');
  await req('dimension',link,'0','0','40','0','20','-5');
  await req('fit',link);
  await req('read',link);
  await req('undo',link);
  await req('redo',link);
  assert.deepEqual(calls.slice(1).map(row=>row.slice(1,3)),[
    ['cad-line',{points:[[-2,0.5],[3,2]]}],['cad-rectangle',{p1:[0,0],p2:[40,20]}],
    ['cad-circle',{center:[20,10],radius:5}],['cad-dimension',{p1:[0,0],p2:[40,0],at:[20,-5]}],
    ['cad-fit',{}],['cad-inspect',{}],['cad-history',{direction:'undo'}],['cad-history',{direction:'redo'}]
  ]);
  const sheet=fixture('gridcraft');
  await sheet.req('use','2');
  await assert.rejects(sheet.req('circle',link,'1','1','2'));
});

test('the VM receives bounded text, no terminal control codes and no late result',async()=>{
  const {api,req,ctl}=fixture();
  const {link}=await req('use','2');
  const life=new AbortController();
  const chunks=[];
  const stdout=new WritableStream({write(chunk){chunks.push(chunk);}});
  const send=desktopCommand(api,()=>true,life.signal);
  const command={stdout,signal:ctl.signal,args:['read',link]};
  api.run=()=>({text:'\x1b[2J\u202e'+('😀'.repeat(4000))});
  assert.equal(await send(command),0);
  assert.ok(chunks.length>1&&chunks.every(c=>c.length<=8192));
  const result=Buffer.concat(chunks).toString();
  assert.doesNotMatch(result,/[\x1b\u202e]/u);
  assert.ok(JSON.parse(result).text.endsWith('😀'.repeat(4000)));
  chunks.length=0;
  api.run=async()=>{life.abort();return {text:'stale'};};
  assert.equal(await send(command),1);
  assert.equal(chunks.length,0);
  assert.equal(stdout.locked,false);
});
