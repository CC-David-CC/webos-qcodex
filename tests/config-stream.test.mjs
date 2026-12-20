import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {desktopShell,prepareDesktopShell,returnShell} from '../desktop.mjs';

const windowId='019b019f-ae81-7c62-b098-000000000001';
const chat='019b019f-ae81-7c62-b098-000000000002';
const large=['[mcp_servers.example]','title = '+JSON.stringify('Bash $HOME " `false` ×\n'.repeat(6000))];
const model='qwen4-r730-gpu';
const bytes=args=>Buffer.byteLength(args.join('\0'));

function fixture(t, transform=data=>data){
  const root=mkdtempSync(join(tmpdir(),'webos-home-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const path=join(root,'config.toml');
  writeFileSync(path,'prior\n',{mode:0o600});
  const controller=new AbortController();
  const vm={async exec(file,args,opts){
    assert.equal(opts.signal,controller.signal);
    assert.equal(opts.cwd,'/');
    assert(bytes(args)<4096);
    assert(opts.input.byteLength>65535);
    assert(!args.some(x=>x.includes('example')));
    const actual=args.slice();
    actual[3]=actual[3].replace('cd /opt/webos-qcodex-home','cd "$TMPDIR"');
    const proc=spawnSync(file,actual,{input:transform(opts.input),env:{PATH:'/usr/bin:/bin',TMPDIR:root}});
    assert.equal(proc.signal,null);
    return {exitCode:proc.status};
  }};
  return {vm,signal:controller.signal,path,root};
}

for (const saved of [false,true]) test('stream a large app profile for '+(saved?'resume':'ordinary startup'),async t=>{
  const {vm,signal,path,root}=fixture(t);
  const options=[windowId,model,saved?chat:undefined,large];
  const original=desktopShell(...options);
  const args=await prepareDesktopShell(vm,signal,...options);
  assert.equal(readFileSync(path,'utf8'),original[5]+'\n');
  assert.equal(statSync(path).mode & 0o777,0o600);
  assert.deepEqual(readdirSync(root),['config.toml']);
  assert(bytes(args)<4096);
  assert.equal(args[5],'');
  assert.equal(args[6],options[2]);
  assert(!args.join(' ').includes('example'));
  assert(!returnShell().join(' ').includes('config.toml'));
});
for(const [name,alter] of Object.entries({
  truncated:x=>x.slice(0,-1),empty:()=>new Uint8Array(),
  extra:x=>Buffer.concat([x,Buffer.from('x')]),
  changed:x=>{x[1]^=1;return x;},
})) test(name+' profile input cannot replace existing settings',async t=>{
  const {vm,signal,path,root}=fixture(t,alter);
  await assert.rejects(prepareDesktopShell(vm,signal,windowId,model,chat,large),/prepare terminal settings/);
  assert.equal(readFileSync(path,'utf8'),'prior\n');
  assert.deepEqual(readdirSync(root),['config.toml']);
});
test('bad resume ID fails before staging',async()=>{
  let writes=0;
  await assert.rejects(prepareDesktopShell({exec(){writes++;}},undefined,windowId,model,'bad',large),/Invalid saved chat/);
  assert.equal(writes,0);
});
