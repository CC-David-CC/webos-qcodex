"""Generate a local evidence bundle, excluding raw metadata, user paths and build logs."""
from pathlib import Path
import json, re, hashlib, tomllib
root=Path.cwd()
out=root/'provenance';out.mkdir(exist_ok=True)
files=out/'notices';files.mkdir(exist_ok=True)
pin='a45bf2301525ef0082872c6338d8f2b9b9cf011c'
base='https://github.com/CC-David-CC/codex'
pkgs=json.loads(Path('metadata.json').read_text())['packages']
lock=tomllib.loads(Path('lock-audit/codex-rs/Cargo.lock').read_text())['package']
keys={tuple(x.split(' ')[:2]) for x in open('runtime-tree.log').read().splitlines()}
keys.add(('codex-bwrap','v0.179.0'))
inv=[]
def copy(f,label):
 b=f.read_bytes()
 assert str(root).encode() not in b
 b.decode('utf-8')
 name=label+'-'+f.name
 if (files/name).exists():assert (files/name).read_bytes()==b
 (files/name).write_bytes(b)
 return name
for p in pkgs:
 n=p['name'];v=p['version'];s=p['source'];path=Path(p['manifest_path']).parent
 if (n,'v'+v) not in keys:continue
 rec=next(row for row in lock if (n,v,s)==(row['name'], row['version'],row.get('source')))
 ns=[]
 if not s:
  url=f'{base}/tree/{pin}/codex-rs'
  ns=['Codex-LICENSE','Codex-NOTICE']
 else:
  url=s if s.startswith('git+https://github.com/') else f'https://crates.io/crates/{n}/{v}'
  if s.startswith('git+'):
   origin=next(i for i in [path,*path.parents] if (i/'.git').exists())
  else:origin=path
  while True:
   for f in sorted(path.iterdir()):
    if f.is_file() and not f.is_symlink() and re.match(r'^(copying|notice|licen[cs]e|copyright)([._-]|$)',f.name,re.I):
     ns.append(copy(f,n+'-'+v))
   if ns or path==origin:break
   path=path.parent
 inv.append(dict(name=n,version=v,license=p['license'],url=url,checksum=rec.get('checksum'),notices=ns))
assert len(inv)==len(keys)
(out/'packages.json').write_text(json.dumps(inv,indent=2)+'\n')
for label,pattern in [
 ('Codex','source/LICENSE'),('Codex','source/NOTICE'),
 ('bubblewrap','source/codex-rs/vendor/bubblewrap/COPYING'),
 ('wezterm','source/third_party/wezterm/LICENSE'),
 ('musl','wheel/ziglang/lib/libc/musl/COPYRIGHT'),
 ('libcap-2.75','tmp/codex-musl-tools-*/libcap-*/src/libcap-*/License'),
 ('openssl-3.6.4','tmp/codex-musl-tools-*/openssl-*/openssl-*/LICENSE.txt'),
 ('rust-1.99.1','rustup/toolchains/*/share/doc/rust/COPYRIGHT-library.html')]:
 copy(next(root.glob(pattern)),label)
missing=[x for x in inv if not x['notices']]
(out/'missing.txt').write_text(''.join(f"{x['name']} {x['version']} [{x['license']}] {x['url']}\n" for x in missing))
print(len(inv),'normal graph packages including helper,',len(missing),'without direct notice evidence,', len(list(files.iterdir())),'notice files')
