// Install signed ARM64 packages in a private VM with networking disabled.
// Guest mode preserves APK metadata, modes, symlinks and ownership.
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [lockName, sdk, base, dir, output] = process.argv.slice(2);
const lock = JSON.parse(await readFile(lockName));
const verified = async (path, expected) => {
  const bytes = await readFile(path);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('Invalid SHA-256 for '+path);
  return bytes;
};
const {createKernel} = await import(pathToFileURL(resolve(sdk, 'dist/node.mjs')));
await verified(base,lock.base.sha256);
const files = {};
for (const item of lock.packages) {
  files[item.name] = await verified(join(dir,item.name), item.sha256);
}
const vm = await createKernel({distro:resolve(base), cpus:1, worker:true, mounts:{'/mnt/packages':files}});
try {
  const result = await vm.exec('/bin/sh', ['-ec', `
    umask 022
    mkdir /tmp/disk
    cp -a /run/kw-lower/kw/distro/. /tmp/disk/
    apk --no-network --no-cache --repositories-file /dev/null verify /mnt/packages/*.apk >&2
    apk --root /tmp/disk --no-network --no-cache --no-scripts --repositories-file /dev/null \
      --force-non-repository add /mnt/packages/*.apk >&2
    rm -f /tmp/disk/var/log/apk.log
    mkdir -p /tmp/disk/usr/local/bin /tmp/disk/usr/local/lib/qcodex/launcher /tmp/disk/usr/local/lib/qcodex/runtime/bin
    tar -cf - -C /tmp/disk .
  `],{user:'root',encoding:'buffer',maxBuffer:160*1024*1024});
  console.error(new TextDecoder().decode(result.stderr));
  if(result.exitCode!==0) throw Error('Offline APK verification or installation failed');
  await writeFile(output,result.stdout,{flag:'wx'});
} finally {vm.stop();}
