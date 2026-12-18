import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountHome} from '../../../platform/storage/active-system/storage/browser/account-home.mjs';
import {createTemporaryFiles} from '../../../platform/storage/active-system/storage/browser/temporary-files.mjs';
import {projectFs} from '../project.mjs';

const encode = text => new TextEncoder().encode(text);
const decode = bytes => new TextDecoder().decode(bytes);
async function setup(options = {}) {
  let alive = true;
  const valid = () => alive;
  const {files} = createTemporaryFiles(valid);
  const home = createAccountHome({files, valid});
  const changed = [];
  for (const dir of ['/Documents','/Other']) {
    if (!(await home.list('/')).entries.some(e => e.name === dir.slice(1))) await home.mkdir(dir);
    await home.write(dir + '/original.txt', encode('untouched'), null);
  }
  const connect = () => projectFs(home, {valid, changed:p => changed.push(p), ...options});
  return {home, fs:connect(), connect, changed, stop:() => { alive = false; }};
}

test('the full drive remains visible from a nested project', async () => {
  const {fs,home,connect,changed} = await setup();
  assert.ok((await fs.readdir('/')).some(item=>item.name==='Documents'));
  await fs.mkdir('/Documents/project1');
  const fd = await fs.create('/Documents/project1/hello.txt');
  await fd.write(0,encode('hello'));
  await fd.close();
  const show = async (device,path) => {
    const source = await device.open(path,{});
    try {return decode(await source.read(0,128));}
    finally {await source.close();}
  };
  assert.equal(await show(fs,'/Other/original.txt'),'untouched');
  assert.equal(await show(fs,'/Documents/original.txt'),'untouched');
  assert.equal(await show(connect(),'/Documents/project1/hello.txt'),'hello');
  assert.equal(decode((await home.read('/Documents/project1/hello.txt')).data),'hello');
  assert.equal(changed.at(-1),'/Documents/project1/hello.txt');
});

test('outside paths cannot be opened through the Files device', async () => {
  const {fs} = await setup();
  for (const path of ['/', '../Documents/z','/../Documents/z','/a/../../z','//z','/../z','/z\\..\\z','/%2e%2e/z','/.private','/z\0x']) {
    await assert.rejects(fs.create(path));
    await assert.rejects(fs.remove(path,false));
    await assert.rejects(fs.rename('/Documents/original.txt',path));
  }
});

test('subfolders and scratch names stay inside the mapped project', async () => {
  const {home,fs} = await setup();
  await fs.mkdir('/inner');
  const fd = await fs.create('/inner/draft.txt');
  await fd.write(0, encode('draft'));
  await fd.close();
  await fs.rename('/inner/draft.txt', '/inner/note.txt');
  assert.equal(decode((await home.read('/inner/note.txt')).data), 'draft');
  await assert.rejects(fs.remove('/inner',true), {code:'ENOTEMPTY'});
  await fs.remove('/inner/note.txt', false);
  await fs.remove('/inner', true);
  assert.ok(!(await fs.readdir('/')).some(r=>r.name==='inner'));
});

test('reads and writes respect another window’s save', async () => {
  const {home,fs} = await setup();
  const fd = await fs.open('/Other/original.txt',{write:true,truncate:true});
  await fd.write(0,encode('agent'));
  const expected = (await home.version('/Other/original.txt')).sha256;
  await home.write('/Other/original.txt',encode('manual'),expected);
  await assert.rejects(fd.close(), {code:'ESTALE'});
  await assert.rejects(fs.remove('/Other/original.txt', false), {code:'ESTALE'});
  await assert.rejects(fs.open('/Other/original.txt', {write:true}), {code:'ESTALE'});
  assert.equal(decode((await home.read('/Other/original.txt')).data),'manual');
  assert.equal(decode((await home.read('/Documents/original.txt')).data),'untouched');
});

test('account changes close the device and pending handles', async () => {
  const {fs,stop} = await setup();
  const fd = await fs.create('/pending.txt');
  await fd.write(0,encode('pending'));
  stop();
  await assert.rejects(fd.close(), {code:'ESTALE'});
  await assert.rejects(fs.readdir('/'), {code:'ESTALE'});
  await assert.rejects(fs.create('/late.txt'), {code:'ESTALE'});
});
