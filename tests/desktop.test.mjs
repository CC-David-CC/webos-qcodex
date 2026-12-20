import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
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
      return linked={link:'2-ad74bd89',app,...(app==='pdfcraft'?{window,sharedView:true}:{})};
    },
    tools:()=>['read-document'],
    run:(link,id,args,signal)=>{calls.push([link,id,args,signal]);return {status:'done'};},
    release:link=>{calls.push(['release',link]);linked=null;},
    stop:()=>{linked=null;},
  };
  return {api,calls,ctl,req:(...args)=>desktopRequest(api,args,ctl.signal)};
}

test('WordCraft returns a fresh draft and retires the old cursor without repeating the edit',async()=>{
  const lifetime=new AbortController(), calls=[];
  let link='7-start';
  const api={
    state:()=>({linked:{app:'wordcraft',link,separateCursor:true}}),
    run:(seen,id,args)=>{
      calls.push([seen,id,args]);
      if(id==='read-document')return {text:'Human words',truncated:false};
      link='7-fresh';
      return {link,status:'document-changed',applied:false,current:{text:'Human words'}};
    }
  };
  const send=(...args)=>desktopRequest(api,args,lifetime.signal);
  const changed=await send('insert','7-start','end');
  assert.equal(changed.applied,false);
  assert.equal(changed.current.text,'Human words');
  await assert.rejects(send('insert','7-start','end'),/exact link/);
  assert.equal((await send('read',changed.link)).text,'Human words');
  assert.deepEqual(calls.map(([key,id])=>[key,id]),[['7-start','insert-text'],['7-fresh','read-document']]);
  assert.match(desktopShell().at(-1),/document-changed.*preserve human changes/i);
});

test('guide belongs to the disposable guest, including for chats launched below /workspace',()=>{
  const args=desktopShell();
  assert.match(args[3],/\/opt\/webos-qcodex-home\/config\.toml/);
  assert.doesNotMatch(args[3],/\/workspace|\/usr\/local\/bin/);
  assert.match(args.at(-1),/developer_instructions.*webos apps.*webos windows.*webos use/);
  assert.match(args.at(-1),/PATH = ".*:\/run\/kw\/bin"/);
  assert.ok(args.at(-1).includes('\n[tui]\ndisable_paste_burst = true\n[shell_environment_policy.set]\n'));
  assert.doesNotMatch(args.at(-1),/wait for the person to confirm/i);
  assert.match(args.at(-1),/automatic.*webos release.*Formatting keeps text selected.*move-cursor.*do not try to reconnect/);
  const guide=JSON.parse(args.at(-1).split('\n')[0].split(' = ')[1]);
  assert.ok(guide.includes("webos insert LINK $'\\nNext line'"));
  assert.match(guide,/Two consecutive newlines leave a blank paragraph/);
  assert.deepEqual(args,desktopShell());
});

test('WordCraft shortcuts run one native operation on the linked document',async()=>{
  const {req,calls,ctl}=fixture();
  const {link}=await req('use','2');
  await req('select-text',link,'Winter plan');
  await req('format-selection',link,'bold');
  await req('format-selection',link,'italic','on');
  await req('format-selection',link,'underline','off');
  await req('move-cursor',link,'end');
  assert.deepEqual(calls.slice(1),[
    [link,'select-text',{text:'Winter plan'},ctl.signal],
    [link,'format-selection',{style:'bold',enabled:true},ctl.signal],
    [link,'format-selection',{style:'italic',enabled:true},ctl.signal],
    [link,'format-selection',{style:'underline',enabled:false},ctl.signal],
    [link,'move-cursor',{position:'end'},ctl.signal],
  ]);
  for (const args of [['select-text',link,'a\nb'],['select-text',link,'x'.repeat(161)],
    ['format-selection',link,'bold','maybe'],['format-selection',link,'strike'],
    ['move-cursor',link,'end','extra'],['move-cursor','stale','end']])
    await assert.rejects(req(...args));
  assert.equal(calls.length,6);
  const sheet=fixture('gridcraft');
  const grid=await sheet.req('use','2');
  await assert.rejects(sheet.req('select-text',grid.link,'Winter plan'));
  assert.equal(sheet.calls.length,1);
});

test('only the user can end the editor link',async()=>{
  const {req,calls}=fixture();
  const help=await req('help');
  assert.doesNotMatch(help,/webos (release|stop)/);
  assert.doesNotMatch(help,/Ask to (open|link)/);
  const {link}=await req('use','2');
  await assert.rejects(req('release','old'));
  await assert.rejects(req('release',link,'extra'));
  assert.equal(calls.length,1);
  await assert.rejects(req('release',link),/Only the user/);
  await assert.rejects(req('stop'),/Only the user/);
  assert.equal((await req('windows')).linked.link,link);
  assert.equal(calls.length,1);
});

test('app discovery, automatic launches and an exact choice of window',async()=>{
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
  await assert.rejects(req('stop'));
  assert.equal((await req('windows')).linked.link,link);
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
  const record=pdf.api.run;
  pdf.api.run=(...args)=>{
    record(...args);
    const document={doc:44,dirty:true};
    const text=JSON.stringify(args[1]==='doc_inspect'?{document,currentPage:1,pages:[{rotation:90}]}:
      {document,[args[1]==='edit_undo'?'undone':'redone']:'Rotate'});
    return {content:[{type:'text',text}],isError:false};
  };
  for(const [command,name] of [['read','doc_inspect'],['undo','edit_undo'],['redo','edit_redo']]){
    const answer=await pdf.req(command,link);
    assert.deepEqual(answer,command==='read'?{doc:2,page:1,pages:1,rotation:90,dirty:true}:
      {doc:2,status:command==='undo'?'Undone':'Redone'});
    assert.deepEqual(pdf.calls.at(-1).slice(1,3),[name,{doc:2}]);
  }
  for(const id of ['pdf-inspect-pages','pdf-rotate-page','pdf-go-to-page','pdf-history','page_rotate','doc_save_copy'])
    await assert.rejects(pdf.req('call',link,id,'{}'));
  assert.equal(pdf.calls.length,4);
  const history=value=>({isError:false,content:[{type:'text',text:JSON.stringify(value)}]});
  for(const reply of [null,{},history({}),history({undone:'Rotate'}),history({redone:'Rotate',document:{doc:44}}),
    history({undone:'Rotate',redone:'Rotate',document:{doc:44}}),{status:'document-changed'},
    {...history({undone:'Rotate',document:{doc:44}}),isError:true}]){
    pdf.api.run=()=>reply;
    await assert.rejects(pdf.req('undo',link));
  }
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

test('only the running shell exit marker releases its current editor',async()=>{
  const {api,req,calls,ctl}=fixture();
  const {link}=await req('use','2');
  const id='25fd3d1b-308d-4103-9c23-5138b87c6964';
  assert.throws(()=>desktopShell('x; echo bad'));
  assert.ok(desktopShell(id)[3].includes('webos '+id));
  const send=desktopCommand(api,()=>true,ctl.signal,id);
  const exec=args=>send({args,stdout:new WritableStream(),signal:ctl.signal});
  for (const arg of ['stop','release','exit','/exit',id+'x']) {
    assert.equal(await exec([arg]),1);
    assert.equal(api.state().linked.link,link);
  }
  assert.equal(await exec([id]),0);
  assert.equal(api.state().linked,null);
  assert.deepEqual(calls.at(-1),['release',link]);
});

test('windows describes capabilities and never exports unlinked paths, document tokens or callbacks',async()=>{
  const api={state:()=>({paused:false,linked:null}),directory:()=>['read-write','read','none'].map((access,i)=>({
    app:'gridcraft',window:String(i+2),access,workspace:2,linked:false,busy:false,reason:i===2?'In use elsewhere':undefined,
    path:'Sensitive document.xlsx',name:'Private',stamp:'secret',offer:'secret',use:()=>assert.fail()
  }))};
  const result=await desktopRequest(api,['windows'],new AbortController().signal);
  assert.deepEqual(result.windows.map(w=>w.access),['read-write','read','none']);
  assert.equal(result.windows[2].reason,'In use elsewhere');
  assert.doesNotMatch(JSON.stringify(result),/Sensitive|secret|Private/);
});

test('the printed codex resume command forwards literal arguments to the terminal profile only for resume',()=>{
  const thread='019b019f-ae81-7c62-b098-000000000003';
  const source=desktopShell(thread,'nemochonk-llm-60-gpu')[3];
  const definition=source.split('\n').find(line=>line.startsWith('codex() {')).split("' > ")[0];
  // Test the actual Bash definition. Both destinations only report argv.
  const script=[
    'qcodex() { printf "%s\\0" qcodex "$@"; return 17; }',
    'command() { printf "%s\\0" command "$@"; return 18; }',
    definition,
    'codex "$@"',
  ].join('\n');
  for(const argv of [['resume',thread],['resume'],['resume','--all','--last'],
    ['resume','bad argument; echo bad','$(printf unexpected)','*',''],
    [],['--version'],['exec','A literal prompt'],['resume-later']]){
    const {status,stdout,stderr}=spawnSync('/bin/bash',['--noprofile','--norc','-c',script,'test',...argv],
      {encoding:'utf8',env:{PATH:'/empty'}});
    const resume=argv[0]==='resume';
    assert.equal(stderr,'');
    assert.equal(status,resume?17:18);
    assert.deepEqual(stdout.split('\0'),[...(resume?['qcodex']:['command','codex']),...argv,'']);
  }
});

test('weather discovery is passive and the named lookup needs no editor grant',async()=>{
  const {req,api,calls,ctl}=fixture();
  api.weather=(city,window,signal)=>calls.push(['forecast',city,window,signal]);
  assert.match(await req('help'),/webos weather "PLACE".*--window NUMBER/);
  assert.match(await req('apps','wea'),/Weather.*webos weather/);
  assert.match(await req('tools','weather'),/webos weather.*choices/);
  assert.match(desktopShell().at(-1),/discovered Weather tool.*Never add or infer/);
  for(const args of [[],['Austin','2'],['Austin','--file','2'],['Austin','--window','0'],
    ['Rome','--window','-1'],['Paris','--window','2\n3'],['Portland','--window','1','extra']])
    await assert.rejects(req('weather',...args),/webos weather/);
  assert.equal(calls.length,0);
  await req('weather','São Paulo');
  const {link}=await req('use','2');
  await req('weather','Portland, ME, US','--window','17');
  assert.equal((await req('windows')).linked.link,link);
  assert.deepEqual(calls,[
    ['forecast','São Paulo',undefined,ctl.signal],
    ['share','2',ctl.signal],
    ['forecast','Portland, ME, US','17',ctl.signal],
  ]);
});

test('a plain Weather launch still opens the app and suggests the forecast command',async()=>{
  const {req,api,calls}=fixture();
  api.weather=()=>assert.fail('No implicit forecast');
  api.open=app=>{calls.push(app);return {app,window:'4',editor:false};};
  assert.match((await req('open','weather')).next,/webos weather/);
  assert.deepEqual(await req('open','files'),{app:'files',window:'4',editor:false});
  assert.deepEqual(calls,['weather','files']);
});

test('fresh and resumed CLI guidance and all Weather help preserve the user’s place without a real example',async()=>{
  const id='12345678-1111-2222-3333-444444444444';
  const {req,api,calls}=fixture();
  api.weather=()=>assert.fail('No forecast on discovery');
  api.open=async()=>({app:'weather',window:'5',editor:false});
  const guide=args=>JSON.parse(args[5].split('\n')[0].slice('developer_instructions = '.length));
  const fresh=guide(desktopShell(id,'nemochonk-llm-60-gpu'));
  assert.equal(guide(desktopShell(id,'qwen4-llm-49-gpu',id)),fresh);
  assert.match(fresh,/discovered Weather tool/);
  assert.doesNotMatch(fresh,/webos weather|mcp__weather__/);
  for (const text of [fresh,await req('help'),await req('apps','weather'),await req('tools','weather'),
    (await req('open','weather')).next]) {
    assert.match(text,/exact place text/);
    if (text!==fresh) {
      assert.match(text,/webos weather "CITY"/);
      assert.match(text,/webos weather "CITY, REGION"/);
    }
    assert.match(text,/never add.*state.*country/i);
    assert.match(text,/choices.*ask.*wait for the user/i);
    assert.doesNotMatch(text,/Portland|Maine|Oregon/i);
  }
  assert.equal(calls.length,0);
});

test('a bare Weather command yields an explicit question and no automatic second call',async()=>{
  const {req,api,calls,ctl}=fixture();
  const labels=['Salem, AR, US (1)','Salem, AR, US (2)'];
  const first=Object.freeze({app:'weather',window:'17',choices:labels,next:'Use the full label.'});
  const selected=Object.freeze({app:'weather',window:'17',place:'Salem, AR, US',stale:false});
  api.weather=async(city,window,signal)=>{
    calls.push([city,window,signal]);
    return city==='Salem'?first:selected;
  };
  const result=await req('weather','Salem');
  assert.deepEqual({...result,next:first.next},first);
  assert.match(result.next,/ask.*wait for the user/i);
  assert.deepEqual(calls,[['Salem',undefined,ctl.signal]]);
  assert.equal(await req('weather',labels[1],'--window','17'),selected);
  for(const name of ['Tbilisi Georgia','São Paulo, 27, BR','St. John’s','La Virginia'])
    assert.equal(await req('weather',name),selected);
  assert.deepEqual(calls.map(row=>row[0]),['Salem',labels[1],'Tbilisi Georgia','São Paulo, 27, BR','St. John’s','La Virginia']);
  assert.equal(calls[1][1],'17');
});

test('goal instructions prioritize advertised app functions over generic shell discovery',()=>{
  const guide=JSON.parse(desktopShell().at(-1).split('\n')[0].slice('developer_instructions = '.length));
  assert.match(guide,/\/goal.*mcp__weather.*forecast.*city/);
  assert.match(guide,/mcp__files.*open_document.*file/);
  assert.ok(guide.indexOf('mcp__weather')<guide.indexOf('webos apps'));
  assert.match(guide,/current\.localTime/);
  assert.doesNotMatch(guide,/Cedartown|Portland|Field Note|Office 92|Maine|Oregon/i);
});
