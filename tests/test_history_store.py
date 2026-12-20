"""Offline Qcodex tests. PG_BIN must point to a PostgreSQL 16 or 18 bin directory.

Run in a private scratch directory as a non-root user. Set PYTHONPATH to WebOS
scripts. Never use an existing server. The temporary cluster has no TCP listener.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

from webos_qcodex import history_store as hs
from webos_inference.store import Store


@contextmanager
def private_store():
    binaries = Path(os.environ['PG_BIN']).resolve()
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    version = subprocess.check_output([binaries / 'postgres', '-V'], env=env, text=True)
    if not any(f'PostgreSQL) {major}.' in version for major in (16, 18)):
        raise RuntimeError('These tests require PostgreSQL 16 or 18.')
    with tempfile.TemporaryDirectory(prefix='qpg-', dir='.') as folder:
        root = Path(folder).resolve()
        data = root / 'data'
        # The new socket directory is private to the invoking user.
        subprocess.run([binaries / 'initdb', '-U', 'qhistory_test', '-D', data, '--locale=C',
                        '--encoding=UTF8', '-A', 'trust', '--no-sync'], check=True, env=env,
                       stdout=subprocess.DEVNULL)
        ctl = [binaries / 'pg_ctl', '-w', '-D', data]
        opts = (f"-h '' -k '{root}' -c unix_socket_permissions=0700 "
                "-c log_min_error_statement=panic -c log_min_messages=panic")
        subprocess.run([*ctl, '-l', root / 'postgres.log', '-o', opts, 'start'], check=True, env=env)
        try:
            file = root / 'service.conf'
            file.write_text(f'[history_test]\nhost={root}\nport=5432\ndbname=postgres\nuser=qhistory_test\n')
            with patch.dict(os.environ, {**env, 'PGSERVICEFILE': str(file)}, clear=True):
                store = Store('history_test')
                with store.transaction() as db:
                    check = db.execute("SELECT current_setting('data_directory') AS root, inet_server_addr() AS ip").fetchone()
                    if Path(check['root']).resolve() != data or check['ip'] is not None:
                        raise RuntimeError('Not connected to the disposable cluster.')
                    db.execute('CREATE SCHEMA webos_identity')
                    db.execute('CREATE TABLE webos_identity.account(subject text PRIMARY KEY)')
                    db.execute(Path(hs.__file__).with_name('schema.sql').read_text())
                yield store
        finally:
            subprocess.run([*ctl, '-m', 'fast', 'stop'], check=True, env=env)


THREAD = '019b019f-ae81-7c62-b098-000000000001'
PATH = f'/2026/12/17/rollout-2026-12-17T12-00-00-{THREAD}.jsonl'
TIME = '2026-12-17T12:00:00.000Z'


def record(kind, payload, **extra):
    return (json.dumps(dict(timestamp=TIME, type=kind, payload=payload, **extra),
                       ensure_ascii=False) + '\n').encode()


def meta(**fields):
    return record('session_meta', dict(dict(id=THREAD, session_id=THREAD, timestamp=TIME,
                                            cwd='/workspace', source='cli', model_provider='ncodex_webos',
                                            originator='codex_cli_rs', cli_version='0.177.0'), **fields))


def message(text):
    return record('event_msg', dict(type='user_message', message=text, kind='plain'))


def b64(raw):
    return base64.b64encode(raw).decode('ascii')


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class History(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = cls.enterClassContext(private_store())
        cls.history = hs.HistoryStore(cls.store)

    def setUp(self):
        self.a, self.b = str(uuid4()), str(uuid4())
        with self.store.transaction() as db:
            db.execute('INSERT INTO webos_identity.account VALUES (%s), (%s)', (self.a, self.b))

    def call(self, operation, user=None, **fields):
        data = dict(resource='qcodex', operation=operation, run='synthetic-run', **fields)
        return self.history.dispatch(user or self.a, operation, data)

    def save(self, raw, expected=None, path=PATH, user=None):
        return self.call('history-save', user, path=path, expected=expected, data=b64(raw))['sha256']

    def check_read(self, raw, path=PATH, user=None):
        reply = self.call('history-read', user, path=path, expected=digest(raw))
        self.assertRegex(reply.pop('nameVersion'), '^' + hs._UUID + '$')
        self.assertEqual(reply, {'data': b64(raw), 'sha256': digest(raw)})

    def entry(self):
        return self.call('history-list')['entries'][0]

    def rename(self, entry, name, user=None):
        return self.call('history-name', user, path=entry['path'], expected=entry['sha256'],
                         nameVersion=entry['nameVersion'], name=name)

    def delete(self, entry):
        return self.call('history-delete', path=entry['path'], expected=entry['sha256'],
                         nameVersion=entry['nameVersion'])

    def reject(self, code, callback, *args, **kw):
        with self.assertRaises(hs.HistoryError) as caught:
            callback(*args, **kw)
        self.assertEqual(caught.exception.status, code)
        return caught.exception.message

    def test_roundtrip(self):
        raw = meta() + message('First   café\n👋') + message('ignored')
        self.assertEqual(self.save(raw), digest(raw))
        self.check_read(raw)
        row, = self.call('history-list')['entries']
        self.assertTrue(row.pop('updated').endswith('Z'))
        version = row.pop('nameVersion')
        self.assertIsNone(row.pop('name'))
        self.assertEqual(row, dict(path=PATH, bytes=len(raw), sha256=digest(raw), cwd='/workspace', title='First café 👋'))
        new = raw + record('response_item', dict(type='message',role='assistant',content=[]))
        self.assertEqual(self.save(new, digest(raw)), digest(new))
        self.assertEqual(self.save(new, digest(new)), digest(new))
        self.check_read(new)
        for altered in [new.strip() + b' \n', raw, meta() + message('edited')]:
            self.reject(409, self.save, altered, digest(new))
        self.reject(409, self.save, new, None)
        self.reject(409, self.call, 'history-read', path=PATH, expected=digest(raw))
        self.reject(409, self.call, 'history-delete', path=PATH, expected=digest(raw), nameVersion=version)
        self.assertEqual(self.call('history-delete', path=PATH, expected=digest(new), nameVersion=version), {})
        self.assertEqual(self.call('history-list')['entries'], [])

    def test_paginated_and_goal(self):
        item = dict(type='UserMessage', id='user', content=[dict(type='text', text='A short message')])
        raw = meta(history_mode='paginated') + record('event_msg', dict(type='item_completed', item=item), ordinal=3)
        suffix = PATH[:-6] + '_' + str(uuid4()) + '.jsonl'
        self.save(raw, path=suffix)
        event = record('event_msg', dict(type='thread_goal_updated', goal=dict(objective='Goal title', status='paused')))
        self.save(meta() + event)
        self.check_read(raw, path=suffix)
        entries = self.call('history-list')['entries']
        self.assertEqual({r['path']: r['title'] for r in entries}, {suffix:'A short message', PATH:'Goal title'})
        self.call('history-delete', path=PATH, expected=digest(meta()+event), nameVersion=entries[0]['nameVersion'])
        self.check_read(raw, path=suffix)

    def test_scope_and_cascade(self):
        raw = meta() + message('one account')
        other = meta() + message('another')
        self.save(raw)
        self.assertEqual(self.call('history-list', self.b), {'entries': []})
        for operation in ['history-read', 'history-delete']:
            extra = dict(nameVersion=self.entry()['nameVersion']) if operation == 'history-delete' else {}
            self.reject(409, self.call, operation, self.b, path=PATH, expected=digest(raw), **extra)
        self.reject(409, self.save, raw, digest(raw), user=self.b)
        self.save(other, user=self.b)
        self.check_read(other, user=self.b)
        self.check_read(raw)
        with self.store.transaction() as db:
            db.execute('DELETE FROM webos_identity.account WHERE subject=%s', (self.a,))
            for table in ['thread','rollout','record']:
                self.assertEqual(db.execute(f'SELECT 1 FROM webos_qcodex.{table} WHERE owner=%s', (self.a,)).fetchall(), [])
        self.check_read(other, user=self.b)

    def test_automatic_name_manual_rename_and_clear_survive_appends(self):
        raw = meta() + message('Original prompt')
        new = self.call('history-save', path=PATH, expected=None, data=b64(raw))
        self.assertTrue(new['createdThread'])
        initial = self.entry()
        self.assertEqual(new['nameVersion'], initial['nameVersion'])
        generated = self.rename(initial, 'Plan the café ☕')
        self.assertNotEqual(generated['nameVersion'], initial['nameVersion'])
        self.assertEqual(generated['name'], self.entry()['title'])
        self.assertEqual(self.rename(self.entry(), generated['name']), generated)
        manual = self.rename(self.entry(), 'Orchard report')
        change = raw + message('Another message')
        receipt = self.call('history-save', path=PATH, expected=digest(raw), data=b64(change))
        self.assertEqual(receipt['nameVersion'], manual['nameVersion'])
        self.assertEqual(receipt['title'], 'Orchard report')
        self.assertEqual(self.rename(self.entry(), None)['title'], 'Original prompt')
        self.check_read(change)

    def test_stale_names_aba_and_deletion_are_checked_independently_of_bytes(self):
        raw = meta() + message('First')
        self.save(raw)
        original = self.entry()
        self.rename(original, 'Generated')
        self.reject(409, self.delete, original)
        self.reject(409, self.rename, original, 'Stale')
        self.rename(self.entry(), None)
        self.reject(409, self.rename, original, 'A-B-A')
        self.save(raw, user=self.b)
        self.reject(409, self.rename, self.entry(), 'Wrong account', self.b)
        before = self.entry()
        self.delete(before)
        self.reject(409, self.rename, before, 'Deleted')
        self.save(raw)
        self.reject(409, self.rename, before, 'Recreated')
        latest = self.entry()
        self.save(raw + message('Second'), digest(raw))
        self.reject(409, self.rename, latest, 'Wrong transcript')
        self.assertEqual(self.entry()['title'], 'First')

    def test_name_belongs_to_thread_while_previews_belong_to_individual_rollouts(self):
        raw = meta() + message('Source')
        self.save(raw)
        self.rename(self.entry(), 'Shared')
        path = PATH[:-6] + '_' + str(uuid4()) + '.jsonl'
        created = self.call('history-save', path=path, expected=None, data=b64(meta()+message('Reverted')))
        self.assertFalse(created['createdThread'])
        rows = self.call('history-list')['entries']
        self.assertEqual({row['title'] for row in rows}, {'Shared'})
        self.assertEqual(len({row['nameVersion'] for row in rows}), 1)
        self.rename(rows[0], None)
        self.assertEqual({row['title'] for row in self.call('history-list')['entries']}, {'Source','Reverted'})
        first, second = self.call('history-list')['entries']
        self.delete(first)
        self.reject(409, self.rename, second, 'Stale sibling')

    def test_name_fields_and_concurrent_writers(self):
        self.save(meta())
        entry = self.entry()
        for invalid in ['', True, [], 3, {}, ' leading', 'line\nbreak', 'e\x1b[1m', 'x'*121, 'a\u202eb']:
            self.reject(400, self.rename, entry, invalid)
        self.reject(400, self.rename, dict(entry, nameVersion='wrong'), 'Invalid')
        self.reject(400, self.call, 'history-delete', path=PATH, expected=entry['sha256'])
        barrier = Barrier(2)
        def compete(name):
            barrier.wait(timeout=5)
            try:
                self.rename(entry, name)
                return name
            except hs.HistoryError as error:
                self.assertEqual(error.status,409)
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            winners = [name for name in pool.map(compete, ['A', 'B']) if name]
        self.assertEqual(winners, [self.entry()['title']])

    def test_concurrent_windows(self):
        for expected in [None, 'existing']:
            previous = meta() if not expected else prev_winner
            barrier = Barrier(2)
            def compete(i):
                raw = previous + message(f'window {i}')
                barrier.wait(timeout=5)
                try:
                    self.save(raw, digest(previous) if expected else None)
                    return raw
                except hs.HistoryError as error:
                    self.assertEqual(error.status, 409)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(compete, [1, 2]))
            self.assertEqual(results.count(None), 1)
            prev_winner = next(filter(None,results))
            self.check_read(prev_winner)

    def test_bad_input(self):
        for path in [PATH[1:], PATH.upper(), PATH+'x', '/.config', '/../'+PATH,
                     PATH.replace('12/17','12/18'), PATH.replace('T12','T99'),
                     PATH.replace('12/17','13/17').replace('-12-17','-13-17')]:
            self.reject(400, self.save, meta(), path=path)
        for raw in [b'', b'bad\n', b'\xff\n', meta()[:-1], meta()+b'\n', meta()+b'[]\n',
                    meta()+b'{"type":"event_msg","type":"event_msg","payload":{},"timestamp":"x"}\n',
                    meta()+b'{"timestamp":"x","type":"event_msg"}\n', meta()+meta(),
                    meta(id=str(uuid4())),meta(history_base={'end_ordinal_exclusive': 2}),
                    meta()+record('not_native',{}),message('first')]:
            self.reject(400, self.save, raw)
        self.reject(400, self.call, 'history-save', path=PATH, expected=None, data='broken')
        self.reject(400, self.call, 'history-read', path=PATH, expected=None)
        self.reject(400, self.call, 'history-delete', path=PATH, expected=None)
        self.reject(400, self.call, 'history-list', subject=self.b)
        self.reject(400, self.call, 'arbitrary')
        self.assertEqual(self.call('history-list'), {'entries': []})

    def test_limits_and_integrity(self):
        base = meta()
        with patch.object(hs,'MAX_BYTES',len(base)-1):
            self.reject(413, self.save, base)
        self.save(base)
        with patch.object(hs,'MAX_ACCOUNT_BYTES',len(base)):
            self.reject(507, self.save, base+message('x'),digest(base))
        with patch.object(hs,'MAX_ROLLOUTS',1):
            self.reject(507, self.save, base, path=PATH[:-6]+'_'+str(uuid4())+'.jsonl')
        self.check_read(base)
        with self.store.transaction() as db:
            db.execute('UPDATE webos_qcodex.record SET line=%s WHERE owner=%s', (message('broken'),self.a))
        self.assertEqual(len(self.call('history-list')['entries']),1)
        self.reject(503, self.call, 'history-read',path=PATH,expected=digest(base))

    def test_database_failure_is_sanitized(self):
        fake = 'unregistered-test-marker'
        self.assertNotIn(fake, self.reject(503, self.save, meta(), user=fake))
        self.assertEqual(self.call('history-list',fake),{'entries':[]})

    def test_restricted_runtime_grants_and_metadata_only_list(self):
        with self.store.transaction() as db:
            db.execute("CREATE ROLE history_fixture NOLOGIN")
            db.execute("GRANT USAGE ON SCHEMA webos_qcodex TO history_fixture")
            db.execute("GRANT SELECT, INSERT, DELETE ON webos_qcodex.thread TO history_fixture")
            db.execute("GRANT UPDATE (native_name, name_version) ON webos_qcodex.thread TO history_fixture")
            db.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON webos_qcodex.rollout TO history_fixture")
            db.execute("GRANT SELECT, INSERT ON webos_qcodex.record TO history_fixture")
            db.execute("GRANT SELECT, INSERT, UPDATE ON webos_qcodex.goal_revision TO history_fixture")
            db.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON webos_qcodex.goal TO history_fixture")

        class RestrictedStore(Store):
            @contextmanager
            def transaction(self):
                with super().transaction() as db:
                    db.execute("SET LOCAL ROLE history_fixture")
                    yield db

        self.history = hs.HistoryStore(RestrictedStore(self.store.service))
        prev = self.save(meta())
        raw = meta() + message('metadata-only listing')
        current = self.save(raw, prev)
        self.check_read(raw)
        with self.store.transaction() as db:
            db.execute('REVOKE SELECT ON webos_qcodex.record FROM history_fixture')
        self.assertEqual(self.call('history-list')['entries'][0]['sha256'],current)
        self.reject(503,self.call,'history-read', path=PATH,expected=current)
        self.rename(self.entry(), 'Native name')
        self.assertEqual(self.entry()['title'], 'Native name')
        self.delete(self.entry())

    @unittest.skipUnless(os.getenv('QCODEX_TEST_LARGE'), 'optional 64 MiB integration check')
    def test_full_size_roundtrip(self):
        unit = message('X' * (1024 * 1024 - len(message(''))))
        raw = meta() + unit*63 + message('Y'*(1024 * 1024-len(meta())-len(message(''))))
        self.assertEqual(len(raw),hs.MAX_BYTES)
        sha = self.save(raw)
        self.assertEqual(sha,digest(raw))
        reply=self.call('history-read',path=PATH,expected=sha)
        self.assertEqual(digest(base64.b64decode(reply['data'])),sha)
        del reply
        self.reject(413,self.save,raw+b'\n',sha)

    @unittest.skipUnless(os.getenv('QCODEX_TEST_FIXTURES'), 'optional synthetic fork fixtures')
    def test_fork_fixtures(self):
        root=Path(os.environ['QCODEX_TEST_FIXTURES'])
        files=sorted(root.rglob('*.jsonl'))
        self.assertGreaterEqual(len(files),3)
        for f in files:
            path='/'+f.relative_to(root).as_posix()
            raw=f.read_bytes()
            self.save(raw,path=path)
            self.check_read(raw,path)
        self.assertEqual(len(self.call('history-list')['entries']),len(files))


if __name__ == '__main__':
    unittest.main()
