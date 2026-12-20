"""The real generated Python profile with a synthetic private native store."""
from contextlib import closing, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import runpy
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from test_model_profile import ROOT, THREAD, QWEN, profile


class GoalProfile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.script = profile(QWEN)[0]

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.guest = guest = runpy.run_path(str(ROOT / 'guest/qcodex'))['main'].__globals__
        self.ns = ns = {}
        guest.update(HOME=self.home)
        exec('def entry(args): return 0', guest)
        with patch.object(runpy, 'run_path', return_value={'main': guest['entry']}), \
                patch.object(sys, 'argv', ['qcodex']), patch.dict(os.environ, WEBOS_QCODEX_WARM=''):
            with self.assertRaises(SystemExit) as result:
                exec(self.script, ns)
        self.assertEqual(result.exception.code, 0)
        self.path = self.home / ns['goal_file']
        self.ticket = str(uuid4())
        self.value = dict(threadId=THREAD, goalId=str(uuid4()), objective='Count the pears 🍐',
                          status='paused', tokenBudget='9223372036854775807', tokensUsed='8',
                          timeUsedSeconds='10', createdAtMs='100', updatedAtMs='101')
        self.calls = []
        self.responses = []
        def history(action, thread, data=None):
            self.calls.append((action, thread, data))
            if action == 'goal-open':
                return dict(ticket=self.ticket, goal=self.value, unavailable=None)
            self.assertEqual(action, 'goal-write')
            reply = self.responses.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return reply
        guest['history'] = history
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('CREATE TABLE _sqlx_migrations(version,success,checksum)')
            db.executemany('INSERT INTO _sqlx_migrations VALUES(?,?,?)',
                           [(i, ok, bytes.fromhex(h)) for i, ok, h in ns['goal_migrations']])
            db.execute('CREATE TABLE thread_goals(' + ','.join(ns['goal_columns']) + ')')
            db.execute('CREATE TABLE thread_goal_continuation_deferrals(thread_id)')

    def init(self):
        argv = ['qcodex', 'resume', THREAD]
        with redirect_stdout(StringIO()):
            instance = self.ns['Goals'](THREAD, argv)
        return instance, argv

    def test_native_quiet_resume_has_no_action_on_enter(self):
        for status in self.ns['goal_statuses']:
            with self.subTest(status=status):
                self.value['status'] = status
                goals, argv = self.init()
                actual = 'paused' if status == 'active' else status
                self.assertEqual(goals.saved, dict(self.value, status=actual))
                self.assertEqual(argv[:3], ['qcodex', 'resume', THREAD])
                self.assertEqual(argv[3:], [''] if actual in ('paused','blocked','usage_limited') else [])
                self.assertEqual(self.value['status'], status)
                with closing(self.ns['goal_db']()) as db:
                    self.assertEqual(self.ns['goal_read'](db, THREAD), goals.saved)
        self.assertEqual([c[0] for c in self.calls], ['goal-open'] * 6)
        self.value['status'] = 'paused'
        with self.assertRaises(ValueError):
            self.ns['Goals'](THREAD, ['qcodex', 'resume', '--last'])

    def test_new_and_cleared_chats_never_inject_prompts(self):
        argv = ['qcodex']
        self.ns['Goals'](None, argv).sample(force=True)
        self.assertEqual(argv, ['qcodex'])
        self.assertFalse(self.calls)
        self.value = None
        goals, argv = self.init()
        goals.sample(force=True)
        self.assertEqual(argv, ['qcodex', 'resume', THREAD])
        self.assertEqual(self.calls, [('goal-open', THREAD, None)])

    def test_unavailable_store_and_invalid_migrations_are_never_a_clear(self):
        goals, _ = self.init()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE _sqlx_migrations SET success=0")
        with self.assertRaises(ValueError):
            goals.sample(force=True)
        self.path.unlink()
        with self.assertRaises(ValueError):
            goals.sample(force=True)
        self.assertEqual(self.calls, [('goal-open', THREAD, None)])

    def test_changed_row_keeps_identical_retry_until_matching_ack(self):
        goals, _ = self.init()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('DELETE FROM thread_goals')
        ticket = str(uuid4())
        self.responses.extend([OSError(), ValueError(), dict(ticket=ticket)])
        for error in (OSError, ValueError):
            with self.assertRaises(error):
                goals.sample()
            self.assertEqual(goals.saved, self.value)
        goals.sample()
        self.assertEqual(self.calls[1:], [self.calls[1]] * 3)
        self.assertEqual(json.loads(self.calls[1][2]), dict(ticket=self.ticket, goal=None))
        self.assertIsNone(goals.saved)
        self.assertEqual(goals.ticket, ticket)

    def test_user_goal_marker_blocks_provider_until_sqlite_delete(self):
        goals, _ = self.init()
        self.ns.update(envelope=lambda *_: 'model request', goal_sync=goals)
        self.responses.append(dict(ticket=self.ticket, pending=True))
        with self.assertRaisesRegex(ValueError, 'confirm this goal revision'):
            self.guest['envelope'](None, None)
        self.assertEqual(goals.saved, self.value)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('DELETE FROM thread_goals')
        self.responses.append(dict(ticket=str(uuid4())))
        self.assertEqual(self.guest['envelope'](None, None), 'model request')
        self.assertEqual(json.loads(self.calls[-1][2]), dict(ticket=self.ticket, goal=None))
        self.assertIsNone(goals.saved)
