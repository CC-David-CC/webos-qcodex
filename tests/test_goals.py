"""No provider or live database. See test_history_store.private_store."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
import threading
import unittest
from uuid import uuid4

from test_history_store import PATH, THREAD, b64, digest, hs, message, meta, private_store, record


def uid():
    return str(uuid4())


def snapshot(**changes):
    return dict(threadId=THREAD, goalId=uid(), objective='Résumé 👩🏾‍💻\nTest the orchard.',
                status='paused', tokenBudget='9223372036854775807', tokensUsed='9007199254740993',
                timeUsedSeconds='518', createdAtMs='1797789299453', updatedAtMs='1797789309453') | changes


def marker():
    return record('response_item', dict(type='message', role='user', content=[],
        internal_chat_message_metadata_passthrough={'content_item_kinds': ['user.goal']}))


class GoalStore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = cls.enterClassContext(private_store())
        cls.history = hs.HistoryStore(cls.store)

    def setUp(self):
        self.a, self.b = uid(), uid()
        with self.store.transaction() as db:
            db.execute("INSERT INTO webos_identity.account VALUES (%s), (%s)", (self.a, self.b))
        self.goal = snapshot()
        self.raw = meta() + message('Synthetic question')
        self.saved = self.create()

    def request(self, action, user=None, **fields):
        return self.history.dispatch(user or self.a, 'history-' + action, dict({'run':'run-1'}, **fields))

    def create(self, path=PATH, user=None):
        saved = self.request('save', user, path=path, expected=None, data=b64(self.raw))
        return dict(path=path, expected=saved['sha256'], nameVersion=saved['nameVersion'], goalVersion=None)

    def write(self, saved, goal, **kw):
        reply = self.request('goal', **(dict(saved, mutation=uid(), goal=goal) | kw))
        self.assertEqual(reply['sha256'], saved['expected'])
        self.assertEqual(reply['nameVersion'], saved['nameVersion'])
        self.assertNotEqual(reply['goalVersion'], saved['goalVersion'])
        return saved | {'goalVersion':reply['goalVersion']}

    def read(self, saved):
        result = self.request('read', **saved)
        self.assertEqual(result['sha256'], saved['expected'])
        self.assertEqual(result.get('goalVersion'), saved['goalVersion'])
        return result

    def reject(self, action, code=409, **fields):
        with self.assertRaises(hs.HistoryError) as error:
            self.request(action, **fields)
        self.assertEqual(error.exception.status, code)
        self.assertNotIn('orchard', str(error.exception))

    def test_all_native_statuses_and_exact_usage_on_restart(self):
        saved = self.saved
        for status in ['active','paused','blocked','usage_limited','budget_limited','complete']:
            value = self.goal | {'status':status}
            saved = self.write(saved, value)
            self.history = hs.HistoryStore(self.store)
            result = self.read(saved)
            self.assertEqual(result['goal'], value)
            self.assertEqual(result['data'], b64(self.raw))
            item, = self.request('list')['entries']
            self.assertEqual(item.pop('goalVersion'), saved['goalVersion'])
            self.assertNotIn('goal', item)
            self.assertNotIn('orchard', repr(item))

    def test_lost_ack_concurrent_aba_clear_and_replacement(self):
        fields = dict(self.saved, mutation=uid(), goal=self.goal)
        first = self.request('goal', **fields)
        self.assertEqual(first, self.request('goal', **fields))
        self.reject('goal', **(fields | {'run':'other'}))
        self.reject('goal', **(fields | {'goal':None}))
        saved = self.saved | {'goalVersion':first['goalVersion']}
        changed = self.write(saved, self.goal | {'objective':'new', 'tokenBudget':None})
        again = self.write(changed, self.goal)
        self.assertNotEqual(saved, again)
        self.reject('goal', **fields)
        self.reject('goal', **saved, goal=None, mutation=uid())
        self.reject('read', **saved)
        self.reject('delete', **saved)
        self.reject('save', **saved, data=b64(self.raw + message('stale')))
        cleared = self.write(again, None)
        self.assertIsNone(self.read(cleared)['goal'])
        self.reject('read', **again)
        other = snapshot(tokensUsed='0', timeUsedSeconds='0', tokenBudget=None)
        last = self.write(cleared, other)
        self.assertEqual(self.read(last)['goal'], other)
        self.assertEqual(self.read(self.write(last, other))['goal'], other)

    def test_no_interpretation_of_former_events_or_prose(self):
        raw = self.raw + marker() + record('event_msg',dict(type='thread_goal_updated',
                    threadId=THREAD, goal=self.goal)) + message('/goal resume') + marker()
        self.request('save', **self.saved, data=b64(raw))
        legacy = self.request('read', path=PATH, expected=digest(raw))
        self.assertEqual(set(legacy), {'data','sha256','nameVersion'})
        self.assertEqual(legacy['data'], b64(raw))
        # A canonical clear, or a completion without an event, wins.
        current = self.saved | {'expected':digest(raw)}
        complete = self.goal | {'status':'complete'}
        current = self.write(current, complete)
        self.assertEqual(self.read(current)['goal'], complete)
        self.assertIsNone(self.read(self.write(current, None))['goal'])

    def test_marker_then_interruption_and_repair(self):
        current = self.write(self.saved, self.goal)
        raw = self.raw + message('This is only prose, e.g. /goal clear')
        self.request('save', **current, data=b64(raw))
        current['expected'] = digest(raw)
        self.assertEqual(self.read(current)['goal'], self.goal)
        for part in (marker(), message('More'), record('event_msg', dict(type='thread_goal_updated',goal=self.goal))):
            raw += part
            self.request('save', **current, data=b64(raw))
            current['expected'] = digest(raw)
            result = self.read(current)
            self.assertTrue(result['goalPending'])
            self.assertNotIn('goal', result)
        self.assertIsNone(self.read(self.write(current, None))['goal'])

    def test_wrong_owner_thread_rollout_and_recreated_path(self):
        others = self.create(user=self.b)
        sibling = self.create(path=PATH.replace('.jsonl','_' + uid() + '.jsonl'))
        saved = self.write(self.saved, self.goal)
        self.reject('read', user=self.b, **saved)
        self.reject('read', **(saved | {'path':sibling['path']}))
        self.reject('goal', user=self.b, **saved, mutation=uid(), goal=None)
        self.reject('goal', **(saved | {'path':PATH.replace(THREAD,uid() + '_' + THREAD)}),
                    mutation=uid(), goal=None)
        self.reject('goal', 400, **saved, mutation=uid(), goal=self.goal | {'threadId':uid()})
        self.assertNotIn('goal', self.request('read',user=self.b,**others))
        self.assertNotIn('goal', self.read(sibling))
        self.request('delete', **saved)
        fresh = self.create()
        self.assertNotEqual(fresh['nameVersion'], saved['nameVersion'])
        self.reject('goal', **self.saved, mutation=uid(), goal=self.goal)
        self.reject('save', **self.saved, data=b64(self.raw + message('replay')))
        self.reject('goal', **saved, mutation=uid(), goal=self.goal)
        self.assertNotIn('goal', self.read(fresh))
        with self.store.transaction() as db:
            for table in ('goal', 'goal_revision'):
                self.assertFalse(db.execute("SELECT 1 FROM webos_qcodex." + table + " WHERE owner=%s",
                                           (self.a,)).fetchone())

    def test_old_client_cannot_modify_protected_rollout_and_rename_invalidates_generation(self):
        saved = self.write(self.saved, self.goal)
        legacy = dict(path=PATH,expected=digest(self.raw))
        self.reject('save', **legacy, data=b64(self.raw + message('stale')))
        self.reject('delete', **legacy, nameVersion=saved['nameVersion'])
        self.reject('read', **legacy)
        named = self.request('name', **legacy, name='Changed', nameVersion=saved['nameVersion'])
        self.reject('goal', **saved, mutation=uid(), goal=None)
        self.assertEqual(self.read(saved | {'nameVersion':named['nameVersion']})['goal'], self.goal)

    def test_simultaneous_resume_one_winner(self):
        saved = self.write(self.saved, self.goal)
        barrier = threading.Barrier(2)
        def start(i):
            barrier.wait(timeout=5)
            try:
                return self.write(saved, self.goal | {'status':'active'}, run='run-'+str(i))
            except hs.HistoryError as error:
                return error.status
        with ThreadPoolExecutor(max_workers=2) as pool:
            result = list(pool.map(start, [1,2]))
        self.assertEqual(result.count(409), 1)
        winner, = [row for row in result if row != 409]
        self.assertEqual(self.read(winner)['goal']['status'], 'active')

    def test_regression_rolls_back_the_whole_transaction(self):
        saved = self.write(self.saved, self.goal)
        before = self.request('list')
        for key in ('tokensUsed','timeUsedSeconds','createdAtMs'):
            self.reject('goal', **saved, mutation=uid(), goal=self.goal | {key:'0'})
            self.assertEqual(self.read(saved)['goal'], self.goal)
            self.assertEqual(self.request('list'), before)

    def test_shape_and_sqlite_bounds(self):
        for changes in (dict(objective=' '), dict(objective='x'*4001), dict(objective='\x00'),
                        dict(objective='\ud800'), dict(goalId='wrong'), dict(tokenBudget='0'),
                        dict(tokensUsed=1), dict(tokensUsed=True), dict(updatedAtMs='-1'),
                        dict(tokensUsed='01'), dict(tokensUsed=str(2**63)), dict(status='running'),
                        dict(grants=[]), dict(choices=[]), dict(permissions={}), dict(status=[])):
            self.reject('goal', 400, **self.saved, goal=self.goal | changes, mutation=uid())
        for change in (dict(mutation='bad'),dict(goalVersion=1),dict(nameVersion='old'),dict(owner=self.b)):
            self.reject('goal', 400, **(dict(self.saved, goal=self.goal, mutation=uid()) | change))
        self.assertNotIn('goal', self.read(self.saved))
        long = self.goal | {'objective':'🌏'*4000}
        self.assertEqual(self.read(self.write(self.saved, long))['goal'], long)

    def test_account_removal_cascades(self):
        self.write(self.saved, self.goal)
        with self.store.transaction() as db:
            db.execute('DELETE FROM webos_identity.account WHERE subject=%s', (self.a,))
            self.assertFalse(db.execute('SELECT 1 FROM webos_qcodex.goal_revision WHERE owner=%s',
                                        (self.a,)).fetchone())
            self.assertFalse(db.execute('SELECT 1 FROM webos_qcodex.goal WHERE owner=%s',
                                        (self.a,)).fetchone())


class GoalUpgrade(unittest.TestCase):
    def test_actual_existing_install_upgrade_and_transaction_rollback(self):
        # Use a second disposable server. Keep its real old rollout rows.
        root = Path(hs.__file__).parent
        sql = (root / 'upgrade-goals.sql').read_text()
        block = (root / 'schema.sql').read_text().split('-- A revision without',1)[1]
        self.assertIn('-- A revision without' + block, sql)
        psql = Path(os.environ['PG_BIN']) / 'psql'
        with private_store() as store:
            owner = uid()
            with store.transaction() as db:
                db.execute('DROP TABLE webos_qcodex.goal, webos_qcodex.goal_revision')
                db.execute("CREATE ROLE goal_fixture NOLOGIN")
                db.execute('INSERT INTO webos_identity.account VALUES (%s)', (owner,))
                db.execute("INSERT INTO webos_qcodex.thread(owner,thread_id) VALUES (%s,%s)", (owner,THREAD))
            command = [psql, '-X', '-q', 'service=history_test',
                       '-v', 'ON_ERROR_STOP=1', '-f', root / 'upgrade-goals.sql']
            fail = subprocess.run([*command, '-v','runtime=absent_role'], capture_output=True)
            self.assertNotEqual(fail.returncode, 0)
            with store.transaction() as db:
                self.assertIsNone(db.execute("SELECT to_regclass('webos_qcodex.goal_revision') AS r").fetchone()['r'])
            subprocess.run([*command, '-v','runtime=goal_fixture'], check=True)
            with store.transaction() as db:
                self.assertEqual(db.execute('SELECT owner FROM webos_qcodex.thread').fetchone()['owner'], owner)
                self.assertTrue(db.execute("""SELECT has_table_privilege('goal_fixture',
                    'webos_qcodex.goal','INSERT') AS ok""").fetchone()['ok'])
                self.assertFalse(db.execute("""SELECT has_table_privilege('goal_fixture',
                    'webos_qcodex.goal_revision','DELETE') AS ok""").fetchone()['ok'])
