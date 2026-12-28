"""No network or account database. Run with the standard broker fixtures."""
from copy import deepcopy
import json
from pathlib import Path
import secrets
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from aiohttp import web
from webos_qcodex import Qcodex, MODEL, _client_tool
from webos_qcodex.openviking import AccountMemory, configured_memory, NAMES


class SignedMemory(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.active = True
        self.a, self.b = [SimpleNamespace(kind='registered',sub=s,sid=str(uuid4()),deadline=time.time()+90)
                          for s in ('alpha','beta')]
        self.memory = AccountMemory(secrets.token_hex(32),secrets.token_bytes(32),
                                    'test',Path(tmp.name).resolve()/'locks')
        self.broker = Qcodex(lambda *_:self.active, 'https://test.invalid',None,
                             secrets.token_bytes(32),memory=self.memory)
        self.started = self.request(self.a,'start',model=MODEL)
        self.run = self.started['run']

    def request(self, who, op, **fields):
        return self.broker.dispatch(who,dict(resource='qcodex',operation=op,**fields))

    def packet(self):
        return dict(run=self.run,action='op_'+uuid4().hex,tool='find',arguments={'query':'moon'})

    def test_disabled_and_incomplete_configuration(self):
        with patch.dict('os.environ',{},clear=True):
            self.assertIsNone(configured_memory())
        with patch.dict('os.environ',{'WEBOS_QCODEX_MEMORY':'1'},clear=True):
            with self.assertRaises(KeyError):
                configured_memory()
        self.broker.memory = None
        run = self.request(self.a,'start',model=MODEL)
        self.assertNotIn('openviking',run)
        with self.assertRaises(web.HTTPForbidden):
            self.request(self.a,'openviking',**self.packet())

    def test_menu_is_exact_and_has_no_keys(self):
        descriptor = self.started['openviking']
        self.assertEqual({t['name'] for t in descriptor['tools']},NAMES)
        self.assertNotIn(self.memory._key,json.dumps(descriptor))
        group = dict(type='namespace',name='mcp__openviking',tools=[
            dict(type='function',name=t['name'],parameters=t['inputSchema'])
            for t in descriptor['tools']])
        self.assertTrue(_client_tool(group))
        incomplete = deepcopy(group)
        incomplete['tools'].pop()
        self.assertFalse(_client_tool(incomplete))
        group['tools'][0]['name']='invoke_mcp_tool'
        self.assertFalse(_client_tool(group))

    def test_bound_to_subject_and_login(self):
        with patch.object(self.memory,'call') as backend:
            for other in (self.b,SimpleNamespace(**{**vars(self.a),'sid':str(uuid4())}),
                          SimpleNamespace(**{**vars(self.a),'kind':'guest'}),
                          SimpleNamespace(**{**vars(self.a),'deadline':time.time()-1})):
                with self.assertRaises(web.HTTPForbidden):
                    self.request(other,'openviking',**self.packet())
            self.request(self.a,'stop',run=self.run)
            with self.assertRaises(web.HTTPForbidden):
                self.request(self.a,'openviking',**self.packet())
            backend.assert_not_called()

    def test_no_replay_spoof_or_unsupported_action(self):
        with patch.object(self.memory,'call',return_value={'isError':False}) as backend:
            data=self.packet()
            for overrides in (dict(owner='beta'),dict(tool='add_resource'),dict(action=7),
                              dict(arguments=[]),dict(action='op_bad')):
                with self.assertRaises(web.HTTPBadRequest):
                    self.request(self.a,'openviking',**{**data,**overrides})
            self.assertEqual(self.request(self.a,'openviking',**data)['action'],data['action'])
            with self.assertRaises(web.HTTPConflict):
                self.request(self.a,'openviking',**data)
            self.assertEqual(backend.call_count,1)
            self.assertEqual(backend.call_args.args[0],self.a.sub)
            self.assertFalse(self.broker.sessions[self.run].calls)
            self.assertFalse(self.broker.tickets)

    def test_revoked_in_flight(self):
        def revoke(owner,valid,name,args):
            self.assertTrue(valid())
            self.active=False
            self.assertFalse(valid())
            return {'content':[{'type':'text','text':'private fixture'}]}
        with patch.object(self.memory,'call',side_effect=revoke):
            with self.assertRaises(web.HTTPForbidden) as err:
                self.request(self.a,'openviking',**self.packet())
            self.assertNotIn('private fixture',str(err.exception))

    def test_separate_subjects_and_no_network_on_invalid_requests(self):
        a,b,c = [self.memory.for_user(user,lambda:True) for user in ('alpha','beta','alpha')]
        self.assertEqual(a.lock,c.lock)
        self.assertNotEqual(a.lock,b.lock)
        self.assertNotIn('alpha',str(a.lock))
        with patch.object(a,'request') as network:
            for name,args in [('read',dict(uri='../etc/passwd')),('find',dict(query='moon',target_uri='other')),
                              ('write',dict(uri='test.md',content='x'*361)),
                              ('forget',dict(uri='a.md',recursive=True,version=1)),('set_acl',{})]:
                self.assertTrue(a.call(name,args)['isError'])
            network.assert_not_called()
