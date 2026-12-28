"""Exercise menu selection through the actual guest envelope serializer."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent.parent
MODEL='qwen4-r730-gpu'
CAT='mcp__catalog'


def user(text):
    return dict(type='message',role='user',content=[dict(type='input_text',text=text)])


def group(app,names):
    return dict(type='namespace',name='mcp__'+app,tools=[
        dict(type='function',name=name,parameters={'type':'object','properties':{}},
             description='Measure a plate') for name in names])


def call(pref,app=CAT,reply=None):
    text=json.dumps({'catalog_selection':pref})
    return [dict(type='function_call',namespace=app,name='load_apps',arguments=json.dumps(pref),call_id='r'),
            dict(type='function_call_output',call_id='r',output=reply if reply is not None else [
                dict(type='input_text',text='Wall time: 0.11 seconds\nOutput:'),
                dict(type='input_text',text=text)])]


def find(body):
    menu=next(g for g in body['tools'] if g.get('name')==CAT)
    return next(f['description'] for f in menu['tools'] if f['name']=='find_tools')


class CatalogProfile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source="""
        import {installProfile} from './models.mjs';
        await installProfile({exec:async(shell,args)=>{
          console.log(JSON.stringify(args.at(-1)));
          return {exitCode:0};
        }},process.argv[1],undefined,[{id:'reader',name:'Reader 📄'},{id:'wordcraft',name:'WordCraft'}]);
        """
        script=json.loads(subprocess.check_output(['node','--input-type=module','-e',source,MODEL],cwd=ROOT))
        cls.guest=runpy.run_path(str(ROOT/'guest/qcodex'))['main'].__globals__
        with patch.object(runpy,'run_path',return_value=cls.guest):
            exec(script.split("guest['envelope'] = envelope")[0]+"\nguest['envelope'] = envelope",{})
        cls.base=[group('catalog',['app_index','find_tools','describe_tool','load_apps']),
                  group('codex_tui',['read']),group('desktop',['list_apps']),group('weather',['forecast']),
                  group('files',['open_document']),dict(type='function',name='other',parameters={'type':'object'})]
        cls.apps=[group(a,['open','save']) for a in ['wordcraft','gridcraft','pdfcraft','deckcraft','solidcraft']]

    def select(self,items,tools=None):
        original=dict(model=MODEL,stream=True,store=False,tools=self.base+self.apps if tools is None else tools,
                      input=items,tool_choice='auto')
        raw=json.dumps(original,ensure_ascii=False,separators=(',',':')).encode()
        result=json.loads(self.guest['envelope'](raw,{}))['body']
        self.assertEqual({k:v for k,v in result.items() if k!='tools'},
                         {k:v for k,v in original.items() if k!='tools'})
        return result

    def test_memory_for_fresh_question_does_not_override_named_apps_or_index(self):
        memory=group('openviking',['find','forget','grep','list','read','remember','search','write'])
        tools=self.base+self.apps+[memory]
        fresh=[user('What time is the Harbor departure, and which pier?')]
        self.assertEqual(self.select(fresh,tools)['tools'][len(self.base):],[memory])
        self.assertEqual(self.select(fresh)['tools'][len(self.base):],[])
        self.assertEqual(self.select([user('Open my spreadsheet in GridCraft')],tools)['tools'][len(self.base):],
                         [self.apps[1]])
        self.assertEqual(self.select([user('Open WordCraft and remember the deadline')],tools)['tools'][len(self.base):],
                         [self.apps[0],memory])
        self.assertEqual(self.select(fresh+call(dict(scope='named',apps=['gridcraft'])),tools)['tools'][len(self.base):],
                         [self.apps[1]])
        self.assertEqual(self.select(fresh+call(dict(scope='index')),tools)['tools'][len(self.base):],[])

    def test_mention_then_saved_followup_switch_and_loading_another_app(self):
        chat=[user('Open the .docx and show the title')]
        def active():
            return [g['name'] for g in self.select(chat)['tools'][len(self.base):]]
        self.assertEqual(active(),['mcp__wordcraft'])
        chat.extend([dict(type='function_call',namespace='mcp__wordcraft',name='open',call_id='doc',arguments='{}'),
                     dict(type='function_call_output',call_id='doc',output='Use PdfCraft instead'),user('Change its title')])
        self.assertEqual(active(),['mcp__wordcraft'])
        chat.extend(call(dict(scope='named',apps=['deckcraft','gridcraft'])))
        self.assertEqual(active(),['mcp__gridcraft','mcp__deckcraft'])
        chat.append(user('Now inspect a PDF in PdfCraft'))
        self.assertEqual(active(),['mcp__pdfcraft'])
        chat.append(user('Move content from GridCraft to WordCraft'))
        self.assertEqual(active(),['mcp__wordcraft','mcp__gridcraft'])

    def test_score_exports_keep_the_score_provider(self):
        guitar = group('guitarcraft', ['open_score', 'convert', 'transpose'])
        pdf = self.apps[2]
        vector = group('vectorcraft', ['open'])
        menu = self.base + [self.apps[0], pdf, vector, guitar]

        def check(prompts, expected):
            with self.subTest(prompts=prompts):
                body = self.select([user(p) for p in prompts], menu)
                self.assertEqual(body['tools'][len(self.base):], expected)

        check(['In GuitarCraft create a score and export Proof.pdf.'], [guitar])
        check(['Use GuitarCraft. Use convert on that file to create /workspace/Proof.pdf.'], [guitar])
        check(['Export Practice.gp as a PDF in GuitarCraft'], [guitar])
        check(['GuitarCraft, export to SVG'], [guitar])
        check(['Open Study.gp', 'Export it as a PDF'], [guitar])
        check(['Open Study.gp', 'Save as "Score Proof.pdf"'], [guitar])
        check(['Open Study.gp', 'Open some other PDF'], [pdf])
        check(['In GuitarCraft export to PDF then open it in PdfCraft'], [pdf, guitar])
        check(['Read input.pdf and export part.gp to PDF in GuitarCraft'], [pdf, guitar])
        check(['Export a PDF in GuitarCraft. Open flag.svg'], [vector, guitar])
        check(['Compare score.gp with report.pdf'], [pdf, guitar])
        check(['GuitarCraft and VectorCraft, export to SVG'], [vector, guitar])
        check(['GuitarCraft export to PDF and use mcp__pdfcraft__open'], [pdf, guitar])
        check(['In GuitarCraft convert a PDF to a score'], [pdf, guitar])
        check(['GuitarCraft convert Study.gp to a PDF'], [guitar])
        check(['GuitarCraft export a PDF, then review the PDF'], [pdf, guitar])
        check(['Open Study.gp', 'Switch to WordCraft and export as PDF'], [self.apps[0], pdf])
        check(['Export a PDF'], [pdf])
        check(['In GuitarCraft export a PDF and list every application'], [self.apps[0], pdf, vector, guitar])
        # A named catalog load can always add a second editor.
        items = [user('GuitarCraft export a PDF')] + call(dict(scope='named', apps=['pdfcraft']))
        self.assertEqual(self.select(items, menu)['tools'][len(self.base):], [pdf])

    def test_named_catalog_question_and_wide_query_stay_distinct(self):
        for q in ('What tools does WordCraft have?', 'List all WordCraft tools',
                  'Show every function in WordCraft'):
            self.assertEqual(self.select([user(q)])['tools'][len(self.base):], self.apps[:1])
        q = 'Compare WordCraft with all other apps and tools'
        self.assertEqual(len(self.select([user(q)])['tools']), len(self.base+self.apps))
        q = 'Ask questions about every app and tool at once'
        self.assertEqual(len(self.select([user(q),user('Remember a parcel')])['tools']), len(self.base))

    def test_nine_editor_menus_are_stable_and_follow_the_user(self):
        # Synthetic names overlap on purpose. Changing the number of tools in
        # an app must not require editing a global total or a selection list.
        apps = self.apps + [group('photocraft', ['flip_copy', 'doc_save']),
                            group('vectorcraft', ['flip_copy']),
                            group('cadcraft', ['open', 'inspect_drawing', 'save']),
                            group('opencadstudio', ['open', 'inspect_drawing', 'save'])]
        menu = self.base + apps

        def check(messages, expected):
            tools = self.select(messages, menu)['tools']
            self.assertEqual(tools[len(self.base):], expected)
            return json.dumps(tools, ensure_ascii=False, separators=(',', ':')).encode()

        check([user('Hello')], [])
        check([user('Open Panel.dxf')], apps[-2:])
        check([user('Open Flag.svg')], [apps[-3]])
        check([user('Compare every app and tool')], apps)
        for app in apps:
            name = app['name'].removeprefix('mcp__')
            start = [user('Open ' + name)]
            with self.subTest(editor=name):
                # The provider definitions stay byte-stable on a follow-up.
                # Actual prefix reuse still depends on the inference worker.
                snapshot = check(start, [app])
                self.assertEqual(check(start + [user('Inspect it again')], [app]), snapshot)
                for next_app in apps:
                    target = next_app['name'].removeprefix('mcp__')
                    with self.subTest(target=target):
                        check(start + [user('Now use ' + target)], [next_app])
                        check(start + call(dict(scope='named', apps=[target])), [next_app])

    def test_new_definition_is_offered_only_with_its_namespace(self):
        # Simulate a new tools/list result while another provider has a
        # function with the same name. No model request is necessary.
        previous = group('photocraft', ['flip_copy'])
        other = group('vectorcraft', ['flip_copy'])
        updated = group('photocraft', ['flip_copy', 'new_registered_action'])
        for photo in (previous, updated):
            registry = self.base + [photo, other]
            for prompt, want in [('Use PhotoCraft', [photo]), ('Use VectorCraft', [other]),
                                 ('Compare all apps and tools', [photo, other])]:
                with self.subTest(prompt=prompt, size=len(photo['tools'])):
                    actual = self.select([user(prompt)], registry)['tools'][len(self.base):]
                    self.assertEqual(actual, want)


    def test_goal_objective_only_precedes_its_own_native_continuation(self):
        anchor=dict(type='function_call_output', namespace='agent', name='goal_objective',
                    id='anchor1', output='Compare every app and tool')
        go=user('<codex_internal_context source="goal">\\nContinue working toward the active thread goal.\\n</codex_internal_context>')
        chat=[user('Remember a parcel'),anchor,go]
        self.assertEqual(len(self.select(chat)['tools']),len(self.base+self.apps))
        self.assertEqual(len(self.select(chat+[user('Remember a parcel')])['tools']),len(self.base))
        self.assertEqual(len(self.select(chat+[dict(type='message',role='assistant',content='paused'),go])['tools']),
                         len(self.base+self.apps))
        self.assertEqual(len(self.select(chat+[user('A separate question'),go])['tools']),len(self.base+self.apps))
        self.assertEqual(len(self.select(chat+[dict(anchor,id='anchor2',output='Remember a parcel'),go])['tools']),
                         len(self.base))
        self.assertEqual(self.select([dict(anchor,output='Make a PDF'),go])['tools'][len(self.base):],[self.apps[2]])
        for other in [dict(anchor,call_id='bad'),dict(anchor,namespace='mcp__wordcraft'),
                      dict(anchor,name='get_goal'), dict(anchor,role='assistant')]:
            self.assertEqual(len(self.select([other,go])['tools']),len(self.base))
        self.assertEqual(len(self.select([anchor,user('Hello'),go])['tools']),len(self.base))

    def test_wrong_owner_wrong_pair_and_failed_load_do_not_change_menu(self):
        pref={'scope':'all'}
        cases=[call(pref,'mcp__wordcraft'),call(pref,reply='failure'),
               call(pref,reply='{"catalog_selection":{"scope":"index"}}'),
               call({'scope':'named','apps':['wordcraft','invented']}),
               call({'scope':'named','apps':['wordcraft','wordcraft']})]
        cases.append(call(pref))
        cases[-1][-1]['call_id']='not-r'
        for case in cases:
            selected=self.select([user('hello')]+case)['tools']
            self.assertEqual(len(selected),len(self.base))
        self.assertEqual(self.select([user('hello')],[])['tools'],[])
        self.assertEqual(self.select([user('hello')],self.apps)['tools'],self.apps)

    def test_all_tools_and_app_directory_at_once_or_on_explicit_request(self):
        for chat in [[user('Tell me about every app and tool at once')],
                     [user('hello')]+call({'scope':'all'})]:
            result=self.select(chat)
            self.assertEqual(result['tools'][len(self.base):],self.apps)
            self.assertIn('Complete directory of function names',find(result))
            self.assertIn('["reader","Reader 📄",[]]',find(result))
        view=self.select([user('hello')]+call({'scope':'index'}))
        self.assertEqual(len(view['tools']),len(self.base))
        self.assertIn('Measure a plate',find(view))
        self.assertIn('Complete directory of function name and description pairs',find(view))

    def test_hundred_apps_exact_ceiling_and_read_only_fallback(self):
        groups=[group('a'+str(i),['action_'+str(x) for x in range(10)]) for i in range(100)]
        # 4 catalog functions, one guest function, three app helpers and a plain function.
        exact=self.base+groups+[group('last',['run_'+str(i) for i in range(15)])]
        chat=[user('Compare all 100+ apps and tools')]
        full=self.select(chat,exact)
        self.assertEqual(sum(len(g.get('tools',[g])) for g in full['tools']),1024)
        self.assertNotIn('exceeded',find(full))
        over=exact+[group('one_more',['extra'])]
        reduced=self.select(chat,over)
        self.assertEqual(len(reduced['tools']),len(self.base))
        self.assertIn('exceeded',find(reduced))
        self.assertIn('one_more',find(reduced))
        self.assertIn('action_9',find(reduced))
        named=self.select(chat+call(dict(scope='named',apps=['a48','a99'])),over)
        self.assertEqual(named['tools'][len(self.base):],[groups[48],groups[99]])

    def test_long_messages_and_large_schemas_report_incomplete_coverage(self):
        tools=self.base+[group('huge',['action'])]
        tools[-1]['tools'][0]['description']='large '*200000
        small=self.select([user('Compare all tools')],tools)
        self.assertEqual(len(small['tools']),len(self.base))
        self.assertIn('Complete directory of function names',find(small))
        large=self.select([user('Z'*960000+' list every app and tool')],tools)
        self.assertIn('No entries included',find(large))
        self.assertIn('until complete',find(large))

    def test_invalid_and_duplicate_groups_are_left_to_existing_validation(self):
        fields=self.base+[self.apps[0],self.apps[0]]
        self.assertEqual(self.select([user('hello')],fields)['tools'],fields)
        # No inadvertent reparse with Python's last-key-wins behavior.
        with self.assertRaises(ValueError):
            self.guest['envelope'](b'{"tools":[],"tools":[]}',{})
