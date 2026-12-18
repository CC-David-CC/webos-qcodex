"""Local loopback and stdio transport tests. No native CLI, credentials, or remote API."""
import base64
import contextlib
import http.client
import json
from pathlib import Path
import runpy
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from uuid import uuid4


module = runpy.run_path(str(Path(__file__).with_name('qcodex')))
globals_ = module['main'].__globals__
request = dict(input=[dict(role='user', content='Hello')], stream=True, store=False, model=module['MODEL'])


class Transport(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.raw = [dict(status=200), dict(data=base64.b64encode(b'data: hello\n\n').decode())]

    def send(self, body=None, path='/v1/responses', headers=None, method='POST'):
        def mock_frames(client, packet):
            self.calls.append(packet)
            yield from self.raw
        with patch.dict(globals_, frames=mock_frames), module['LocalServer'](('127.0.0.1', 0), module['Handler']) as server:
            server.timeout = 3
            t = threading.Thread(target=server.handle_request)
            t.start()
            h={'Content-Type':'application/json', 'Authorization':'Bearer '+module['PLACEHOLDER']}
            h.update(headers or {})
            if not isinstance(body, bytes):
                body = json.dumps(request if body is None else body).encode()
            with contextlib.closing(http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)) as client:
                client.request(method,path,body,h)
                reply = client.getresponse()
                result = reply.status, reply.read()
            t.join(timeout=3)
            self.assertFalse(t.is_alive())
            return result

    def test_native(self):
        turn, thread = str(uuid4()), str(uuid4())
        meta={'x-codex-turn-metadata':json.dumps({'session_id':'not-for-host','turn_id':turn})}
        body = dict(request,client_metadata=meta,prompt_cache_key='private',input=[{'content':'café\né'}])
        status, data = self.send(body,headers={'thread-id':thread,'Session-Id':'not-for-host'})
        self.assertEqual((status,data),(200,b'data: hello\n\n'))
        line, = self.calls
        self.assertEqual(line.count(b'\n'),1)
        for private in [b'private',b'not-for-host',b'placeholder']:
            self.assertNotIn(private,line)
        envelope = json.loads(line)
        self.assertEqual(envelope['turn'],turn)
        self.assertEqual(envelope['thread'],thread)
        self.assertEqual(envelope['body']['input'],body['input'])

    def test_reject(self):
        for path in ['/v1/models','/v1/responses?foo','//v1/responses','/v1/goal-usage','https://invalid.test/v1/responses']:
            self.assertEqual(self.send(path=path)[0],403)
        self.assertEqual(self.send(method='GET')[0],501)
        for h in ['Host','Authorization','Origin','Content-Type','Cookie','Transfer-Encoding','Content-Encoding','Expect']:
            self.assertEqual(self.send(headers={h:'denied'})[0],403)
        for body in [dict(request,stream=False),dict(request,store=0),dict(request,model='other'),
                     dict(request,url='https://invalid.test/'),b'{}',b'{"x":1,"x":2}', b'\xff']:
            self.assertEqual(self.send(body)[0],400)
        self.assertFalse(self.calls)

    def test_limits_include_the_wire_envelope(self):
        self.assertEqual(module['MAX_REQUEST'],128 << 20)
        self.assertEqual(module['MAX_RESPONSE'],32 << 20)
        body = dict(request,input=['a'*(2 << 20)])
        self.assertEqual(self.send(body)[0],200)
        size = len(self.calls.pop())
        with patch.dict(globals_,MAX_REQUEST=size):
            self.assertEqual(self.send(body)[0],200)
            self.assertEqual(len(self.calls.pop()),size)
        with patch.dict(globals_,MAX_REQUEST=size-1):
            self.assertEqual(self.send(body)[0],413)
        self.assertFalse(self.calls)

    def test_headers_and_limits(self):
        self.raw=[{'status':402},{'data':base64.b64encode(b'{}').decode()}]
        self.assertEqual(self.send(),(402,b'{}'))
        for raw in [[],[dict(status=302)],[dict(status=True)],[dict(status=200,headers={})]]:
            self.raw=raw
            self.assertEqual(self.send()[0],502)
        self.raw=[dict(status=200),dict(data=base64.b64encode(b'z'*8193).decode())]
        self.assertEqual(self.send(),(200,b''))
        with patch.dict(globals_,MAX_RESPONSE=5):
            self.raw=[dict(status=200),dict(data='YWFh'),dict(data='YWFh')]
            self.assertEqual(self.send(),(200,b'aaa'))

    def test_no_host_execution(self):
        self.assertFalse(module['guest_ready']())
        with patch('subprocess.Popen') as proc:
            self.assertEqual(module['main']([]),1)
            self.assertEqual(module['main'](['-c','ignored']),2)
            proc.assert_not_called()

    def test_resume_cli(self):
        for options in [[], ["--last"], ["--all"], ["--last", "--all"],
                        ["019ff1a2-b3c4-7d5e-8f60-112233445566"]]:
            self.assertTrue(module["resume_options"](["resume", *options]))
        for args in [["-c"], ["resume", "--last", "--last"], ["resume", "-c", "model=other"],
                     ["resume", ""], ["resume", "--remote"], ["--last"]]:
            self.assertFalse(module["resume_options"](args))

    def test_resume_only_opens_one_conversation(self):
        rows = [dict(id=str(module["uuid4"]()), title="Practice " + str(i),
                     updated="2026-12-17T13:12:11Z", cwd=str(Path.cwd())) for i in range(3)]
        rows[0]["cwd"] = "/Somewhere/else"
        rows[1]["title"] = "New\nline\x1b[31m"
        for args, pick, number in [(["resume"], "2", 2), (["resume", "--last"], None, 1),
                                   (["resume", "--all"], "1", 0)]:
            calls = []
            def mounted(*cmd):
                calls.append(cmd)
                if cmd == ("list",):
                    return rows
                return {"selected":cmd[1], "name":None}
            with patch.dict(globals_, history=mounted), patch("builtins.input",return_value=pick):
                chosen=module["pick_resume"](args)
            self.assertEqual(chosen,(["resume",rows[number]["id"]], None))
            self.assertEqual(calls,[("list",),("select",rows[number]["id"])])
        self.assertEqual(module["label"](rows[1]["title"],90), "New line [31m")


class NativeTitles(unittest.TestCase):
    endpoint = r"""
import json, os, sys, time
from pathlib import Path
root = Path(os.environ['HOME'])
mode = os.environ['MODE']
assert sys.argv[1:] == ['app-server','--stdio']
def request():
    line = sys.stdin.buffer.readline()
    data = json.loads(line)
    with (root / 'rpc.log').open('ab') as f:
        f.write(line)
    return data
assert request()['method'] == 'initialize'
if mode == 'timeout':
    time.sleep(5)
if mode == 'eof':
    sys.exit(0)
if mode == 'bad':
    print('{"id": 1, "id": 1, "result": {}}', flush=True)
    sys.exit(0)
print('{"id": 1, "result": {}}', flush=True)
assert request()['method'] == 'initialized'
msg = request()
assert msg['method'] == 'thread/name/set'
if mode == 'reject':
    print('{"id": 2, "error": {"code": -32602}}', flush=True)
    sys.exit(0)
record = dict(id=msg['params']['threadId'], thread_name=msg['params']['name'], updated_at='2026-12-17T20:00:00Z')
with (root / 'session_index.jsonl').open('a', encoding='utf-8') as f:
    f.write(json.dumps(record) + '\n')
print('{"method": "thread/name/updated", "params": {}}', flush=True)
print('{"id": 2, "res', end='', flush=True)
print('ult": {}}', flush=True)
assert not sys.stdin.read()
"""

    def restore(self, name, mode='ok', timeout=2):
        command = [sys.executable, '-c', self.endpoint, '--no-daemon', '--yolo', 'resume', self.thread]
        with patch.dict(globals_, BINARY=sys.executable):
            module['restore_name'](self.thread, name, command, {'HOME':str(self.home), 'MODE':mode}, timeout)

    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.path = self.home / 'session_index.jsonl'
        self.thread = str(uuid4())
        self.calls = []
        self.sent = threading.Event()
        self.enterContext(patch.dict(globals_, HOME=self.home, history=self.history))

    def history(self, *args, data=None):
        self.assertEqual(args, ('name', self.thread))
        self.assertTrue(data.endswith(b'\n'))
        self.calls.append(json.loads(data))
        self.sent.set()
        return {'saved':self.thread}

    def line(self, name):
        record = dict(id=self.thread, thread_name=name, updated_at='2026-12-17T22:40:52Z')
        return json.dumps(record, ensure_ascii=False).encode() + b'\n'

    def test_restores_only_selected_native_name_before_start_without_resending(self):
        rows = [dict(id=str(uuid4()), title='Ordinary preview', updated='2026-12-17T22:40:52Z',
                     cwd=str(Path.cwd())) for _ in range(20)]
        self.thread = rows[4]['id']
        def select(*args):
            if args == ('list',):
                return rows
            self.assertEqual(args, ('select', self.thread))
            return {'selected':self.thread, 'name':'Plan the café ☕'}
        with patch.dict(globals_, history=select):
            args, name = module['pick_resume'](['resume',self.thread])
        self.assertEqual(args, ['resume',self.thread])
        self.assertEqual(name, 'Plan the café ☕')
        self.restore(name)
        requests = [json.loads(line) for line in (self.home/'rpc.log').read_bytes().splitlines()]
        self.assertEqual([r['method'] for r in requests], ['initialize', 'initialized', 'thread/name/set'])
        self.assertEqual(requests[-1]['params'], {'threadId':self.thread, 'name':name})
        line, = self.path.read_bytes().splitlines()
        record = json.loads(line)
        self.assertEqual(set(record), {'id','thread_name','updated_at'})
        self.assertEqual(record['id'], self.thread)
        self.assertEqual(record['thread_name'], 'Plan the café ☕')
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        tracker = module['NameSync']()
        tracker.poll()
        self.assertEqual(self.calls, [])

    def test_no_metadata_work_for_unnamed_or_invalid_title(self):
        self.restore(None)
        for name in ('', 'a'*121, '\033[31mRed', 'New\nLine', ' spaced ', 42):
            with self.assertRaises(ValueError):
                self.restore(name)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_metadata_handoff_stops_on_error_or_timeout(self):
        for mode in ('reject', 'eof', 'bad'):
            with self.assertRaises(ValueError):
                self.restore('Garden', mode)
        with self.assertRaises(TimeoutError):
            self.restore('Garden', 'timeout', .25)
        self.assertEqual(self.path.read_bytes(), b'')
        self.assertFalse(self.calls)

    def test_watch_generated_title_before_exit_and_drain_manual_rename(self):
        tracker = module['NameSync']()
        tracker.worker.start()
        try:
            self.path.write_bytes(self.line('Generated'))
            self.assertTrue(self.sent.wait(3))
            with self.path.open('ab') as f:
                f.write(self.line('Manual 🍎'))
        finally:
            tracker.close()
        self.assertFalse(tracker.error)
        self.assertEqual(self.calls, ['Generated', 'Manual 🍎'])
        self.assertFalse(tracker.worker.is_alive())

    def test_split_utf8_stale_existing_index_clear_and_no_poll_duplicates(self):
        self.path.write_bytes(self.line('From an earlier run'))
        tracker = module['NameSync']()
        line = self.line('Résumé')
        pos = line.index('é'.encode()) + 1
        with self.path.open('ab', buffering=0) as f:
            f.write(line[:pos])
            tracker.poll()
            self.assertFalse(self.calls)
            f.write(line[pos:])
            tracker.poll()
            tracker.poll()
            self.assertEqual(self.calls, ['Résumé'])
            f.write(self.line('Prior') + self.line('Current'))
            tracker.poll()
            f.write(self.line(''))
            tracker.poll()
        self.assertEqual(self.calls, ['Résumé','Current',None])
        other = self.home / 'session-index-temporary'
        other.write_bytes(self.line('Historical entry from a rewrite'))
        other.replace(self.path)
        tracker.poll()
        self.assertEqual(self.calls, ['Résumé','Current',None])

    def test_no_access_to_linked_files_or_unrelated_index_contents(self):
        other = self.home / 'unrelated'
        other.write_bytes(self.line('Unrelated'))
        self.path.symlink_to(other)
        tracker = module['NameSync']()
        tracker.poll()
        self.assertTrue(tracker.error)
        with self.assertRaises(OSError):
            self.restore('Do not persist')
        self.assertEqual(other.read_bytes(), self.line('Unrelated'))
        self.path.unlink()
        tracker = module['NameSync']()
        broken = dict(id=self.thread, thread_name='Private', updated_at='2026', extra='unexpected')
        self.path.write_bytes(json.dumps(broken).encode()+b'\n')
        tracker.poll()
        self.assertTrue(tracker.error)
        self.assertEqual(self.calls, [])


if __name__=='__main__':
    unittest.main()
