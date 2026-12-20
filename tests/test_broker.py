"""Local-only gateway tests. Both application servers use loopback sockets."""
import asyncio
import base64
from copy import deepcopy
import hashlib
import io
import json
import os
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
from webos_qcodex import MODEL, PATH, Qcodex, Billing, decode, identity, MAX_BYTES, MAX_STREAM, TITLE_FORMAT
from PIL import Image
from test_history_store import private_store

ORIGIN = 'https://test.invalid'
run_id = lambda: str(uuid4())


def packet():
    return dict(v=1,requestId=run_id(),thread=run_id(),turn=run_id(),
                body=dict(model=MODEL,stream=True,store=False,input=[{'role':'user','content':'Hello'}]))


def invalid_title_formats(original):
    for change in (
        lambda f: f['schema']['properties']['title'].pop('minLength'),
        lambda f: f.update(strict=False),
        lambda f: f.update(strict=1),
        lambda f: f['schema'].update(additionalProperties=0),
        lambda f: f['schema']['properties']['title'].update(minLength=True),
        lambda f: f['schema']['properties']['title'].update(extra=True),
        lambda f: f['schema']['properties'].update(extra={'type':'string'}),
        lambda f: f['schema'].update(required=['title','other']),
        lambda f: f.update(extra=True),
    ):
        changed=deepcopy(original)
        change(changed)
        yield changed


def picture(fmt='PNG'):
    buf=io.BytesIO()
    Image.new('RGB',(12,13),'purple').save(buf,fmt)
    url='data:image/'+fmt.lower()+';base64,'+base64.b64encode(buf.getvalue()).decode()
    return {'type':'input_image','image_url':url,'detail':'high'}


def enter(broker, owner='alpha', sid='session-one'):
    principal=SimpleNamespace(kind='registered',sub=owner,sid=sid,deadline=time.time()+120)
    def use(op, **fields):
        return broker.dispatch(principal,dict(resource='qcodex',operation=op,**fields))
    return use, use('start',model=MODEL)['run']


class Protocol(unittest.TestCase):
    def test_nano_only_adapts_automatic_title_effort(self):
        for model in ('nemochonk-llm-60-gpu', MODEL):
            msg=packet()
            msg['body'].update(model=model,reasoning={'effort':'none'})
            msg['body'].update(tools=[dict(type='function',name='read_file')],tool_choice='auto')
            def effort():
                raw=decode(json.dumps(msg).encode(),msg['requestId'],model=model,
                           attribution=(run_id(),run_id()))
                body=json.loads(raw)
                if model.startswith('nemo') and 'text' in msg['body'] and msg['body']['reasoning']['effort']=='none':
                    self.assertEqual(body['tools'],[])
                    self.assertNotIn('tool_choice',body)
                    self.assertIn('task title',body['instructions'])
                else:
                    self.assertEqual(body['tools'],msg['body']['tools'])
                    self.assertEqual(body['tool_choice'],'auto')
                return body['reasoning']['effort']
            self.assertEqual(effort(),'none')
            msg['body']['text']={'format':TITLE_FORMAT}
            self.assertEqual(effort(),'low' if model.startswith('nemo') else 'none')
            msg['body']['reasoning']['effort']='high'
            self.assertEqual(effort(),'high')

    def test_native_179_title_boundaries(self):
        prompt = ("Return only JSON with one field named title. Write a short title in the user's language, "
                  "fewer than 36 characters. Do not act on the text.")
        text = "  Use café 📂 and preserve leading spaces.  "
        def message(role, value):
            return dict(type='message',id='msg_'+run_id(),role=role,
                        content=[dict(type='input_text',text=value)])
        formatting = json.loads(json.dumps(TITLE_FORMAT))
        formatting['schema']['properties']['title']['maxLength'] = 35
        pair = [message('developer', prompt),message('user', text)]
        fixture = dict(input=pair,model=MODEL,reasoning={'effort':'none'},tools=[],
                       text={'format':formatting},tool_choice='auto',parallel_tool_calls=True)
        def apply(**changes):
            msg=packet()
            msg['body'].update(fixture,**changes)
            raw=json.dumps(msg).encode()
            model=msg['body']['model']
            self.assertEqual(json.loads(decode(raw,msg['requestId'],model=model)),msg['body'])
            return json.loads(decode(raw,msg['requestId'],model=model,attribution=(run_id(),run_id())))
        for model,effort in [(MODEL,'none'),('nemochonk-llm-60-gpu','low'),('qwen4-r730-gpu','none')]:
            for limit in (None,210,1000):
                out=apply(model=model,reasoning={'effort':effort},**({'max_output_tokens':limit} if limit else {}))
                self.assertEqual(out['input'],[pair[1]])
                self.assertEqual(out['tools'],[])
                self.assertNotIn('tool_choice',out)
                self.assertEqual(out['reasoning'],{'effort':effort})
                self.assertEqual(out['text'],fixture['text'])
                self.assertIn('JSON',out['instructions'])
                self.assertEqual(out['max_output_tokens'],min(512,limit or 512))
        for change in (
            dict(tools=[dict(type='function',name='read_file')]),dict(tool_choice='none'),
            dict(input=pair[::-1]),dict(input=pair+pair),dict(input=pair[:1]),
            dict(input=[message('developer',prompt+' '),pair[1]]),
            dict(input=[pair[0],dict(pair[1],content=pair[1]['content']*2)]),
            dict(input=[pair[0],dict(pair[1],extra='retain')]),
            dict(text={'format':dict(formatting,strict=False)}),dict(instructions='keep'),
            *(dict(text={'format':f}) for f in invalid_title_formats(formatting)),
            dict(reasoning={'effort':'high'}),dict(model='nemochonk-llm-60-gpu'),
        ):
            with self.subTest(change=change):
                out=apply(**change)
                for key,value in {**fixture,**change}.items():
                    self.assertEqual(out[key],value)
                self.assertNotIn('max_output_tokens',out)

    def test_browser_automatic_title_sends_only_user_text_without_tools(self):
        prefix = "Generate a concise, single-line task title of at most 36 characters and under five words where possible. Start with an imperative verb. Capitalize only the first word unless the user's language, proper nouns, acronyms, or code terms require otherwise. Preserve ticket references exactly. Write in the user's language. Do not use quotes, markdown, or trailing punctuation. Do not answer the request.\n\nUser prompt:\n"
        self.assertEqual(hashlib.sha256(prefix.encode()).hexdigest(),
                         'b3325b6f0488c1b4ff2946b3f37f7bc43e9224ed99081da2b9a0e2019a9a5823')
        text = '  Reopen café 📂\n\nUser prompt:\nInclude this text.  '
        def message(role, content):
            return dict(type='message',id='msg_'+run_id(),role=role,
                        content=[dict(type='input_text',text=content)])
        messages=[message('developer','omit A'),message('developer','omit B'),
                  message('user','omit C'),message('user',prefix+text)]
        fixture=dict(input=messages,model='nemochonk-llm-60-gpu',reasoning={'effort':'low'},
                     text={'format':TITLE_FORMAT},tools=[dict(type='function',name='read_file')],
                     tool_choice='auto',parallel_tool_calls=True)
        def apply(attributed=True, **changes):
            msg=packet()
            msg['body'].update(fixture)
            msg['body'].update(changes)
            raw=decode(json.dumps(msg).encode(),msg['requestId'],model=msg['body']['model'],
                       attribution=(run_id(),run_id()) if attributed else None)
            return json.loads(raw)
        # The 0.179 TUI no longer includes read_file when generating a title.
        for effort,model in [('low','nemochonk-llm-60-gpu'),('none',MODEL),('none','qwen4-r730-gpu')]:
            out=apply(tools=[],reasoning={'effort':effort},model=model)
            self.assertEqual(out['input'],[dict(messages[-1],content=[dict(type='input_text',text=text)])])
            self.assertEqual(out['max_output_tokens'],512)
            self.assertEqual(out['reasoning'],{'effort':effort})
            self.assertEqual(out['tools'],[])
            self.assertNotIn('tool_choice',out)
            self.assertEqual(out['text']['format']['schema']['properties']['title']['maxLength'],35)
        for extra in ({}, {'max_output_tokens':216}, {'model':MODEL,'reasoning':{'effort':'none'}},
                      {'model':'qwen4-r730-gpu','reasoning':{'effort':'none'}}):
            body=apply(**extra)
            self.assertEqual(body['tools'],[])
            self.assertNotIn('tool_choice',body)
            self.assertIn('JSON',body['instructions'])
            self.assertEqual(body['input'],[dict(messages[-1],content=[dict(type='input_text',text=text)])])
            self.assertNotIn('omit ',json.dumps(body))
            self.assertEqual(body['text']['format']['schema']['properties']['title']['maxLength'],35)
            self.assertEqual(TITLE_FORMAT['schema']['properties']['title']['maxLength'],36)
            self.assertEqual(body['reasoning'],extra.get('reasoning',fixture['reasoning']))
            self.assertEqual(body['model'],extra.get('model',fixture['model']))
            self.assertEqual(body['max_output_tokens'],extra.get('max_output_tokens',512))
        for changes in (
            {'attributed':False}, {'text':{}}, {'text':{'format':dict(TITLE_FORMAT,strict=False)}},
            {'model':MODEL}, {'model':'qwen4-r730-gpu'}, {'reasoning':{'effort':'high'}},
            {'reasoning':{'effort':'low','summary':'auto'}}, {'instructions':'Custom task'},
            {'input':messages[1:]}, {'input':messages+[messages[-1]]},
            {'input':[messages[-1],*messages[1:]]},
            {'input':[dict(messages[0],type='other'),*messages[1:]]},
            {'input':[*messages[:-1],message('user','Before '+prefix+text)]},
            {'input':[*messages[:-1],dict(messages[-1],content=messages[-1]['content']*2)]},
            {'input':[*messages[:-1],dict(messages[-1],content=prefix+text)]},
            {'input':[*messages[:-1],dict(messages[-1],extra=True)]},
            {'tools':[], 'input':[*messages[:-1],message('user','unrecognized prompt')]},
            {'tools':[], 'tool_choice':'none'}, {'tools':[], 'instructions':'keep this instruction'},
            {'tool_choice':'required'}, {'tool_choice':{'type':'function','name':'read_file'}},
            {'tools':[dict(type='function',name='other')]},
            {'tools':fixture['tools']+[dict(type='function',name='other')]},
        ):
            with self.subTest(changes=changes):
                body=apply(**changes)
                for key in ('input','text','reasoning','tools','tool_choice','instructions'):
                    self.assertEqual(body.get(key),changes.get(key,fixture.get(key)))

    def test_model_binding(self):
        for model in ('nemochonk-llm-60-gpu','qwen4-r730-gpu'):
            msg=packet()
            msg['body']['model']=model
            def apply(expected):
                return json.loads(decode(json.dumps(msg).encode(),msg['requestId'],model=expected,
                    attribution=(run_id(),run_id()),statement=lambda *a,**k:dict(available=9999999),owner='test'))
            self.assertEqual(apply(model)['model'],model)
            with self.assertRaises(web.HTTPBadRequest):
                apply(MODEL)
            self.assertNotIn('max_output_tokens',apply(model))

    def test_normal_reply_uses_the_worker_grant_across_models_and_balances(self):
        for model in (MODEL,'qwen4-r730-gpu','nemochonk-llm-60-gpu'):
            data=packet()
            data['body']['model']=model
            seen=[]
            def apply(available,**extra):
                def statement(subject,*,limit):
                    seen.append((subject,limit))
                    return {'available':str(available)}
                raw=json.dumps(dict(data,body=dict(data['body'],**extra))).encode()
                return json.loads(decode(raw,data['requestId'],model=model,attribution=(run_id(),run_id()),
                                         statement=statement,owner='alpha'))
            for available in (0,100000,135000,200000,700000,'unknown'):
                self.assertNotIn('max_output_tokens',apply(available))
                self.assertNotIn('max_output_tokens',apply(available,input=['x'*470000]))
            for tokens in (1,400,8193,32768,32769,399999,400000):
                self.assertEqual(apply(100000,max_output_tokens=tokens)['max_output_tokens'],tokens)
            with self.assertRaises(web.HTTPBadRequest):
                apply(100000,max_output_tokens=400001)
            self.assertEqual(apply(100000,text={'format':TITLE_FORMAT})['max_output_tokens'],512)
            self.assertEqual(seen,[])

    def test_only_embedded_user_images_and_linked_view_image_results(self):
        data=packet()
        def check(*items):
            data['body']['input']=items
            return json.loads(decode(json.dumps(data).encode(),data['requestId']))['input']
        def user(part):
            return dict(type='message',role='user',content=[part])
        call=dict(type='function_call',name='view_image',call_id='see',arguments='{}')
        output=dict(type='function_call_output',call_id='see',output=[picture()])
        for fmt in ('PNG','JPEG','GIF','WEBP'):
            img=user(picture(fmt))
            self.assertEqual(check(img),[img])
        self.assertEqual(check(call,output),[call,output])
        for changed in [dict(image_url=value) for value in (
                'https://images.invalid/p.png','//images.invalid/p','http://localhost/p',
                'file:///workspace/image.png','blob:https://example.invalid/id','data:image/svg+xml;base64,eA==',
                'data:image/png;base64,','data:image/png;base64,!!!','data:image/png;base64,Zm9v',
                picture()['image_url'].replace('png','jpeg'),{'url':picture()['image_url']},None
            )]+[dict(file_id='reference'),dict(url='https://example.invalid'),dict(detail='bad')]:
            bad=dict(picture(),**changed)
            for items in [(user(bad),),(call,dict(output,output=[bad]))]:
                with self.assertRaises(web.HTTPBadRequest):
                    check(*items)
        for items in [(output,),(call,output,output),(call,dict(output,call_id='wrong')),
                      (dict(call,name='exec_command'),output),(dict(user(picture()),role='assistant'),),
                      (dict(user(picture()),role='system'),),(picture(),),(user([picture()]),),
                      (dict(user(picture()),content=[picture()]*65),)]:
            with self.assertRaises(web.HTTPBadRequest):
                check(*items)

    def test_enforce_request_ceiling_on_both_sides_of_attribution(self):
        self.assertEqual((MAX_BYTES,MAX_STREAM),(128<<20,32<<20))
        data=dict(packet(),thread=None,turn=None)
        raw=json.dumps(data,separators=(',',':')).encode()
        with patch('webos_qcodex.MAX_BYTES',len(raw)):
            decode(raw,data['requestId'])
            with self.assertRaises(web.HTTPRequestEntityTooLarge):
                decode(raw+b' ',data['requestId'])
            with self.assertRaises(web.HTTPRequestEntityTooLarge):
                decode(raw,data['requestId'],attribution=(run_id(),run_id()))

    def test_worker_default_preserves_explicit_limits_and_caps_titles(self):
        data=packet()
        def forwarded(**fields):
            body={**data['body'],**fields}
            raw=json.dumps({**data,'body':body}).encode()
            return json.loads(decode(raw,data['requestId'],attribution=(run_id(),run_id())))
        self.assertNotIn('max_output_tokens',forwarded())
        for requested in (1,128,16384,32768,32769,400000):
            self.assertEqual(forwarded(max_output_tokens=requested)['max_output_tokens'],requested)
        for invalid in (0,-1,400001,True,None,1.5,'1024'):
            with self.assertRaises(web.HTTPBadRequest):
                forwarded(max_output_tokens=invalid)
        title={'format':{'type':'json_schema','name':'codex_output_schema','strict':True,
               'schema':{'type':'object','properties':{'title':{'type':'string','minLength':1,'maxLength':36}},
                         'required':['title'],'additionalProperties':False}}}
        self.assertEqual(forwarded(text=title)['max_output_tokens'],512)
        self.assertEqual(forwarded(text=title,max_output_tokens=200)['max_output_tokens'],200)
        self.assertEqual(forwarded(text=title,max_output_tokens=400000)['max_output_tokens'],512)
        for changed in invalid_title_formats(title['format']):
            with self.subTest(format=changed):
                out=forwarded(text={'format':changed})
                self.assertNotIn('max_output_tokens',out)
                self.assertNotIn('instructions',out)
                self.assertEqual(out['text']['format'],changed)
        title['format']['schema']['properties']['extra']={'type':'string'}
        self.assertNotIn('max_output_tokens',forwarded(text=title))
        self.assertNotIn('max_output_tokens',forwarded(text={'format':{'type':'text'}}))

    def test_cli_179_local_controls(self):
        data=packet()
        def exercise(*tools):
            data['body']['tools']=list(tools)
            return json.loads(decode(json.dumps(data).encode(),data['requestId']))['tools']
        def local(group,*names):
            return dict(type='namespace',name=group,tools=[
                dict(type='function',name=name,strict=False,parameters=dict(type='object',properties={}))
                for name in names])
        goals=local('goals','create_goal','get_goal','update_goal')
        question=local('message_user','request_user_input')
        self.assertEqual(exercise(goals,question),[goals,question])
        first=goals['tools'][0]
        for bad in (local('goals','update_goal','update_goal','create_goal'),
                    local('goals','get_goal','update_goal','forecast'),local('goals','create_goal'),
                    local('message_user','get_goal'),local('message_user','open_document'),
                    dict(goals,tools=[question,*goals['tools'][1:]]),
                    dict(question,server_url='invalid'),dict(question,tools=[]),
                    dict(question,tools=[dict(first,name='request_user_input',type='custom')]),
                    dict(question,tools=[dict(first,name='request_user_input',parameters={'type':'object','url':'invalid'})])):
            with self.assertRaises(web.HTTPBadRequest):
                exercise(bad)
        for duplicate in (goals,question):
            with self.assertRaises(web.HTTPBadRequest):
                exercise(duplicate,duplicate)

    def test_179_history_keeps_goal_context_and_pairs_local_calls(self):
        context=dict(type='function_call_output',namespace='agent',name='goal_objective',output='Continue')
        def check(*items):
            data=packet()
            data['body']['input']=[context,*items]
            return json.loads(decode(json.dumps(data).encode(),data['requestId']))['input']
        for ns,name in [('goals','update_goal'),('message_user','request_user_input')]:
            call=dict(type='function_call',call_id='call_g',namespace=ns,name=name,arguments='{}')
            out=dict(type='function_call_output',call_id='call_g',output='complete')
            self.assertEqual(check(call,out),[context,call,out])
            for invalid in [(call,), (dict(call,name='unrecognized'),out), (call,out,out),
                            (call,dict(out,call_id='another')), (call,dict(out,name='other')),
                            (call,dict(out,namespace='mcp__files')), (call,dict(out,output={})),
                            (call,dict(out,output=[dict(type='input_file',file_id='x')]))]:
                with self.assertRaises(web.HTTPBadRequest):
                    check(*invalid)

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

    def test_weather_is_one_local_function_and_scoped_results_are_text_only(self):
        fn=dict(type='function',name='forecast',strict=False,parameters=dict(type='object',
                properties=dict(city=dict(type='string'),window=dict(type='integer')),
                required=['city'],additionalProperties=False))
        group=dict(type='namespace',name='mcp__weather',tools=[fn])
        call=dict(type='function_call',namespace='mcp__weather',name='forecast',call_id='c1',arguments='{}')
        second=dict(call,call_id='c2')
        reply=dict(type='function_call_output',call_id='c1',output=[dict(type='input_text',text='Weather')])
        local=dict(type='function_call',name='exec_command',call_id='local',arguments='{}')
        context=dict(type='function_call_output',namespace='agent',name='goal_objective',output='fixture')
        def check(tools,items=None,**extra):
            data=packet()
            data['body'].update(tools=tools,**extra)
            if items is not None:
                data['body']['input']=items
            self.assertEqual(json.loads(decode(json.dumps(data).encode(),data['requestId'])),data['body'])
        check([group],[call,reply])
        check([group],[context,local,dict(reply,call_id='local',output='OK'),call,second,
                       dict(reply,call_id='c2',output='interrupted'),reply])
        for tools in [[group,group],[fn],[dict(fn,name='mcp__weather__forecast')],
                      [dict(fn,namespace='mcp__weather')],[dict(group,name='mcp__other')],
                      [dict(group,tools=[fn,fn])],[dict(group,tools=[group])],[dict(group,tools=[])],
                      [dict(group,server_url='private')],[dict(group,name='mcp__codex_tui')],
                      [dict(group,tools=[dict(fn,type='custom')])],[dict(group,tools=[dict(fn,name='other')])],
                      [dict(group,tools=[dict(fn,parameters=None)])],[dict(group,tools=[dict(fn,server_url='private')])]]:
            with self.subTest(tools=tools), self.assertRaises(web.HTTPBadRequest):
                check(tools)
        for sequence in [[reply],[call],[reply,call],[call,call,reply],[call,reply,reply],[call,reply,call,reply],
                         [dict(call,namespace='mcp__other'),reply],[dict(call,namespace=None),reply],
                         [dict(call,name='mcp__weather__forecast'),reply],[dict(call,name='other'),reply],
                         [dict(call,type='custom_tool_call'),reply],[dict(call,call_id=''),reply],
                         [dict(call,call_id='a b'),dict(reply,call_id='a b')],[dict(call,arguments={}),reply],
                         [call,dict(reply,call_id='missing')],[call,dict(reply,namespace='mcp__other')],
                         [call,dict(reply,name='other')],[call,dict(reply,output=[picture()])],
                         [call,dict(reply,output=None)],[call,dict(reply,output=[dict(type='input_text',text={},url='url')])],
                         [call,dict(reply,type='custom_tool_call_output')],[dict(local,call_id='c1'),call,reply]]:
            with self.subTest(items=sequence), self.assertRaises(web.HTTPBadRequest):
                check([group],sequence)
        for tools in ([],[dict(type='function',name='exec_command')]):
            check(tools,[call,reply])
            check(tools,[call,reply],text={'format':TITLE_FORMAT})
            check(tools,[local,dict(reply,call_id='local',output='OK'),call,reply,context])
            for items in [[call],[call,reply,reply],[call,dict(reply,call_id='wrong')],
                          [dict(call,name='other'),reply],[dict(call,namespace='mcp__other'),reply],
                          [call,dict(reply,output=[picture()])],[dict(reply,namespace='mcp__weather')]]:
                with self.subTest(items=items), self.assertRaises(web.HTTPBadRequest):
                    check(tools,items)
        for choice in [dict(type='mcp',name='forecast'),dict(type='function',name='mcp__weather__forecast')]:
            with self.assertRaises(web.HTTPBadRequest):
                check([group],tool_choice=choice)

    def test_files_require_the_exact_registered_pair_and_keep_mixed_history(self):
        fn=dict(type='function',name='open_document',parameters=dict(type='object'))
        group=dict(type='namespace',name='mcp__files',tools=[fn])
        weather=dict(group,name='mcp__weather',tools=[dict(fn,name='forecast')])
        call=dict(type='function_call',namespace='mcp__files',name='open_document',call_id='file1',arguments='{}')
        sky=dict(call,namespace='mcp__weather',name='forecast',call_id='wx1')
        answer=dict(type='function_call_output',call_id='file1',output=[dict(type='input_text',text='Choose')])
        completed=[call,sky,dict(answer,call_id='wx1'),answer]
        def check(tools,items=completed,**more):
            msg=packet()
            msg['body'].update(tools=tools,input=items,**more)
            self.assertEqual(json.loads(decode(json.dumps(msg).encode(),msg['requestId'])),msg['body'])
        for tools in [[],[group],[weather],[group,weather]]:
            check(tools)
        for tools in [[fn],[group,group],[dict(group,name='mcp__weather')],[dict(weather,name='mcp__files')],
                      [dict(group,name='mcp__other')],[dict(group,name='mcp__codex_tui')],[dict(group,tools=[dict(fn,name='delete')])]]:
            with self.assertRaises(web.HTTPBadRequest):
                check(tools)
        for items in [[call],[answer],[call,call,answer],[call,answer,answer],[call,dict(answer,call_id='unknown')],
                      [dict(call,namespace='mcp__weather'),answer],[call,dict(answer,name='forecast')],
                      [dict(call,name='forecast'),answer],[call,dict(answer,output=[picture()])]]:
            with self.assertRaises(web.HTTPBadRequest):
                check([group,weather],items)
        with self.assertRaises(web.HTTPBadRequest):
            check([group],tool_choice=dict(type='function',name='open_document'))

    def test_photocraft_copy_preserves_identity_and_requires_one_text_return(self):
        flip = dict(type='function',name='flip_copy',parameters=dict(type='object',
                    properties=dict(file=dict(type='string'),output=dict(type='string')),
                    required=['file','output'],additionalProperties=False))
        group = dict(type='namespace',name='mcp__photocraft',tools=[flip])
        call = dict(type='function_call',namespace=group['name'],name=flip['name'],call_id='photo1',
                    arguments='{"file":"/workspace/Pictures/Board.png","output":"Mirror.png"}')
        output = dict(type='function_call_output',call_id='photo1',output='Saved a PNG copy')
        def verify(tools,events):
            msg=packet()
            msg['body'].update(tools=tools,input=events)
            self.assertEqual(json.loads(decode(json.dumps(msg).encode(),msg['requestId'])),msg['body'])
        verify([group],[call,output])
        verify([],[call,output])
        vector=dict(group,name='mcp__vectorcraft')
        mirrored=dict(call,namespace=vector['name'],call_id='vector1',
                      arguments='{"file":"/workspace/Pictures/Flag.svg","output":"Mirror.svg"}')
        verify([vector,group],[call,output,mirrored,dict(output,call_id='vector1')])
        with self.assertRaises(web.HTTPBadRequest):
            verify([vector,group],[mirrored,output])
        for tools in [[flip],[dict(group,tools=[flip,flip])],[dict(group,name='mcp__files')],
                      [dict(group,tools=[dict(flip,name='save')])]]:
            with self.assertRaises(web.HTTPBadRequest):
                verify(tools,[])
        for events in [[call],[call,output,call,output],[dict(call,namespace='mcp__files'),output],
                       [call,dict(output,call_id='photo2')],[call,dict(output,output=[picture()])]]:
            with self.assertRaises(web.HTTPBadRequest):
                verify([group],events)

    def test_audio_conversion_accepts_complete_files_group_and_previous_open_only(self):
        original = dict(type='function',name='open_document',parameters=dict(type='object'))
        convert = dict(type='function',name='convert_audio',parameters=dict(type='object',
                       properties=dict(file=dict(type='string'),output=dict(type='string')),
                       required=['file','output'],additionalProperties=False))
        group = dict(type='namespace',name='mcp__files',tools=[convert,original])
        call = dict(type='function_call',namespace='mcp__files',name='convert_audio',
                    call_id='audio1',arguments='{"file":"/workspace/Audio/Meeting.wav","output":"Meeting.flac"}')
        output = dict(type='function_call_output',call_id='audio1',output='Saved a copy')
        def verify(tools,events):
            msg=packet()
            msg['body'].update(tools=tools,input=events)
            self.assertEqual(json.loads(decode(json.dumps(msg).encode(),msg['requestId'])),msg['body'])
        for tools in [[group],[dict(group,tools=[original,convert])],[dict(group,tools=[original])],[]]:
            verify(tools,[call,output])
        for tools in [[convert],[dict(group,tools=[convert])],[dict(group,tools=[convert,convert])],
                      [dict(group,tools=[original,dict(convert,name='transcode')])],
                      [dict(group,name='mcp__weather')]]:
            with self.assertRaises(web.HTTPBadRequest):
                verify(tools,[])
        for events in [[call],[call,output,call,output],[dict(call,namespace='mcp__desktop'),output],
                       [call,dict(output,name='open_document')],[call,dict(output,output=[picture()])]]:
            with self.assertRaises(web.HTTPBadRequest):
                verify([group],events)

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
            for op in ['history-list','stop','authorize','receipt','history-read','history-save','history-delete','history-name','history-goal']:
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


    def test_naming_and_goals_require_this_run_to_open_or_create_the_thread(self):
        broker=Qcodex(lambda *_:True,ORIGIN,None,secrets.token_bytes(32))
        use,run=enter(broker)
        events=[]
        def dispatch(owner,op,data):
            events.append((op,data.get('path')))
            return {'createdThread': op=='history-save' and data.get('path')=='new'}
        broker.history=SimpleNamespace(dispatch=dispatch)
        def name(path,allowed):
            for operation in ('history-name','history-goal'):
                n=len(events)
                if allowed:
                    use(operation,run=run,path=path)
                    self.assertEqual(events[n:],[(operation,path)])
                else:
                    with self.assertRaises(web.HTTPForbidden):
                        use(operation,run=run,path=path)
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

    def test_legacy_append_pins_the_run_generation_and_cannot_adopt_a_goal(self):
        broker=Qcodex(lambda *_:True,ORIGIN,None,secrets.token_bytes(32))
        use,run=enter(broker)
        generation=run_id()
        def dispatch(owner,op,data):
            if op=='history-read':
                return {'nameVersion':generation}
            self.assertEqual(op,'history-save')
            self.assertEqual(data['nameVersion'],generation)
            self.assertIsNone(data['goalVersion'])
            return {'nameVersion':generation}
        broker.history=SimpleNamespace(dispatch=dispatch)
        fields=dict(run=run,path='old',expected='a'*64)
        with self.assertRaises(web.HTTPConflict):
            use('history-save',**fields)
        use('history-read',**fields)
        use('history-save',**fields)
        other,second=enter(broker)
        with self.assertRaises(web.HTTPConflict):
            other('history-save',**(fields | {'run':second}))


class Proxy(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.live=True
        self.calls=[]
        self.sent=asyncio.Event()
        self.cancelled=asyncio.Event()
        self.allow=asyncio.Event()
        self.status=200
        self.refusals=[]
        self.rid=run_id()
        async def upstream(request):
            self.calls.append((dict(request.headers),await request.json()))
            self.sent.set()
            if self.refusals:
                code,rid=self.refusals.pop(0)
                headers={'Retry-After':'2'}
                if rid:
                    headers['X-Request-ID']=rid
                return web.json_response({'error':{'code':code}},status=429,headers=headers)
            if hasattr(self,'validation'):
                return web.Response(status=400,**self.validation)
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
        api=web.Application(client_max_size=MAX_BYTES+1)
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

    def issue(self,data=None,pad_to=0):
        data=data or packet()
        self.call=data['requestId']
        self.raw=json.dumps(data).encode().ljust(pad_to)
        ticket=self.use('authorize',run=self.run,call=self.call,digest=hashlib.sha256(self.raw).hexdigest())['ticket']
        return {'Origin':ORIGIN,'Content-Type':'application/json','X-WebOS-Qcodex':ticket}

    async def test_canonical_weather_history_is_forwarded_once_with_its_original_binding(self):
        group=dict(type='namespace',name='mcp__weather',tools=[
            dict(type='function',name='forecast',parameters=dict(type='object'))])
        call=dict(type='function_call',namespace='mcp__weather',name='forecast',call_id='first',arguments='{}')
        result=dict(type='function_call_output',call_id='first',output=[dict(type='input_text',text='Fixture')])
        self.allow.set()
        for bad in [[result],[call,dict(result,call_id='second')],[call,dict(result,output=[picture()])],
                    [dict(call,name='update_settings'),result]]:
            data=packet()
            data['body'].update(tools=[group],input=bad)
            headers=self.issue(data)
            response=await self.client.post(PATH,data=self.raw,headers=headers)
            self.assertEqual(response.status,400)
            self.assertEqual(self.calls,[])
        data=packet()
        data['body'].update(tools=[group],input=[call,result])
        headers=self.issue(data)
        response=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(response.status,200)
        await response.read()
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][1]['tools'],[group])
        self.assertEqual(self.calls[0][1]['input'],[call,result])
        retry=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertNotEqual(retry.status,200)
        self.assertEqual(len(self.calls),1)

    async def test_remote_images_never_reach_billing_or_the_provider(self):
        data=packet()
        data['body']['input'][0]['content']=[dict(picture(),image_url='https://images.invalid/photo')]
        with patch.object(self.broker.billing,'credential') as key:
            headers=self.issue(data)
            response=await self.client.post(PATH,data=self.raw,headers=headers)
            self.assertEqual(response.status,400)
            key.assert_not_called()
        self.assertFalse(self.calls)
        self.assertEqual(self.use('receipt',run=self.run,call=self.call)['cc'],0)

    async def test_embedded_image_does_not_reduce_the_output_budget_by_byte_count(self):
        data=packet()
        data['body']['input'][0]['content']=[picture()]
        self.broker.statement=lambda sub,**kw:{'available':'900000' if sub=='alpha' else '0'}
        headers=self.issue(data)
        self.allow.set()
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(resp.status,200)
        await resp.read()
        self.assertEqual(self.calls[0][1]['input'],data['body']['input'])
        self.assertNotIn('max_output_tokens',self.calls[0][1])

    @unittest.skipUnless(os.getenv('QCODEX_TEST_LARGE')=='1','opt in to the 128 MiB boundary test')
    async def test_full_request_limit_at_loopback(self):
        self.allow.set()
        headers=self.issue(pad_to=MAX_BYTES)
        resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(resp.status,200)
        await resp.read()
        self.assertEqual(len(self.calls),1)

    async def test_next_turn_may_start_immediately_after_stream_eof(self):
        headers=self.issue()
        async with self.client.post(PATH,data=self.raw,headers=headers) as first:
            self.assertEqual(first.status,200)
            self.assertEqual(await first.content.readline(),b'data: first\n')
            with self.assertRaises(web.HTTPTooManyRequests):
                self.issue()
            self.allow.set()
            self.assertTrue((await first.read()).endswith(b'data: second\n\n'))
            second=self.issue()
        async with self.client.post(PATH,data=self.raw,headers=second) as reply:
            self.assertEqual(reply.status,200)
            self.assertEqual(await reply.read(),b'data: first\n\ndata: second\n\n')
        self.assertEqual(len(self.calls),2)
        first_headers,next_headers=(headers for headers,_ in self.calls)
        self.assertNotEqual(first_headers['Idempotency-Key'],next_headers['Idempotency-Key'])
        self.assertNotEqual(first_headers['X-WebOS-QCodex-Turn'],next_headers['X-WebOS-QCodex-Turn'])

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
        self.assertNotIn('max_output_tokens',body)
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

    async def test_validation_hint_is_a_location_only(self):
        template = 'Responses input[11].custom_tool_call_output.call_id does not match a pending call. Correct the item before retrying.'
        details = {'message':template,'type':'invalid_request_error','code':'webos_invalid_request'}
        hint = 'input.11.custom_tool_call_output.call_id'
        def problem(text=template, **opts):
            return json.dumps({'error':{**details,'message':text,**opts}}).encode()
        for raw,kind,encoding,expected in (
                (problem(),'application/json',None,hint),
                (problem('Responses input[0].reasoning has no reasoning text. Correct the item before retrying.'),'application/json',None,'input.0.reasoning'),
                (problem('Chat Completions messages[4095].assistant has no text, reasoning or tool calls.'),'application/json',None,'chat.4095.assistant'),
                (problem(template.replace('[11]', '[4096]')),'application/json',None,None),
                (problem(template.replace('[11]', '[01]')),'application/json',None,None),
                (problem(template.replace('custom_tool_call_output','message')),'application/json',None,None),
                (problem(template+' private'),'application/json',None,None),
                (problem(template.replace('does not match a pending call','private')),'application/json',None,None),
                (problem(code='other'),'application/json',None,None),
                (problem(type='other'),'application/json',None,None),
                (problem(),'text/plain',None,None),
                (problem(),'application/json','identity',None),
                (problem()+b' '*4096,'application/json',None,None),
                (b'{"error":null,'+problem()[1:],'application/json',None,None),
                (b'{"error":null}','application/json',None,None),
                (b'\xff','application/json',None,None)):
            with self.subTest(raw=raw[:80],kind=kind,encoding=encoding):
                head = {'Content-Encoding':encoding} if encoding else {}
                self.validation = dict(body=raw,content_type=kind,headers=head)
                headers=self.issue()
                before=len(self.calls)
                async with self.client.post(PATH,data=self.raw,headers=headers) as response:
                    self.assertEqual(response.status,400)
                    self.assertEqual(response.headers.get('X-WebOS-Qcodex-Error'),expected)
                    self.assertEqual(await response.json(),{'error':'The request could not be completed.'})
                    self.assertEqual(len(self.calls),before+1)
                self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))

    async def test_busy_and_credit_errors_have_no_hidden_retry(self):
        for status in (402,429):
            self.status=status
            headers=self.issue()
            resp=await self.client.post(PATH,data=self.raw,headers=headers)
            self.assertEqual(resp.status,status)
            self.assertNotIn('private',await resp.text())
            self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=0))
        self.assertEqual(len(self.calls),2)

    async def test_waits_only_for_confirmed_unserved_attempts(self):
        first,second=run_id(),run_id()
        self.refusals=[('tier_busy',first),('tier_busy',second)]
        seen=[]
        def refused(owner,retry,rid):
            seen.append((owner,retry,str(rid)))
            return True
        self.broker.billing.refused_before_generation=refused
        self.allow.set()
        with patch('webos_qcodex.BUSY_DELAYS',(.02,.03)):
            headers=self.issue()
            resp=await self.client.post(PATH,data=self.raw,headers=headers)
        self.assertEqual(resp.status,200)
        await resp.read()
        self.assertEqual(len(self.calls),3)
        key=self.calls[0][0]['Idempotency-Key']
        self.assertEqual(seen,[('alpha',key,first),('alpha',key,second)])
        for header,body in self.calls:
            self.assertEqual(header,self.calls[0][0])
            self.assertEqual(body,self.calls[0][1])
        self.assertEqual(resp.headers.get('X-Request-ID'),self.rid)
        self.assertEqual(self.use('receipt',run=self.run,call=self.call),dict(pending=False,cc=14))

    async def test_refusal_is_bounded_and_uncertainty_is_final(self):
        with patch('webos_qcodex.BUSY_DELAYS',(.01,.01)):
            for code,rid,proof,expected in [('tier_busy',None,True,1),('account_busy',run_id(),True,1),
                    ('tier_busy',run_id(),False,1),('tier_busy',run_id(),True,3)]:
                self.broker.billing.refused_before_generation=lambda *_:proof
                self.refusals=[(code,rid)]*4
                headers=self.issue()
                before=len(self.calls)
                resp=await self.client.post(PATH,data=self.raw,headers=headers)
                self.assertEqual(resp.status,429)
                self.assertEqual(len(self.calls)-before,expected)
                await resp.read()

    async def test_stop_cancels_a_pending_busy_wait(self):
        self.refusals=[('tier_busy',run_id())]
        self.broker.billing.refused_before_generation=lambda *_:True
        self.allow.set()
        with patch('webos_qcodex.BUSY_DELAYS',(.25,)):
            headers=self.issue()
            client=asyncio.create_task(self.client.post(PATH,data=self.raw,headers=headers))
            await asyncio.wait_for(self.sent.wait(),3)
            await asyncio.sleep(.04)
            self.use('stop',run=self.run)
            await asyncio.gather(client,return_exceptions=True)
            await asyncio.sleep(.3)
        self.assertEqual(len(self.calls),1)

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
            self.assertFalse(billing.refused_before_generation('alpha','test-retry',request_id))
            refused=uuid4()
            with store.transaction() as db:
                db.execute("""INSERT INTO webos_inference.request(id,owner,key_id,model,retry_key,status,input_messages,input_chars,cc)
                    VALUES(%s,'alpha',%s,%s,'no-slot','tier_busy',1,20,0)""",(refused,kid,MODEL))
                db.execute('INSERT INTO webos_inference.meter_order VALUES (%s,NULL)',(refused,))
            self.assertFalse(billing.refused_before_generation('alpha','no-slot',refused))
            with store.transaction() as db:
                db.execute('UPDATE webos_inference.meter_order SET settled_at=now() WHERE request_id=%s',(refused,))
            self.assertTrue(billing.refused_before_generation('alpha','no-slot',refused))
            self.assertFalse(billing.refused_before_generation('alpha','other',refused))
            self.assertFalse(billing.refused_before_generation('beta','no-slot',refused))
            self.assertFalse(billing.refused_before_generation('alpha','no-slot',request_id))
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
