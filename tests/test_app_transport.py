"""Exercise the exact guest MCP adapter over local sockets with a fake command child."""
import concurrent.futures
import http.client
import json
from pathlib import Path
import runpy
import subprocess
import sys
import threading
from types import SimpleNamespace
import unittest
from urllib.parse import urlsplit

ROOT=Path(__file__).resolve().parent.parent
CHILD=r"""
import json,sys,time
app=sys.argv[1]
packet=json.loads(sys.stdin.buffer.readline())
if packet['method']=='tools/list':
    schema=dict(type='object',properties={'value':dict(type='integer',minimum=0)})
    hints=dict(readOnlyHint=True,idempotentHint=True,destructiveHint=False,openWorldHint=False)
    tools=[dict(name='inspect',inputSchema=schema),
           dict(name='find',inputSchema=schema,annotations=hints),
           dict(name='info',inputSchema=schema,annotations=dict(readOnlyHint=True,openWorldHint=False)),
           dict(name='change',inputSchema=schema,annotations=dict(hints,readOnlyHint=False))]
    print(json.dumps(dict(result={'tools':tools},listing='listed-'+app)))
else:
    args=packet['params']['arguments']
    if args.get('wait'):
        time.sleep(60)
    req=packet['request']
    if args.get('wrong'):
        req['operation']='another operation'
    print(json.dumps(dict(request=req,result=dict(app=app,listing=packet['listing'],prior=packet['link'],
                          callId=packet['providerCall']),link='replacement' if args.get('switch') else 'window-'+app)))
"""


class AppTransport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        text="""import {installProfile} from './models.mjs';
        await installProfile({exec:async(_,args)=>{
          process.stdout.write(args.at(-1));return {exitCode:0};
        }},'qwen4-r730-gpu',undefined,[],['wordcraft','gridcraft'].map(app=>({app,tools:[{}]})));
        """
        cls.script=subprocess.check_output(['node','--input-type=module','-e',text],cwd=ROOT).decode()
        cls.guest=runpy.run_path(str(ROOT/'guest/qcodex'))['main'].__globals__

    def setUp(self):
        self.env={'guest':self.guest,'json':json}
        start=self.script.index('app_titles = ')
        end=self.script.index("validate = guest['envelope']")
        exec(self.script[start:end],self.env)
        start=self.script.index('# Streamable HTTP')
        end=self.script.index("original = guest['native_command']")
        exec(self.script[start:end],self.env)
        self.started=threading.Event()
        self.children=[]

        def spawn(argv,**opts):
            name=Path(argv[0]).name.removesuffix('_mcp')
            self.assertIn(name,['wordcraft','gridcraft'])
            self.assertEqual(argv,['/run/kw/bin/'+name+'_mcp'])
            p=subprocess.Popen([sys.executable,'-IB','-c',CHILD,name],**opts)
            self.children.append(p)
            self.started.set()
            return p

        self.env['subprocess']=SimpleNamespace(Popen=spawn,PIPE=subprocess.PIPE,DEVNULL=subprocess.DEVNULL,
            TimeoutExpired=subprocess.TimeoutExpired,SubprocessError=subprocess.SubprocessError)
        self.settings={'mcp_servers':{a:{'url':'http://127.0.0.1:1/webos'}
                                      for a in ['wordcraft','gridcraft','unregistered']}}
        self.paths=self.attach()
        self.addCleanup(self.env['detach_apps'])

    def attach(self):
        argv=['qcodex','-m','qwen4-r730-gpu']
        self.env['attach_apps'](argv,self.settings)
        self.assertEqual(argv[-2:],['-m','qwen4-r730-gpu'])
        self.assertEqual(argv[1:-2:2],['-c','-c'])
        urls={}
        for arg in argv[2:-2:2]:
            key,value=arg.split('=',1)
            url=urlsplit(json.loads(value))
            self.assertEqual(url.hostname,'127.0.0.1')
            self.assertEqual(url.scheme,'http')
            urls[key.split('.')[1]]=url
        self.assertEqual(set(urls),{'wordcraft','gridcraft'})
        self.assertEqual(len({u.port for u in urls.values()}),1)
        return urls

    def post(self,app,msg,*,headers=None,path=None):
        url=self.paths[app]
        c=http.client.HTTPConnection(url.hostname,url.port,timeout=5)
        hdr={'Content-Type':'application/json','Authorization':'Bearer '+self.guest['PLACEHOLDER']}
        hdr.update(headers or {})
        try:
            c.request('POST',path or url.path,msg if isinstance(msg,bytes) else json.dumps(msg),hdr)
            r=c.getresponse()
            body=r.read()
            return r.status,json.loads(body) if body else None
        finally:
            c.close()

    def rpc(self,app,method,params=None,ident=1):
        status,body=self.post(app,dict(jsonrpc='2.0',method=method,id=ident,params=params or {}))
        self.assertEqual(status,200)
        self.assertEqual(body['id'],ident)
        return body

    def call(self,app,ident=2,**args):
        params=dict(name='inspect',arguments=args,_meta={'callId':'same_id'})
        return self.rpc(app,'tools/call',params,ident)

    def test_one_listener_distinct_namespaces_and_connection_state(self):
        apps=['wordcraft','gridcraft']
        for app in apps:
            init=self.rpc(app,'initialize',dict(protocolVersion='2025-06-18'))
            self.assertEqual(init['result']['serverInfo']['name'],app)
            self.assertIn('error',self.call(app))
            self.assertIn('tools',self.rpc(app,'tools/list')['result'])
            self.assertEqual(self.env['catalog_source'][app]['inspect']['properties']['value']['minimum'],0)
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            first=list(pool.map(self.call,apps))
        for app,reply in zip(apps,first):
            self.assertEqual(reply['result'],dict(app=app,prior=None,listing='listed-'+app,callId='same_id'))
            self.assertEqual(self.call(app,3)['result']['prior'],'window-'+app)
            self.assertIn('error',self.call(app,4,wrong=True))
        self.assertEqual(len(self.children),8)
        self.assertTrue(all(p.poll() is not None for p in self.children))

    def test_closed_and_unrecognized_paths_and_invalid_packets_dispatch_nothing(self):
        app='wordcraft'
        msg=dict(jsonrpc='2.0',method='tools/list',id=1)
        for headers in [{'Origin':'null'},{'Host':'localhost'},{'Content-Type':'text/plain'},
                        {'Authorization':'wrong'},{'Cookie':'unused'}]:
            self.assertEqual(self.post(app,msg,headers=headers)[0],403)
        self.assertEqual(self.post(app,msg,path='/webos')[0],403)
        for bad in [dict(msg,id=True),dict(msg,id=None),dict(msg,params=[]),[],b'{"id":1,"id":2}',
                    dict(jsonrpc='2.0',method='notifications/cancelled',params={'requestId':None})]:
            self.assertIn('error',self.post(app,bad)[1])
        self.assertEqual(self.children,[])
        old=self.paths
        self.env['detach_apps']()
        self.paths=self.attach()
        self.assertNotEqual(old[app].path,self.paths[app].path)
        self.assertEqual(self.post(app,msg,path=old[app].path)[0],403)
        self.assertEqual(self.children,[])

    def test_cancel_only_the_matching_call_in_its_app(self):
        app='wordcraft'
        for a in self.paths:
            self.rpc(a,'tools/list')
        self.started.clear()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            pending=pool.submit(self.call,app,4,wait=True)
            self.assertTrue(self.started.wait(3))
            child=self.children[-1]
            for a,ident in [('gridcraft',4),(app,5),(app,'4')]:
                self.assertEqual(self.post(a,dict(jsonrpc='2.0',method='notifications/cancelled',
                                 params={'requestId':ident})),(202,None))
            self.assertIsNone(child.poll())
            self.assertEqual(self.call(app,5)['error']['code'],-32001)
            self.assertEqual(self.call('gridcraft',4)['result']['app'],'gridcraft')
            self.assertEqual(self.post(app,dict(jsonrpc='2.0',method='notifications/cancelled',
                             params={'requestId':4})),(202,None))
            self.assertIn('error',pending.result(timeout=3))
            self.assertIsNotNone(child.poll())
            self.assertIsNone(self.call(app,6)['result']['prior'])

    def test_exit_cancels_outstanding_children_and_discards_schema_cache(self):
        self.rpc('gridcraft','tools/list')
        self.started.clear()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            pending=pool.submit(self.call,'gridcraft',2,wait=True)
            self.assertTrue(self.started.wait(3))
            self.env['detach_apps']()
            self.assertIn('error',pending.result(timeout=3))
            self.assertIsNone(self.env['app_relay'])
            self.assertFalse(self.env['catalog_source'])
            self.assertTrue(all(p.poll() is not None for p in self.children))

    def test_ordinary_edits_keep_short_deadline(self):
        timeout=self.env['command_timeout']
        self.assertEqual(timeout({'params':{'name':'save_document','arguments':{}}},'wordcraft'),125)
        self.assertIsNone(timeout({'params':{'name':'new_document','arguments':{}}},'wordcraft'))
        self.assertEqual(timeout({'params':{'name':'new_document','arguments':{}}},'gridcraft'),125)
        self.assertEqual(timeout({'method':'tools/list'},'wordcraft'),125)

    def read(self,ident,name='find',call=None,**args):
        return self.rpc('wordcraft','tools/call',dict(name=name,arguments=args,
                        _meta={'callId':call or 'call_'+str(ident)}),ident)

    def hold_next(self):
        # Keep one response in flight until the other client has arrived.
        self.rpc('wordcraft','tools/list')
        self.assertIn('result',self.read(10))
        release=threading.Event()
        self.addCleanup(release.set)
        api=self.env['subprocess']
        spawn=api.Popen
        def hold(*a,**kw):
            api.Popen=spawn
            p=spawn(*a,**kw)
            communicate=p.communicate
            def paused(*args,**kwargs):
                if not release.wait(3):
                    raise ValueError
                return communicate(*args,**kwargs)
            p.communicate=paused
            return p
        api.Popen=hold
        self.started.clear()
        return release

    def wait_for_read(self,ident):
        ch=self.env['app_relay'].channels[self.paths['wordcraft'].path]
        with ch.lock:
            self.assertTrue(ch.lock.wait_for(lambda:ident in ch.waiting,timeout=2))

    def test_two_listed_reads_keep_separate_receipts(self):
        release=self.hold_next()
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            first=pool.submit(self.read,11,'info')
            self.assertTrue(self.started.wait(2))
            second=pool.submit(self.read,12)
            try:
                self.wait_for_read(12)
                self.assertEqual(len(self.children),3)
                self.assertEqual(self.read(13,'change')['error']['code'],-32001)
                self.assertEqual(self.read(14,'inspect')['error']['code'],-32001)
                self.assertEqual(self.read(15,call='call_12')['error']['code'],-32001)
                self.assertEqual(self.read(11)['error']['code'],-32001)
                self.assertEqual(self.rpc('wordcraft','tools/list')['error']['code'],-32001)
            finally:
                release.set()
            self.assertEqual(first.result()['result']['callId'],'call_11')
            self.assertEqual(second.result()['result']['callId'],'call_12')
            self.assertEqual(len(self.children),4)

    def test_three_waiters_run_in_arrival_order_and_a_fourth_does_not_launch(self):
        release=self.hold_next()
        order=[]
        api=self.env['subprocess']
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            first=pool.submit(self.read,11)
            self.assertTrue(self.started.wait(2))
            spawn=api.Popen
            def record(*args,**kwargs):
                p=spawn(*args,**kwargs)
                send=p.communicate
                def capture(data,**kw):
                    if data:
                        order.append(json.loads(data)['providerCall'])
                    return send(data,**kw)
                p.communicate=capture
                return p
            api.Popen=record
            try:
                pending=[]
                for i in (12,13,14):
                    pending.append(pool.submit(self.read,i))
                    self.wait_for_read(i)
                self.assertEqual(self.read(15)['error']['code'],-32001)
                self.assertEqual(len(self.children),3)
            finally:
                release.set()
            self.assertIn('result',first.result())
            ids=[p.result()['result']['callId'] for p in pending]
            self.assertEqual(ids,['call_12','call_13','call_14'])
            self.assertEqual(order,ids)
            self.assertEqual(len(self.children),6)

    def test_expired_read_does_not_run_after_the_active_call(self):
        release=self.hold_next()
        self.assertEqual(self.env['READ_QUEUE_SECONDS'],12)
        self.env['READ_QUEUE_SECONDS']=0.12
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            first=pool.submit(self.read,11)
            self.assertTrue(self.started.wait(2))
            try:
                self.assertEqual(self.read(12)['error']['code'],-32001)
                ch=self.env['app_relay'].channels[self.paths['wordcraft'].path]
                with ch.lock:
                    self.assertFalse(ch.waiting)
            finally:
                release.set()
            self.assertIn('result',first.result())
            self.assertIn('result',self.read(13))
            self.assertEqual(len(self.children),4)

    def test_only_closed_world_reads_without_conflicting_hints_can_queue(self):
        check=self.env['repeatable_read']
        hints=dict(readOnlyHint=True,openWorldHint=False)
        self.assertTrue(check(dict(annotations=hints)))
        self.assertFalse(check({}))
        for change in [dict(readOnlyHint=False),dict(readOnlyHint=1),dict(openWorldHint=True),
                       dict(destructiveHint=True),dict(idempotentHint=False),dict(openWorldHint=None)]:
            self.assertFalse(check(dict(annotations=hints|change)))

    def test_cancel_a_waiting_read_does_not_stop_the_active_read(self):
        release=self.hold_next()
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            first=pool.submit(self.read,11)
            self.assertTrue(self.started.wait(2))
            second=pool.submit(self.read,12)
            try:
                self.wait_for_read(12)
                self.assertEqual(self.post('wordcraft',dict(jsonrpc='2.0',method='notifications/cancelled',
                        params={'requestId':12})),(202,None))
                self.assertIn('error',second.result(timeout=2))
                self.assertEqual(len(self.children),3)
            finally:
                release.set()
            self.assertEqual(first.result()['result']['callId'],'call_11')

    def test_new_link_or_unconfirmed_reply_cannot_move_a_queued_read(self):
        for key in ['switch','wrong']:
            with self.subTest(key=key),concurrent.futures.ThreadPoolExecutor(2) as pool:
                release=self.hold_next()
                first=pool.submit(self.read,11,**{key:True})
                self.assertTrue(self.started.wait(2))
                n=len(self.children)
                second=pool.submit(self.read,12)
                try:
                    self.wait_for_read(12)
                finally:
                    release.set()
                self.assertIn('error' if key=='wrong' else 'result',first.result())
                self.assertIn('error',second.result())
                self.assertEqual(len(self.children),n)

    def test_waiters_are_bounded_and_the_active_call_can_be_cancelled(self):
        release=self.hold_next()
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            first=pool.submit(self.read,11)
            self.assertTrue(self.started.wait(2))
            try:
                others=[]
                for i in (12,13,14):
                    others.append(pool.submit(self.read,i))
                    self.wait_for_read(i)
                self.assertEqual(self.read(15)['error']['code'],-32001)
                self.assertEqual(self.post('wordcraft',dict(jsonrpc='2.0',method='notifications/cancelled',
                                 params={'requestId':11})),(202,None))
                for other in others:
                    self.assertIn('error',other.result(timeout=2))
                self.assertEqual(len(self.children),3)
            finally:
                release.set()
            self.assertIn('error',first.result())
            self.assertIn('result',self.read(16))

    def test_a_closed_client_cannot_run_a_waiting_command(self):
        release=self.hold_next()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            first=pool.submit(self.read,11)
            self.assertTrue(self.started.wait(2))
            url=self.paths['wordcraft']
            client=http.client.HTTPConnection(url.hostname,url.port,timeout=5)
            try:
                msg=dict(jsonrpc='2.0',id=12,method='tools/call',params=dict(name='info',_meta={'callId':'read_12'}))
                headers={'Content-Type':'application/json','Authorization':'Bearer '+self.guest['PLACEHOLDER']}
                client.request('POST',url.path,json.dumps(msg),headers)
                self.wait_for_read(12)
                client.close()
                ch=self.env['app_relay'].channels[url.path]
                with ch.lock:
                    self.assertTrue(ch.lock.wait_for(lambda:12 not in ch.waiting,timeout=2))
            finally:
                client.close()
                release.set()
            self.assertIn('result',first.result())
            self.assertIn('result',self.read(13))
            self.assertEqual(len(self.children),4)
