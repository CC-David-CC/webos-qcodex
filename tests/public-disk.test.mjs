import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {publicDisk} from '../guest/public-disk.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const raw = Buffer.from('public image bytes');
const origin = 'https://webos.invalid';
const base = origin+'/assets/qcodex/'+hash(raw)+'/linux.erofs';
const blockSize = 8;
const files = new Map();
const parts = [];
for (let i=0;i<raw.length;i+=blockSize) {
  const data = raw.subarray(i,i+blockSize);
  const packed = gzipSync(data);
  files.set(new URL('parts/'+hash(packed),base).href,packed);
  parts.push([hash(packed),packed.length,hash(data)]);
}
const image = {disk:hash(raw),bytes:raw.length,parts,blockSize};
const range = (a,b) => ({headers:{range:'bytes='+a+'-'+b}});
function setup(t, bad=0) {
  const calls = [];
  const prior = globalThis.self;
  globalThis.self = {location:{origin}};
  t.after(()=>{if (prior===undefined) delete globalThis.self; else globalThis.self=prior;});
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    calls.push({url:url.href,...opt});
    const data = Buffer.from(files.get(url.href));
    if (calls.length<=bad) data[0]^=255;
    return new Response(data);
  });
  return {read:publicDisk(image),calls};
}

test('reads cross blocks and a short final block with no account headers',async t=>{
  const {read,calls}=setup(t);
  const r=await read(base,range(3,99));
  assert.equal(r.status,206);
  assert.equal(r.headers.get('Content-Range'),'bytes 3-17/18');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),raw.subarray(3));
  assert.equal(calls.length,3);
  for (const call of calls) {
    assert.deepEqual(call,{url:call.url,cache:'default',credentials:'omit',mode:'same-origin',redirect:'error'});
    assert.ok(files.has(call.url));
  }
});
test('overlapping reads share work and a cached block',async t=>{
  const {read,calls}=setup(t);
  const result=await Promise.all([read(base,range(2,6)),read(base,range(0,7))]);
  assert.equal(await result[0].text(),raw.subarray(2,7).toString());
  assert.equal(await result[1].text(),raw.subarray(0,8).toString());
  await read(base,range(4,5));
  assert.equal(calls.length,1);
});
test('a corrupt HTTP entry is fetched once from origin and checked again',async t=>{
  const {read,calls}=setup(t,1);
  assert.equal(await (await read(base,range(0,4))).text(),'publi');
  assert.deepEqual(calls.map(c=>c.cache),['default','reload']);
});
test('a second corrupt result fails closed and cannot enter guest memory',async t=>{
  const {read,calls}=setup(t,2);
  await assert.rejects(read(base,range(0,7)),/Wrong compressed/);
  assert.equal(calls.length,2);
  assert.equal(await (await read(base,range(0,4))).text(),'publi');
  assert.equal(calls.length,3);
});
test('the reader rejects URL and range mismatches before sending anything',async t=>{
  const {read,calls}=setup(t);
  for (const url of [base+'?account',base+'#private',base.replace('webos','other'),
                     base.replace(hash(raw),'0'.repeat(64)),origin+'/api/files']) {
    await assert.rejects(read(url,range(0,2)));
  }
  for (const req of [range(5,3),range(-1,2),range(raw.length,99),{}, {...range(0,2),method:'POST'}])
    await assert.rejects(read(base,req));
  assert.deepEqual(calls,[]);
});
test('a browser without gzip streaming still checks original disk bytes',async t=>{
  const saved=globalThis.DecompressionStream, prior=globalThis.self;
  globalThis.self={location:{origin}};
  globalThis.DecompressionStream=undefined;
  t.after(()=>{
    globalThis.DecompressionStream=saved;
    if (prior===undefined) delete globalThis.self; else globalThis.self=prior;
  });
  let corrupt=false;
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    assert.equal(url.href,base);
    assert.deepEqual(opt.headers,range(0,7).headers);
    assert.equal(opt.credentials,'omit');
    return new Response(corrupt?Buffer.alloc(8):raw.subarray(0,8),{status:206});
  });
  assert.equal(await (await publicDisk(image)(base,range(0,3))).text(),'publ');
  corrupt=true;
  await assert.rejects(publicDisk(image)(base,range(0,3)),/Wrong disk range/);
});
