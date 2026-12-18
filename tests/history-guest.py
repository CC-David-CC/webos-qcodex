"""Runs inside ARM64. Exercise the same filesystem operations as the JSONL recorder."""
import errno
import json
import os
from pathlib import Path
import sys

phase = int(sys.argv[1])
home = Path('/opt/webos-qcodex-home')
sessions = home / 'sessions'
directory = sessions / '2026/12/17'
stamp = '2026-12-17T12:00:00.000Z'
assert os.getuid() == 1000
assert not (home / '.temporary-test').exists()
if os.access(home, os.W_OK):
    (home / '.temporary-test').write_bytes(b'local only')
assert sum(' 9p ' in line for line in Path('/proc/mounts').read_text().splitlines()) >= 2
assert list(sessions.iterdir()) == []
assert (Path('/workspace') / 'Documents').is_dir()


def name(n):
    return '019b019f-ae81-7c62-b098-' + str(n).zfill(12)


def path(n):
    return directory / ('rollout-2026-12-17T12-00-00-' + name(n) + '.jsonl')


def line(kind, payload):
    return (json.dumps(dict(timestamp=stamp, type=kind, payload=payload), separators=(',', ':'), ensure_ascii=False) + '\n').encode()


def denied(operation):
    try:
        operation()
    except OSError as err:
        assert err.errno in (errno.EPERM, errno.EROFS, errno.EACCES, errno.ENOENT), err
    else:
        raise AssertionError('Unexpected write')


def choose(n):
    import subprocess
    command = '/run/kw/bin/webos_resume'
    rows = json.loads(subprocess.check_output([command, 'list']))
    assert len(rows) == 19 + phase
    assert all(set(row) == {'id', 'cwd', 'title', 'updated'} for row in rows)
    assert any(row['id'] == name(n) for row in rows)
    assert not list(sessions.iterdir())
    assert subprocess.run([command, 'select', name(42)]).returncode != 0
    assert not list(sessions.iterdir())
    selected = subprocess.check_output([command, 'select', name(n)])
    assert json.loads(selected) == {'selected': name(n), 'name': None if phase == 1 else 'Orchard notes'}
    assert sorted(sessions.rglob('*.jsonl')) == [path(n)]
    assert not path(1).exists()
    assert not path(20).exists()


if phase == 1:
    choose(7)
    with path(7).open('a+b') as resumed:
        resumed.seek(0)
        first = resumed.readlines()
        assert len(first) == 3 and json.loads(first[0])['payload']['id'] == name(7)
        assert 'row 7' in json.loads(first[2])['payload']['message']
        resumed.write(line('event_msg', dict(type='user_message', message='New leaf 🪴', kind='plain')))
        resumed.flush()
        os.fdatasync(resumed.fileno())
    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(path(21), os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
    os.utime(fd)
    assert os.lseek(fd, 0, os.SEEK_END) == 0
    data = line('session_meta', dict(id=name(21), session_id=name(21), timestamp=stamp,
                cwd='/workspace/Documents/project1', originator='codex', source='cli', cli_version='0.0.0'))
    data += line('event_msg', dict(type='user_message', message='Plums 🥭' + 'P' * 180000, kind='plain'))
    split = data.index('🥭'.encode()) + 1
    assert os.write(fd, data[:split]) == split
    assert os.write(fd, data[split:]) == len(data) - split
    os.fsync(fd)
    os.close(fd)
    assert path(21).read_bytes() == data
    import subprocess
    renamed = subprocess.check_output(
        ['/run/kw/bin/webos_resume', 'name', name(21)], input=b'"Orchard notes"\n')
    assert json.loads(renamed) == {'saved': name(21)}
    assert sorted(sessions.rglob('*.jsonl')) == [path(7), path(21)]
    denied(lambda: (sessions / 'state.sqlite').write_bytes(b'local only'))
    denied(lambda: (sessions / 'auth.json').write_bytes(b'local only'))
    denied(lambda: (path(21).with_suffix('.jsonl.zst')).write_bytes(b'test'))
    denied(lambda: os.replace(path(21), path(7)))
    denied(path(21).unlink)
    assert path(21).read_bytes() == data
    assert json.loads(path(7).read_bytes().splitlines()[-1])['payload']['message'] == 'New leaf 🪴'
elif phase == 2:
    choose(21)
    assert not path(7).exists()
    with path(21).open('a+b') as resumed:
        resumed.seek(-1, os.SEEK_END)
        assert resumed.read() == b'\n'
        resumed.seek(0)
        first, second = [json.loads(s) for s in resumed]
        assert first['payload']['id'] == name(21)
        assert second['payload']['message'] == 'Plums 🥭' + 'P' * 180000
        resumed.write(line('event_msg', dict(type='user_message', message='Welcome back', kind='plain')))
        resumed.flush()
        os.fsync(resumed.fileno())
else:
    raise ValueError('unexpected phase')
print('HISTORY-PASS', phase)
