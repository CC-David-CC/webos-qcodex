import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHistory} from '../history.mjs';
import {bytes,cwd,day,event,fixture,id,path,rollout,utf8} from './history-fixture.mjs';

const run = 'synthetic-window';
const reading = {read:true};
const appending = {read:true, write:true, append:true};
const mount = (api, extra) => createHistory({...api, run, valid:()=>true, ...extra});
const saves = api => api.calls.filter(c => c.op === 'history-save');
const reads = api => api.calls.filter(c => c.op === 'history-read');
function mkdirs(device) {
  for (const dir of ['/2026', '/2026/12', day]) device.mkdir(dir);
}
async function empty() {
  const api = fixture(), h = mount(api);
  await h.ready;
  mkdirs(h.device);
  return {api,h,file:h.device.create(path(1))};
}
function gate(api, action) {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const original = api.files.request;
  api.files.request = async (op, args) => {
    if (op === action) {
      started.resolve();
      await resume.promise;
    }
    return original(op, args);
  };
  return {started:started.promise, release:resume.resolve};
}

test('20 titles, no native enumeration or body download until exactly one is chosen and read', async () => {
  const api = fixture();
  await api.seed(20);
  const h = mount(api);
  await h.ready;
  const d = h.device;
  assert.deepEqual(api.calls, [{op:'history-list', resource:'qcodex', run}]);
  const index = h.list();
  assert.equal(index.length, 20);
  assert.deepEqual(index[7], api.records.get(path(8)).entry);
  index[7].title = 'modified';
  assert.equal(h.list()[7].title, 'Grove 8');
  assert.deepEqual(d.readdir('/'), []);
  assert.throws(() => h.select(path(22)), {code:'ENOENT'});
  assert.throws(() => d.open(path(1), reading), {code:'ENOENT'});
  assert.equal(h.select(path(8)).title, 'Grove 8');
  assert.deepEqual(d.readdir('/'), [{type:'dir', name:'2026'}]);
  assert.deepEqual(d.readdir(day), [{type:'file', name:path(8).split('/').pop()}]);
  assert.throws(() => d.getattr(path(9)), {code:'ENOENT'});
  assert.throws(() => d.create(path(9)), {code:'EEXIST'});
  assert.equal(d.getattr(path(8)).mode, 0o600);
  const selected = d.open(path(8), reading);
  assert.equal(selected.getattr().size, api.records.get(path(8)).entry.bytes);
  assert.equal((await selected.read(5000, 5)).length, 0);
  assert.equal(reads(api).length, 0);
  const [first, second] = await Promise.all([selected.read(0, 7000), selected.read(0, 7000)]);
  assert.equal(utf8(first), rollout(8, undefined, true));
  assert.deepEqual(first, second);
  first.fill(0);
  assert.deepEqual(second, await selected.read(0, 7000));
  assert.deepEqual(reads(api), [{op:'history-read',resource:'qcodex',run,path:path(8),expected:index[7].sha256}]);
  h.unselect();
  assert.deepEqual(d.readdir('/'), []);
  await assert.rejects(selected.read(0, 10), {code:'ESTALE'});
  await h.close();
  assert.throws(() => h.list(), {code:'ESTALE'});
});

test('new empty rollouts stay virtual, only complete newline records save, split UTF-8 survives', async () => {
  const {api,h,file} = await empty();
  await file.fsync();
  assert.deepEqual(h.list(), []);
  assert.deepEqual(saves(api), []);
  const text = rollout(1, 'Tree 🌳 grove');
  const body = bytes(text);
  const pos = body.indexOf(0xf0) + 1;
  assert.equal(await file.write(0, body.subarray(0, pos)), pos);
  await assert.rejects(file.fsync(), {code:'EINVAL'});
  assert.equal(api.content(path(1)), text.slice(0, text.indexOf('\n')+1));
  assert.equal(api.statuses.at(-1).state, 'error');
  assert.equal(saves(api)[0].expected, null);
  const hash = api.records.get(path(1)).entry.sha256;
  assert.equal(await file.write(pos, body.subarray(pos)), body.length - pos);
  await Promise.all([file.fsync(), h.flush(), file.fsync()]);
  assert.equal(saves(api).length, 2);
  assert.equal(saves(api)[1].expected, hash);
  assert.equal(api.content(path(1)), text);
  assert.equal(h.list()[0].cwd, cwd);
  assert.equal(api.statuses.at(-1).state, 'saved');
  assert.equal(file.getattr().size, body.length);
  file.setattr({mtimeMs:1440000, mode:0o600});
  assert.equal(file.getattr().mtimeMs, 1440000);
  await file.close();
  assert.throws(() => file.getattr(), {code:'EBADF'});
  h.unselect();
  assert.equal(h.device.getattr(path(1)).size, body.length);
  await h.close();
});

test('reject unrelated paths, noncanonical dates and malformed UUIDs without removing the source', async () => {
  const {api,h,file} = await empty();
  const d = h.device;
  await file.write(0, bytes(rollout(1)));
  await file.fsync();
  for (const name of [
    '/auth.json', '/history.jsonl', '/state.sqlite', '/.session', '/sqlite-wal',
    path(2) + '.zst', path(2) + '.tmp', path(2) + '\n', path(2) + '/x', path(2).replace('12-00-00', '24-00-00'),
    path(2).replace('12-17T', '12-18T'), path(2).replace(id(2), id(2).toUpperCase()),
    path(2).replace('.jsonl', '_bad.jsonl'), path(2).replace('/12/', '/../'), path(2).replace('rollout-', 'draft-'),
  ]) assert.throws(() => d.create(name), {code:'EACCES'});
  for (const dir of ['/0000','/2026/13','/2026/00','/2026/02/29',day+'/notes','/2026/12/32','/2026/12/00','/2026/12/.']) {
    assert.throws(() => d.mkdir(dir), {code:'EACCES'});
  }
  assert.throws(() => d.remove(path(1)), {code:'EROFS'});
  assert.throws(() => d.rename(path(1), path(2)), {code:'EROFS'});
  assert.throws(() => d.open(path(1), {write:true, truncate:true}), {code:'EROFS'});
  assert.throws(() => d.setattr(path(1), {mode:0o644}), {code:'EROFS'});
  assert.throws(() => file.setattr({size:0}), {code:'EROFS'});
  await assert.rejects(file.write(0, bytes('overwrite')), {code:'EROFS'});
  assert.equal(utf8(await file.read(0, 8192)), rollout(1));
  const distinct = path(2).replace('.jsonl', '_' + id(3) + '.jsonl');
  const other = d.create(distinct);
  await other.write(0, bytes(rollout(2, 'Paginated', true)));
  await h.close();
  assert.equal(api.content(path(1)), rollout(1));
  assert.equal(api.content(distinct), rollout(2, 'Paginated', true));
});

test('first session ID must match, records require UTF-8, timestamp, type and payload', async () => {
  const {api,h,file} = await empty();
  for (const malformed of [
    rollout(2), event('Missing session'), '{"type":"session_meta"}\n',
    rollout(1)+'\n', rollout(1)+'{"timestamp":"ok","type":"event_msg"}\n',
    rollout(1)+'{"timestamp":1,"type":"event_msg","payload":{}}\n',
    rollout(1)+'{"timestamp":"ok","type":1,"payload":{}}\n',
  ]) await assert.rejects(file.write(0, bytes(malformed)), {code:'EINVAL'});
  await assert.rejects(file.write(0, Uint8Array.of(0xff, 10)), {code:'EINVAL'});
  assert.equal(file.getattr().size, 0);
  assert.equal(saves(api).length, 0);
  await file.write(0, bytes(rollout(1)));
  await file.close();
  await h.close();
  assert.equal(api.content(path(1)), rollout(1));
});

test('blocked save serializes later appends and close waits for both exact revisions', async () => {
  const {api,h,file} = await empty();
  const gate1 = gate(api, 'history-save');
  await file.write(0, bytes(rollout(1)));
  const fsync = file.fsync();
  await gate1.started;
  const more = event('Another tree');
  await file.write(bytes(rollout(1)).length, bytes(more));
  assert.equal(api.statuses.at(-1).state, 'saving');
  gate1.release();
  await fsync;
  await h.close();
  assert.equal(api.content(path(1)), rollout(1) + more);
  assert.equal(saves(api).length, 2);
  assert.equal(saves(api)[0].expected, null);
  assert.match(saves(api)[1].expected, /^[0-9a-f]{64}$/);
  assert.equal(api.statuses.filter(x => x.state === 'saved').length, 1);
});

test('reopen through a fresh mount, append to a selected rollout and keep this guest’s new file visible', async () => {
  const api = fixture();
  await api.seed(3);
  const h = mount(api);
  await h.ready;
  h.select(path(2));
  const file = h.device.open(path(2), appending);
  const extra = event('native append');
  await file.write(0, bytes(extra));
  assert.throws(() => h.select(path(1)), {code:'EBUSY'});
  await file.fsync();
  const created = h.device.create(path(4));
  await created.write(0, bytes(rollout(4)));
  await h.flush();
  h.select(path(1));
  assert.equal(h.device.readdir(day).length, 2);
  assert.throws(() => h.device.getattr(path(2)), {code:'ENOENT'});
  h.select(path(2));
  await assert.rejects(file.write(0, bytes(extra)), {code:'ESTALE'});
  await h.close();
  const h2 = mount(api, {run:'other-window'});
  await h2.ready;
  assert.equal(h2.list().length, 4);
  assert.deepEqual(h2.device.readdir('/'), []);
  h2.select(path(2));
  const reopened = h2.device.open(path(2), reading);
  assert.equal(utf8(await reopened.read(0, 10000)), rollout(2, undefined, true) + extra);
  await h2.close();
});

test('changing selection, even A-B-A, discards stale pending reads', async () => {
  const api = fixture();
  await api.seed(2);
  const h = mount(api);
  await h.ready;
  const gate1 = gate(api, 'history-read');
  h.select(path(1));
  const stale = h.device.open(path(1), reading).read(0, 4096);
  await gate1.started;
  h.select(path(2));
  h.select(path(1));
  gate1.release();
  await assert.rejects(stale, {code:'ESTALE'});
  const next = h.device.open(path(1), reading);
  assert.equal(utf8(await next.read(0, 4096)), rollout(1));
  assert.equal(reads(api).length, 2);
  await h.close();
});

test('two windows using the same starting digest cannot overwrite a newer append', async () => {
  const api = fixture();
  await api.seed(1);
  const first = mount(api), second = mount(api, {run:'other-window'});
  await Promise.all([first.ready, second.ready]);
  for (const [h, text] of [[first, 'winner'], [second,'stale']]) {
    h.select(path(1));
    const file = h.device.open(path(1), appending);
    await file.write(0, bytes(event(text)));
  }
  await first.flush();
  await assert.rejects(second.flush(), {code:'ESTALE'});
  await assert.rejects(second.flush(), {code:'ESTALE'});
  assert.equal(api.content(path(1)), rollout(1) + event('winner'));
  assert.equal(saves(api).length, 2);
  assert.equal(api.statuses.at(-1).state, 'error');
  await first.close();
  await assert.rejects(second.close(), {code:'ESTALE'});
});

test('a lost reply can be acknowledged only when the exact committed revision is still current',async()=>{
  for (const changed of [false,true]) {
    const {api,h,file}=await empty();
    const original=api.files.request;
    let dropped=false;
    api.files.request=async(op,data)=>{
      const result=await original(op,data);
      if (!dropped && op==='history-save') {
        dropped=true;
        if (changed) await api.put(path(1),rollout(1)+event('other window'));
        throw new TypeError('response lost');
      }
      return result;
    };
    await file.write(0,bytes(rollout(1)));
    if (changed) {
      await assert.rejects(h.flush(),{code:'ESTALE'});
      await assert.rejects(h.close(),{code:'ESTALE'});
      assert.equal(api.statuses.at(-1).state,'error');
    } else {
      await h.flush();
      assert.equal(api.statuses.at(-1).state,'saved');
      await h.close();
    }
    assert.equal(saves(api).length,2);
    assert.equal(reads(api).length,0);
    assert.equal(api.content(path(1)),rollout(1)+(changed ? event('other window') : ''));
  }
});

test('retry transient service errors and save on debounce even while a writer stays open', async () => {
  const {api,h,file} = await empty();
  let attempts = 0;
  const send = api.files.request;
  const saved = Promise.withResolvers();
  api.files.request = async (op, fields) => {
    if (++attempts <= 2) throw Object.assign(Error('unavailable'), {status:503});
    const result = await send(op, fields);
    saved.resolve();
    return result;
  };
  await file.write(0,bytes(rollout(1)));
  await saved.promise;
  await h.flush();
  assert.equal(attempts, 3);
  assert.equal(api.content(path(1)), rollout(1));
  await h.close();
});

test('surface quota, authorization and SHA mismatch errors without a false saved notice', async () => {
  for (const [status, code] of [[507,'ENOSPC'], [413,'EFBIG'], [403,'EACCES'], [0,'ESTALE']]) {
    const {api,h,file} = await empty();
    let count = 0;
    api.files.request = async () => {
      count++;
      if (status) throw Object.assign(Error('private service detail'), {status});
      return {sha256:'0'.repeat(64)};
    };
    await file.write(0,bytes(rollout(1)));
    await assert.rejects(h.flush(), {code});
    await assert.rejects(h.close(), {code});
    assert.equal(count, 1);
    assert.equal(api.statuses.at(-1).state, 'error');
    assert.ok(!api.statuses.some(s => s.state === 'saved' || s.message.includes('private')));
  }
});

test('abort or identity change suppresses late data, retries and success notifications', async () => {
  for (const action of ['history-list','history-read','history-save']) {
    const control = new AbortController();
    const api = fixture();
    await api.seed(1);
    const gate1 = gate(api, action);
    const h = mount(api,{signal:control.signal});
    const work = (async () => {
      await h.ready;
      h.select(path(1));
      const file = h.device.open(path(1), appending);
      await file.read(0, 4096);
      await file.write(0, bytes(event('late')));
      await h.flush();
    })();
    await gate1.started;
    control.abort();
    gate1.release();
    await assert.rejects(work, {code:'ESTALE'});
    assert.throws(() => h.list(), {code:'ESTALE'});
    assert.ok(!api.statuses.some(s => s.state === 'saved'));
  }
  const api = fixture();
  let active = true, count = 0;
  api.files.request = async () => { active = false; count++; throw new Error(); };
  const h = mount(api, {valid:()=>active});
  await assert.rejects(h.ready, {code:'ESTALE'});
  assert.equal(count, 1);
});

test('invalid or corrupt persisted data never reaches a guest', async () => {
  for (const kind of ['swapped','partial','hash','bytes']) {
    const api = fixture();
    await api.put(path(1), kind === 'swapped' ? rollout(2) : kind === 'partial' ? rollout(1).trimEnd() : rollout(1));
    const stored = api.records.get(path(1));
    if (kind === 'hash') stored.data.fill(0);
    if (kind === 'bytes') stored.entry.bytes += 1;
    const h = mount(api);
    await h.ready;
    h.select(path(1));
    await assert.rejects(h.device.open(path(1), reading).read(0, 500));
    assert.equal(api.statuses.at(-1).state, 'error');
    await h.close();
  }
});

test('reject malformed, duplicate, too-large or too-many index entries and cap individual writes', async () => {
  const entry = {path:path(1), bytes:900, sha256:'b'.repeat(64)};
  for (const entries of [[entry,entry], [{...entry,path:'/2026/13/00/invalid'}], [{...entry,bytes:0}],
      [{...entry,bytes:64*1024*1024+1}], [{...entry,sha256:'bad'}], Array(4097).fill(entry)]) {
    const api = fixture();
    api.files.request = async () => ({entries});
    const h = mount(api);
    await assert.rejects(h.ready);
    assert.equal(api.statuses.at(-1).state, 'error');
    assert.throws(h.list);
  }
  const {api,h,file} = await empty();
  await assert.rejects(file.write(0, new Uint8Array(64*1024*1024+1)), {code:'EFBIG'});
  assert.equal(api.statuses.at(-1).state, 'error');
  assert.equal(file.getattr().size, 0);
  await h.close();
});

test('finish waits for a native append accepted while the old bytes are still loading', async () => {
  const api = fixture();
  await api.seed(1);
  const h = mount(api);
  await h.ready;
  const lazy = gate(api, 'history-read');
  h.select(path(1));
  const file = h.device.open(path(1), appending);
  const more = event('Very last edit');
  const pending = file.write(0, bytes(more));
  await lazy.started;
  let finished = false;
  const end = h.flush().then(() => { finished = true; });
  await sleep(0);
  const early = finished;
  lazy.release();
  await Promise.all([pending, end]);
  assert.equal(early, false);
  assert.equal(api.content(path(1)), rollout(1) + more);
  await h.close();
});

test('kernel unmount, overlapping host flush and immediate close agree on the last append', async () => {
  const {api,h,file} = await empty();
  const final = file.write(0, bytes(rollout(1)));
  await Promise.all([final, h.device.close(), h.flush(), h.close()]);
  assert.equal(api.content(path(1)), rollout(1));
  assert.equal(saves(api).length, 1);
  await h.flush();
});

test('show a useful title to the host for a conversation created in this same guest', async () => {
  const {h,file} = await empty();
  await file.write(0, bytes(rollout(1)));
  await file.fsync();
  assert.equal(h.list()[0].title, 'Count the orange trees in row 1');
  await h.close();
});

test('dependent history, duplicate session metadata and redundant suffixes are not native standalone rollouts', async () => {
  const {api,h,file} = await empty();
  const body = rollout(1);
  const dependent = body.replace('"cwd":', '"history_base":{"rollout_id":"' + id(2) + '"},"cwd":');
  await assert.rejects(file.write(0, bytes(dependent)), {code:'ENOTSUP'});
  await assert.rejects(file.write(0, bytes(body + body)), {code:'EINVAL'});
  const duplicate = path(2).replace('.jsonl', '_' + id(2) + '.jsonl');
  assert.throws(() => h.device.create(duplicate), {code:'EACCES'});
  assert.equal(file.getattr().size, 0);
  assert.equal(saves(api).length, 0);
  await h.close();
});

test('abort during a pending append cannot start a new history save or return private contents', async () => {
  const api = fixture();
  await api.seed(1);
  const control = new AbortController(), h = mount(api, {signal:control.signal});
  await h.ready;
  const lazy = gate(api, 'history-read');
  h.select(path(1));
  const file = h.device.open(path(1), appending);
  const pending = file.write(0, bytes(event('edit')));
  await lazy.started;
  assert.throws(() => h.unselect(), {code:'EBUSY'});
  control.abort();
  lazy.release();
  await assert.rejects(pending, {code:'ESTALE'});
  await assert.rejects(h.close(), {code:'ESTALE'});
  assert.equal(saves(api).length, 0);
  assert.equal(api.content(path(1)), rollout(1));
});

test('a temporary service outage stops after bounded retries and leaves an explicit unsaved state', async () => {
  const {api,h,file} = await empty();
  let failed = 0;
  const send = api.files.request;
  api.files.request = async () => { failed++; throw new TypeError('temporarily offline'); };
  await file.write(0, bytes(rollout(1)));
  await assert.rejects(h.flush(), {code:'EIO'});
  assert.equal(failed, 3);
  assert.equal(api.statuses.at(-1).state, 'error');
  assert.ok(!api.statuses.some(s => s.state === 'saved'));
  api.files.request = send;
  await h.flush();
  assert.equal(api.statuses.at(-1).state, 'saved');
  assert.equal(api.content(path(1)), rollout(1));
  await h.close();
});

async function invoke(history, args, raw = '', control = new AbortController()) {
  const {resumeCommand} = await import('../resume.mjs');
  const command = resumeCommand({history, valid:()=>true});
  const input = bytes(raw);
  const stdin = new ReadableStream({start(controller) {
    controller.enqueue(input.slice(0, 3));
    controller.enqueue(input.slice(3));
    controller.close();
  }});
  let result = '';
  const stdout = new WritableStream({write(data) { result += utf8(data); }});
  const code = await command({args, stdin, stdout, signal:control.signal});
  if (code !== 0) {
    assert.equal(result, '');
    return null;
  }
  return JSON.parse(result);
}

test('native generated and manual names survive a fresh guest and clearing returns to the first prompt', async () => {
  const {api, h, file} = await empty();
  const body = rollout(1);
  await file.write(0, bytes(body));
  assert.deepEqual(await invoke(h,['name',id(1)],'"Fresh 🌳 orchard"\n'), {saved:id(1)});
  assert.deepEqual(api.calls.map(c=>c.op), ['history-list','history-save','history-name']);
  const originalName = h.list()[0];
  assert.equal(originalName.name, 'Fresh 🌳 orchard');
  assert.equal(originalName.title, 'Fresh 🌳 orchard');
  assert.equal(api.calls.at(-1).expected, originalName.sha256);
  assert.notEqual(api.calls.at(-1).nameVersion, originalName.nameVersion);
  await h.close();
  const second = mount(api, {run:'second-window'});
  await second.ready;
  const rows = await invoke(second, ['list']);
  assert.equal(rows[0].title, 'Fresh 🌳 orchard');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['cwd','id','title','updated']);
  assert.equal(reads(api).length, 0);
  assert.deepEqual(await invoke(second,['select',id(1)]), {selected:id(1),name:'Fresh 🌳 orchard'});
  assert.equal(reads(api).length, 1);
  const manual = 'Revised orchard';
  await second.setName(id(1), manual);
  const edited = second.list()[0];
  assert.equal(edited.title, manual);
  assert.notEqual(edited.nameVersion, originalName.nameVersion);
  assert.equal(edited.sha256, originalName.sha256);
  const append = second.device.open(path(1), appending);
  const next = event('Add plums');
  await append.write(0, bytes(next));
  await append.fsync();
  assert.equal(second.list()[0].title, manual);
  assert.equal(second.list()[0].nameVersion, edited.nameVersion);
  assert.deepEqual(await invoke(second, ['name', id(1)], 'null\n'), {saved:id(1)});
  assert.equal(second.list()[0].name, null);
  assert.equal(second.list()[0].title, 'Count the orange trees in row 1');
  assert.equal(api.content(path(1)), body + next);
  await second.close();
});

test('only a loaded chosen thread or a newly created rollout accepts a native name', async () => {
  const api = fixture();
  await api.seed(20);
  const h = mount(api);
  await h.ready;
  assert.equal(await invoke(h, ['name',id(8)], '"Before selection"\n'), null);
  h.select(path(8));
  assert.equal(await invoke(h, ['name',id(8)], '"Before read"\n'), null);
  assert.equal(reads(api).length, 0);
  assert.deepEqual(await invoke(h,['select',id(8)]), {selected:id(8),name:null});
  assert.equal(reads(api).length, 1);
  assert.deepEqual(await invoke(h,['select',id(9)]), {selected:id(9),name:null});
  assert.equal(await invoke(h,['name',id(8)],'"After switch"\n'), null);
  const disguised = path(8).replace('.jsonl', '_' + id(23) + '.jsonl');
  assert.throws(() => h.device.create(disguised), {code:'EACCES'});
  for (const text of ['{}', '{}\n', '"N"', '""\n', '"A"\n"B"\n', '42\n', '"\\u0001"\n',
     '"\\u202e"\n', '" leading"\n', '"'+ 'a'.repeat(121) +'"\n', '"'+ 'a'.repeat(4096) +'"\n']) {
    assert.equal(await invoke(h,['name',id(9)],text), null);
  }
  assert.equal(api.calls.filter(c=>c.op==='history-name').length, 0);
  assert.deepEqual(reads(api).map(r=>r.path), [path(8),path(9)]);
  await h.close();
});

test('pending body and pending name writes use exact revisions even if another message arrives', async () => {
  const {api,h,file} = await empty();
  const initial = rollout(1);
  await file.write(0,bytes(initial));
  const lazy = gate(api, 'history-save');
  const saving = file.fsync();
  await lazy.started;
  const naming = h.setName(id(1), 'First name');
  const next = gate(api, 'history-name');
  lazy.release();
  await next.started;
  const extra = event('More');
  await file.write(bytes(initial).length, bytes(extra));
  const finishing = h.close();
  next.release();
  await Promise.all([saving, naming, finishing]);
  assert.deepEqual(api.calls.map(c=>c.op), ['history-list','history-save','history-name','history-save']);
  assert.equal(api.calls[2].expected,api.calls[3].expected);
  assert.equal(api.records.get(path(1)).entry.title, 'First name');
  assert.equal(api.content(path(1)), initial + extra);
});

test('names cannot race a competing rename, stale resume or deletion', async () => {
  const api = fixture();
  await api.seed(1);
  const first = mount(api), second = mount(api, {run:'window-2'}), third = mount(api, {run:'window-3'});
  await Promise.all([first.ready,second.ready,third.ready]);
  await first.resume(path(1));
  await second.resume(path(1));
  await first.setName(id(1), 'Winner');
  await assert.rejects(second.setName(id(1), 'Stale'), {code:'ESTALE'});
  await assert.rejects(third.resume(path(1)), {code:'ESTALE'});
  assert.deepEqual(third.device.readdir('/'), []);
  assert.equal(api.records.get(path(1)).entry.title,'Winner');
  const after = mount(api, {run:'window-4'});
  await after.ready;
  await after.resume(path(1));
  api.records.delete(path(1));
  await assert.rejects(after.setName(id(1), 'Deleted'), {code:'ESTALE'});
  assert.equal(api.records.size, 0);
  await first.close();
  await third.close();
  await assert.rejects(second.close(), {code:'ESTALE'});
  await assert.rejects(after.close(), {code:'ESTALE'});
});

test('a transcript save must never adopt a different name version', async () => {
  const api = fixture();
  await api.seed(1);
  const h = mount(api);
  await h.ready;
  const old = await h.resume(path(1));
  const file = h.device.open(path(1), appending);
  const current = api.records.get(path(1)).entry;
  current.nameVersion = crypto.randomUUID();
  current.name = current.title = 'Other window';
  await file.write(0,bytes(event('New message')));
  await assert.rejects(file.fsync(), {code:'ESTALE'});
  assert.equal(h.list()[0].nameVersion, old.nameVersion);
  assert.equal(h.list()[0].name, null);
  await assert.rejects(h.setName(id(1), 'Too late'), {code:'ESTALE'});
  assert.equal(api.calls.filter(c=>c.op==='history-name').length, 0);
  assert.equal(api.statuses.at(-1).state,'error');
  await assert.rejects(h.close(),{code:'ESTALE'});
});
