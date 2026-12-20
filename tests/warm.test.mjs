import test from 'node:test';
import assert from 'node:assert/strict';
import {warmTerminal} from '../warm.mjs';
import {spawnWarm,bin} from '../models.mjs';
import {setImmediate as tick} from 'node:timers/promises';

const start='\x1b[?2004h';
const idle='\x1b]7501;state=idle:app=codex\x1b\\';
const id='01234567-89ab-cdef-0123-456789abcdef';
const title='\x1b]0;'+id+' | workspace\x07';
const encoded=value=>new TextEncoder().encode(value);

function setup(open){
  const controller=new AbortController(),events=[],output=[],messages=[];
  let pipe,boots=0,closes=0;
  const term=warmTerminal({
    signal:controller.signal,
    spawn:async signal=>{
      const n=++boots;
      const arm={output:new ReadableStream({start(c){pipe=c;}}),close:()=>{closes++;}};
      return open?open(n,arm,signal):arm;
    },
    display:data=>output.push(data),status:(phase,text)=>{events.push(phase);messages.push(text);},
    attach:()=>events.push('attach'),detach:()=>events.push('detach'),
  });
  return {term,events,output,messages,controller,
    input:value=>pipe.enqueue(encoded(value)),
    split:value=>{for(const byte of encoded(value))pipe.enqueue(Uint8Array.of(byte));},
    end:()=>pipe.close(),count:()=>boots,closed:()=>closes,
    launch:(mode='interactive',signal=controller.signal)=>term.launch({args:[mode],signal})};
}

test('only a fresh launch after idle and configuration can take the prepared terminal',async()=>{
  const t=setup(),boot=t.term.start();
  await t.term.start();
  assert.equal(t.count(),1);
  t.input('Loading native\x1b[6n'+start+'\x1b[6n\x1b]7501;state=idle:app=');
  await tick();
  assert.equal(await t.launch(),75);
  assert.deepEqual(t.output,[]);
  t.input('codex\x1b\\prompt');
  await tick();
  assert.match(t.messages.at(-1),/Configuring.*Bash/);
  assert.equal(await t.launch(),75);
  t.input(title.slice(0,-1));
  await tick();
  assert.equal(await t.launch(),75);
  t.input(title.at(-1));
  await tick();
  assert.equal(t.events.at(-1),'ready');
  assert.equal(await t.launch('normal'),76);
  assert.equal(await t.launch('interactive',AbortSignal.abort()),75);
  const attached=t.launch();
  assert.equal(await t.launch(),75);
  assert.equal(t.events.at(-1),'attach');
  assert.match(t.output[0],/prompt/);
  assert.ok(!t.output[0].includes('\x1b[6n'));
  assert.ok(!t.output[0].includes(id));
  t.end();
  assert.equal(await attached,0);
  await boot;
  assert.ok(t.events.includes('detach'));
  assert.equal(await t.launch(),76);
  await t.term.start();
  assert.equal(t.count(),1);
});

test('every byte split, title before idle, localized screen and later private and named titles',async()=>{
  const t=setup(),boot=t.term.start();
  t.split(start+'准备…\x1b]0;workspace\x07'+title.replace('\x07','\x1b\\'));
  await tick();
  assert.equal(await t.launch(),75);
  t.split(idle);
  await tick();
  assert.equal(t.events.at(-1),'ready');
  const attached=t.launch();
  const named='\x1b]0;Crème brûlée | workspace\x07';
  t.split('🚀\x1b]0;⠁ '+id+' | workspace\x1b\\'+named+'x'+title+'\x1b[2J');
  t.end();
  await boot;
  assert.equal(await attached,0);
  assert.equal(t.output.join(''),'\x1b[2J\x1b[H'+start+'准备…\x1b]0;workspace\x07'+idle+'🚀'+named+'x\x1b[2J');
});

test('metadata, display text, an unconfigured title and a malformed ID cannot open the gate',async()=>{
  const t=setup(),boot=t.term.start();
  t.input(start+idle+'Ask Codex permissions: YOLO mode '+id+'\x1b]0;workspace\x07'+
    title.replace(id,id.slice(1))+'\x1b]0;not a session '+id+' | workspace\x07');
  await tick();
  assert.equal(await t.launch('normal'),75);
  assert.equal(await t.launch(),75);
  t.end();await boot;
  assert.equal(t.events.at(-1),'failed');
  assert.deepEqual(t.output,[]);
});

test('missing configuration times out, closes only that PTY and permits a single retry',async ctx=>{
  ctx.mock.timers.enable({apis:['setTimeout']});
  const t=setup(),boot=t.term.start();
  t.input(start+idle);
  await tick();
  ctx.mock.timers.tick(5*60_000);
  await boot;
  assert.equal(t.closed(),1);
  assert.equal(t.events.at(-1),'failed');
  assert.match(t.messages.at(-1),/failed.*Bash/);
  assert.equal(await t.launch(),75);
  const retry=t.term.start();
  await t.term.start();
  assert.equal(t.count(),2);
  t.input(start+title+idle);
  await tick();
  ctx.mock.timers.tick(10*60_000);
  const attached=t.launch();
  await tick();
  assert.equal(t.events.at(-1),'attach');
  t.end();
  assert.equal(await attached,0);
  await retry;
  assert.equal(t.closed(),1);
});

test('a late open after timeout cannot steal a retry or its output',async ctx=>{
  ctx.mock.timers.enable({apis:['setTimeout']});
  let late;
  const t=setup((n,arm)=>n===1?new Promise(resolve=>{late=()=>resolve(arm);}):arm);
  const boot=t.term.start();
  ctx.mock.timers.tick(5*60_000);
  await boot;
  assert.equal(t.events.at(-1),'failed');
  const retry=t.term.start();
  t.input(start+idle+title+'second');
  await tick();
  late();
  await tick();
  assert.equal(t.closed(),1);
  const attached=t.launch();
  t.end();await retry;
  assert.equal(await attached,0);
  assert.match(t.output.join(''),/second/);
});

test('failed startup permits retry and never connects after disposal',async()=>{
  const t=setup(),boot=t.term.start();
  t.end();await boot;
  assert.equal(t.events.at(-1),'failed');
  assert.equal(await t.launch(),75);
  const retry=t.term.start();
  assert.equal(t.count(),2);
  t.input(start+idle+title.slice(0,-1));
  await tick();
  t.controller.abort();
  await retry;
  assert.equal(await t.launch(),75);
  assert.deepEqual(t.output,[]);
  assert.equal(t.events.includes('ready'),false);
});

test('only the warm process receives the marker option and startup signal',async()=>{
  const shell={env:{PATH:'/bin'},signal:new AbortController().signal,cols:20,rows:4};
  const startup=new AbortController().signal;
  const [path,args,config]=await spawnWarm({spawn:(...args)=>args},shell,startup);
  assert.equal(path,bin+'/qcodex');
  assert.deepEqual(args,[]);
  assert.equal(config.signal,startup);
  assert.deepEqual(config.env,{PATH:'/bin',WEBOS_QCODEX_WARM:'1'});
  assert.notEqual(shell.signal,startup);
  assert.deepEqual(shell.env,{PATH:'/bin'});
});

test('a separate interactive session retires an unused root PTY before a new default can be saved',async()=>{
  const t=setup(),boot=t.term.start();
  assert.equal(await t.launch('separate'),75);
  t.input(start+title+idle);
  await tick();
  assert.equal(await t.launch('normal'),76);
  assert.equal(t.events.at(-1),'ready');
  assert.equal(t.closed(),0);
  assert.equal(await t.launch('separate'),76);
  await boot;
  assert.equal(t.closed(),1);
  assert.equal(t.events.at(-1),'loaded');
  assert.equal(await t.launch(),76);
  assert.equal(t.events.includes('failed'),false);
  assert.deepEqual(t.output,[]);
});
