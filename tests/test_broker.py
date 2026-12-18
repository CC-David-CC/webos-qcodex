"""Local-only gateway tests. Both application servers use loopback sockets."""
import asyncio
import hashlib
import json
import secrets
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from webos_qcodex import MODEL, PATH, Qcodex, Billing, decode, identity
from test_history_store import private_store

ORIGIN = 'https://test.invalid'
run_id = lambda: str(uuid4())


def packet():
    return dict(v=1,requestId=run_id(),thread=run_id(),turn=run_id(),
                body=dict(model=MODEL,stream=True,store=False,input=[{'role':'user','content':'Hello'}]))


def enter(broker, owner='alpha', sid='session-one'):
    principal=SimpleNamespace(kind='registered',sub=owner,sid=sid,deadline=time.time()+120)
    def use(op, **fields):
        return broker.dispatch(principal,dict(resource='qcodex',operation=op,**fields))
    return use, use('start',model=MODEL)['run']


class Protocol(unittest.TestCase):
    def test_unspecified_output_uses_a_workable_per_request_default(self):
        data=packet()
        def forwarded(**fields):
            body={**data['body'],**fields}
            raw=json.dumps({**data,'body':body}).encode()
            return json.loads(decode(raw,data['requestId'],attribution=(run_id(),run_id())))
        self.assertEqual(forwarded()['max_output_tokens'],8192)
        for requested in (1,128,16384,32768):
            self.assertEqual(forwarded(max_output_tokens=requested)['max_output_tokens'],requested)
        for invalid in (0,-1,32769,True,None,1.5,'1024'):
            with self.assertRaises(web.HTTPBadRequest):
                forwarded(max_output_tokens=invalid)
        title={'format':{'type':'json_schema','name':'codex_output_schema','strict':True,
               'schema':{'type':'object','properties':{'title':{'type':'string','minLength':1,'maxLength':36}},
                         'required':['title'],'additionalProperties':False}}}
        self.assertEqual(forwarded(text=title)['max_output_tokens'],512)
        self.assertEqual(forwarded(text=title,max_output_tokens=200)['max_output_tokens'],200)
        title['format']['schema']['properties']['extra']={'type':'string'}
        self.assertEqual(forwarded(text=title)['max_output_tokens'],8192)
        self.assertEqual(forwarded(text={'format':{'type':'text'}})['max_output_tokens'],8192)

    def test_builtin_namespaces_are_local_functions_only(self):
        data=packet()
        def check(*tools):
            data['body']['tools']=list(tools)
            return json.loads(decode(json.dumps(data).encode(),data['requestId']))
        fn=dict(type='function',name='list_threads',parameters=dict(type='object'))
        group=dict(type='namespace',name='mcp__codex_tui',tools=[fn])
        self.assertEqual(check(group)['tools'],[group])
        self.assertEqual(len(check(dict(group,name='multi_agent_v1'),fn)['tools']),2)
        for bad in (dict(group,name='remote'),dict(group,tools=[group]),
                    dict(group,tools=[{'type':'web_search'}]),dict(group,server_url='invalid'),
                    dict(group,tools=[]),dict(type='local_shell')):
            with self.assertRaises(web.HTTPBadRequest):
                check(bad)

    def test_reject_injected_fields_or_external_content(self):
        original=packet()
        call=original['requestId']
        raw=json.dumps(original).encode()
        self.assertEqual(json.loads(decode(raw,call)),original['body'])
        with self.assertRaises(web.HTTPBadRequest):
            decode(raw,run_id())
        with self.assertRaises(web.HTTPBadRequest):
            decode(raw[:-1]+b',"v":1}',call)
        for change in [dict(model='other'),dict(stream=False),dict(store=True),
                       dict(input=[{'type':'input_file','file_url':'https://example.invalid'}]),
                       dict(tools=[{'type':'web_search'}]), dict(tools=[{'type':'mcp'}]),
                       dict(base_url='https://example.invalid'),dict(previous_response_id='old'),
                       dict(client_metadata={'webos_goal_id':run_id()})]:
            bad=dict(original,body=dict(original['body'],**change))
            with self.assertRaises(web.HTTPBadRequest):
                decode(json.dumps(bad).encode(),call)

    def test_private_runs_and_stop(self):
        broker=Qcodex(lambda *_:True,ORIGIN,None,secrets.token_bytes(32))
        use,run=enter(broker)
        for owner,sid in [('alpha','other-session'),('beta','session-one')]:
            other,_=enter(broker,owner,sid)
            for op in ['history-list','stop','authorize','receipt','history-read','history-save','history-delete','history-name']:
                with self.assertRaises(web.HTTPForbidden):
                    other(op,run=run)
        with self.assertRaises(web.HTTPBadRequest):
            use('authorize',owner='beta',call=run_id(),digest='0'*64,run=run)
        use('stop',run=run)
        with self.assertRaises(web.HTTPForbidden):
            use('history-list',run=run)
        for kind,deadline in [('anonymous',time.time()+1),('registered',0)]:
            with self.assertRaises(web.HTTPForbidden):
                broker.dispatch(SimpleNamespace(kind=kind,deadline=deadline),{})


    def test_naming_requires_this_run_to_open_or_create_the_thread(self):
        broker=Qcodex(lambda *_:True,ORIGIN,None,secrets.token_bytes(32))
        use,run=enter(broker)
        events=[]
        def dispatch(owner,op,data):
            events.append((op,data.get('path')))
            return {'createdThread': op=='history-save' and data.get('path')=='new'}
        broker.history=SimpleNamespace(dispatch=dispatch)
        def name(path,allowed):
            n=len(events)
            if allowed:
                use('history-name',run=run,path=path)
                self.assertEqual(events[n:],[('history-name',path)])
            else:
                with self.assertRaises(web.HTTPForbidden):
                    use('history-name',run=run,path=path)
                self.assertEqual(len(events),n)
        use('history-list',run=run)
        name('first',False)
        use('history-read',run=run,path='first')
        name('first',True)
        use('history-read',run=run,path='second')
        name('first',False)
        name('second',True)
        use('history-save',run=run,path='sibling')
        name('sibling',False)
        use('history-save',run=run,path='new')
        name('new',True)
        use('history-delete',run=run,path='new')
        name('new',False)
        _,run=enter(broker)
        name('second',False)


class Proxy(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.live=True
        self.calls=[]
        self.sent=asyncio.Event()
        self.cancelled=asyncio.Event()
        self.allow=asyncio.Event()
        self.status=200
        self.rid=run_id()
        async def upstream(request):
            self.calls.append((dict(request.headers),await request.json()))
            self.sent.set()
            if self.status != 200:
                return web.Response(status=self.status,text='private upstream detail')
            resp=web.StreamResponse(headers={'Content-Type':'text/event-stream','X-Request-ID':self.rid})
            await resp.prepare(request)
            await resp.write(b'data: first\n\n')
            try:
                while not self.allow.is_set():
                    if not request.transport or request.transport.is_closing():
                        self.cancelled.set()
                        return resp
                    await asyncio.sleep(.02)
            except asyncio.CancelledError:
                # With handler cancellation on, aiohttp delivers disconnect
                # directly instead of letting the next poll run.
                self.cancelled.set()
                raise
            await resp.write(b'data: second\n\n')
            return resp
        api=web.Application()
        api.router.add_post('/v1/responses',upstream)
        self.remote=TestServer(api)
        await self.remote.start_server()
        self.addAsyncCleanup(self.remote.close)
        scope=patch('webos_qcodex.ENDPOINT',str(self.remote.make_url('/v1/responses')))
        scope.start()
        self.addCleanup(scope.stop)
        self.broker=Qcodex(lambda *_:self.live,ORIGIN,None,secrets.token_bytes(32))
        self.broker.billing=SimpleNamespace(credential=lambda owner:'isolated-placeholder',
            receipt=lambda owner,retry,rid:dict(pending=False,cc=14 if str(rid)==self.rid else 0))
        app=web.Application()
        self.broker.register(app)
        self.client=TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.use,self.run=enter(self.broker)

    def issue(self):
        data=packet()
        self.call=data['requestId']
        self.raw=json.dumps(data).encode()
        ticket=self.use('authorize',run=self.run,call=self.call,digest=hashlib.sha256(self.raw).hexdigest())['ticket']
        return {'Origin':ORIGIN,'Content-Type':'application/json','X-WebOS-Qcodex':ticket}

    async def test_stream_once_and_settled_receipt(self):
        headers=self.issue()
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(resp.status,200)
        self.assertEqual(await resp.content.readline(),b'data: first\n')
        self.assertNotIn('Authorization',resp.headers)
        self.assertEqual(resp.headers.get('X-Request-ID'),self.rid)
        self.allow.set()
        self.assertTrue((await resp.read()).endswith(b'data: second\n\n'))
        self.assertEqual((await self.client.post(PATH,data=self.raw,headers=headers)).status,403)
        self.assertEqual(len(self.calls),1)
        observed,body=self.calls[0]
        self.assertEqual(body.pop('client_metadata'),dict(thread_id=self.run,
                         turn_id=observed['X-WebOS-QCodex-Turn'],webos_goal_id=observed['X-WebOS-QCodex-Goal']))
        self.assertEqual(body.pop('max_output_tokens'),8192)
        self.assertEqual(json.loads(self.raw)['body'],body)
        self.assertNotIn('Cookie',observed)
        self.assertNotIn('X-WebOS-Qcodex',observed)
        self.assertNotEqual(observed['X-WebOS-QCodex-Thread'],json.loads(self.raw)['thread'])
        self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=14))
        with self.assertRaises(web.HTTPConflict):
            self.use('authorize',run=self.run,call=self.call,digest='0'*64)

    async def test_full_key_list_has_distinct_recovery_and_no_charge(self):
        headers=self.issue()
        def full(owner):
            raise web.HTTPTooManyRequests()
        self.broker.billing.credential=full
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(resp.status,429)
        self.assertEqual(resp.headers['X-WebOS-Qcodex-Error'],'key-limit')
        self.assertEqual(self.calls,[])
        self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))

    async def test_unknown_origin_or_wrong_body_never_reaches_model(self):
        headers=self.issue()
        self.assertEqual((await self.client.post(PATH,data=self.raw,headers=dict(headers,Origin='https://else.invalid'))).status,403)
        self.assertEqual((await self.client.post(PATH,data=self.raw+b' ',headers=headers)).status,400)
        self.assertEqual((await self.client.post(PATH,data=self.raw,headers=headers)).status,403)
        self.assertEqual(self.calls,[])

    async def test_busy_and_credit_errors_have_no_hidden_retry(self):
        for status in (402,429):
            self.status=status
            headers=self.issue()
            resp=await self.client.post(PATH,data=self.raw,headers=headers)
            self.assertEqual(resp.status,status)
            self.assertNotIn('private',await resp.text())
            self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))
        self.assertEqual(len(self.calls),2)

    async def test_stop_during_stream(self):
        headers=self.issue()
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(await resp.content.readline(),b'data: first\n')
        self.use('stop',run=self.run)
        await asyncio.wait_for(self.cancelled.wait(),3)
        resp.close()
        self.assertEqual(len(self.calls),1)

    async def test_signout_during_stream(self):
        headers=self.issue()
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(await resp.content.readline(),b'data: first\n')
        self.live=False
        await asyncio.wait_for(self.cancelled.wait(),4)
        resp.close()
        self.assertEqual(len(self.calls),1)

    async def test_stopped_before_admission(self):
        headers=self.issue()
        self.use('stop',run=self.run)
        self.assertEqual((await self.client.post(PATH,data=self.raw,headers=headers)).status,403)
        self.assertFalse(self.calls)

    async def test_unclaimed_ticket_expires_without_charge(self):
        headers=self.issue()
        key=headers['X-WebOS-Qcodex']
        _,session,item=self.broker.tickets[key]
        self.broker.tickets[key]=(time.monotonic()-1,session,item)
        self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))
        self.assertEqual((await self.client.post(PATH,data=self.raw,headers=headers)).status,403)
        self.assertFalse(self.calls)

    async def test_revoked_identity_refuses_without_billing(self):
        def revoked(owner):
            raise web.HTTPForbidden()
        self.broker.billing.credential=revoked
        headers=self.issue()
        reply=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(reply.status,401)
        self.assertFalse(self.calls)
        self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))

    async def test_stale_receipt_is_not_delivered(self):
        self.issue()
        def late(*args):
            self.live=False
            return dict(pending=False,cc=23)
        self.broker.billing.receipt=late
        with self.assertRaises(web.HTTPForbidden):
            self.use('receipt',run=self.run,call=self.call)

    async def test_size_limit_does_not_report_successful_end(self):
        from aiohttp import ClientPayloadError
        headers=self.issue()
        with patch('webos_qcodex.MAX_STREAM',len(b'data: first\n\n')):
            resp=await self.client.post(PATH,data=self.raw,headers=headers)
            self.assertEqual(await resp.content.readline(),b'data: first\n')
            self.allow.set()
            with self.assertRaises(ClientPayloadError):
                await resp.read()


class Ledger(unittest.TestCase):
    def test_concurrent_first_use_revocation_and_billing_isolation(self):
        with private_store() as store:
            with store.transaction() as db:
                db.execute('ALTER TABLE webos_identity.account ADD COLUMN disabled boolean DEFAULT false')
                db.execute("INSERT INTO webos_identity.account(subject) VALUES ('alpha'),('beta')")
                schema=Path(__import__('webos_inference').__file__).with_name('schema.sql')
                db.execute(schema.read_text().removeprefix('BEGIN;').removesuffix('COMMIT;\n'))
                db.execute("""CREATE TABLE webos_inference.meter_order(
                    request_id uuid PRIMARY KEY REFERENCES webos_inference.request,settled_at timestamptz)""")
                db.execute(Path(identity.__file__).with_name('identity.sql').read_text())
            broker=Qcodex(lambda *_:True,ORIGIN,store,secrets.token_bytes(32))
            broker.check_ready()
            billing=broker.billing
            with ThreadPoolExecutor(max_workers=4) as pool:
                replies=list(pool.map(billing.credential,['alpha']*6))
            self.assertEqual(len(set(replies)),1)
            self.assertNotEqual(billing.credential('beta'),replies[0])
            kid=billing.identity('alpha')
            ordinary=store.manage('alpha','create-key',{'label':'qcodex'})
            self.assertNotEqual(ordinary['secret'],replies[0])
            request_id=uuid4()
            with store.transaction() as db:
                self.assertEqual(db.execute('SELECT count(*) AS n FROM webos_qcodex.billing_key').fetchone()['n'],2)
                db.execute("""INSERT INTO webos_inference.request(id,owner,key_id,model,retry_key,status,input_messages,input_chars,cc)
                    VALUES(%s,'alpha',%s,%s,'test-retry','completed',1,20,1)""",(request_id,kid,MODEL))
                db.execute('INSERT INTO webos_inference.meter_order VALUES (%s,NULL)',(request_id,))
            self.assertEqual(billing.receipt('alpha','test-retry',request_id),{'pending':True})
            with store.transaction() as db:
                db.execute('UPDATE webos_inference.meter_order SET settled_at=now()')
            self.assertEqual(billing.receipt('alpha','test-retry',request_id),{'pending':False,'cc':1})
            self.assertEqual(billing.receipt('beta','test-retry',request_id),{'pending':True})
            flat=uuid4()
            with store.transaction() as db:
                db.execute("""INSERT INTO webos_inference.request(id,owner,key_id,model,retry_key,status,input_messages,input_chars,cc)
                    VALUES(%s,'alpha',%s,%s,'flat-example','completed',1,20,1)""",(flat,kid,MODEL))
            self.assertEqual(billing.receipt('alpha','flat-example',flat),{'pending':False,'cc':1})
            store.manage('alpha','revoke-key',{'id':str(kid)})
            with self.assertRaises(web.HTTPForbidden):
                billing.credential('alpha')
            replacement=Billing(store,secrets.token_bytes(32))
            with self.assertRaises(web.HTTPForbidden):
                replacement.credential('alpha')
            with self.assertRaises(web.HTTPForbidden):
                replacement.credential('beta')
            self.assertEqual(len(store.manage('alpha','list-keys',{})['keys']),2)


if __name__=='__main__':
    unittest.main()
