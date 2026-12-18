import test from 'node:test';
import assert from 'node:assert/strict';
import {warmTerminal} from '../warm.mjs';
import {setImmediate as tick} from 'node:timers/promises';

function setup(){
  const controller=new AbortController(),events=[],output=[];
  let pipe,boots=0;
  const term=warmTerminal({
    signal:controller.signal,
    spawn:async()=>{boots++;return {output:new ReadableStream({start(c){pipe=c;}})};},
    display:data=>output.push(data),status:phase=>events.push(phase),
    attach:()=>events.push('attach'),detach:()=>events.push('detach'),
  });
  return {term,events,output,controller,
    input:value=>pipe.enqueue(new TextEncoder().encode(value)),
    end:()=>pipe.close(),count:()=>boots,
    launch:(mode='interactive')=>term.launch({args:[mode],signal:controller.signal})};
}

test('only a fresh launch after the idle signal can take the prepared terminal',async()=>{
  const t=setup(),boot=t.term.start();
  await t.term.start();
  assert.equal(t.count(),1);
  t.input('Loading native\x1b[6n\x1b]7501;state=idle:app=');
  await tick();
  assert.equal(await t.launch(),75);
  assert.deepEqual(t.output,[]);
  t.input('codex\x1b\\prompt');
  await tick();
  assert.equal(t.events.at(-1),'ready');
  assert.equal(await t.launch('normal'),76);
  const attached=t.launch();
  assert.equal(await t.launch(),75);
  assert.equal(t.events.at(-1),'attach');
  assert.match(t.output[0],/prompt/);
  assert.ok(!t.output[0].includes('\x1b[6n'));
  t.end();
  assert.equal(await attached,0);
  await boot;
  assert.ok(t.events.includes('detach'));
  assert.equal(await t.launch(),76);
});
test('failed startup permits retry and never connects after disposal',async()=>{
  const t=setup(),boot=t.term.start();
  t.end();await boot;
  assert.equal(t.events.at(-1),'failed');
  assert.equal(await t.launch(),75);
  const retry=t.term.start();
  assert.equal(t.count(),2);
  t.controller.abort();t.end();
  await retry;
  assert.equal(await t.launch(),75);
  assert.deepEqual(t.output,[]);
});
