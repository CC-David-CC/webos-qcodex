set -eu
rev=90a65f887a0c0f048f3784afbcb320b373c8a2e0
mkdir -p "$A/vendor/v8"
vd=$(echo "$A"/cargo/git/checkouts/rusty_v8-*/*)
test "$(git -C "$vd" rev-parse HEAD)" = "$rev"
git -C "$vd" archive "$rev" | tar xf - -C "$A/vendor/v8"
python3 - <<'PY'
from pathlib import Path
import hashlib,json
d=Path('vendor/v8')
files={str(p.relative_to(d)):hashlib.sha256(p.read_bytes()).hexdigest() for p in d.rglob('*') if p.is_file() and p.name!='.cargo-checksum.json'}
(d/'.cargo-checksum.json').write_text(json.dumps(dict(package=None,files=files)))
PY
cat >"$A/cargo/config.toml" <<CFG
[source.v8]
git = "https://github.com/openai-oss-forks/rusty_v8.git"
rev = "$rev"
replace-with = "pinned-v8"
[source.pinned-v8]
directory = "$A/vendor"
CFG
