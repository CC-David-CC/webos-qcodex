"""Test the WordCraft group independently from the other application namespaces."""
from unittest import TestCase
import json
from aiohttp import web
from test_broker import packet, picture
from webos_qcodex import decode
from webos_qcodex.wordcraft_catalog import WORDCRAFT

NS = 'mcp__wordcraft'


def member(name):
    return dict(type='function', name=name, parameters=dict(type='object', properties={}))


def group(ns=NS, names=WORDCRAFT):
    return dict(type='namespace', name=ns, tools=[member(n) for n in sorted(names)])


def pair(name, output, ns=NS, call='wc'):
    return [dict(type='function_call', call_id=call, namespace=ns, name=name, arguments='{}'),
            dict(type='function_call_output', call_id=call, output=output)]


class WordCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_exact_native_names(self):
        self.assertTrue({'open_document', 'execute', 'undo_human_edit'} <= WORDCRAFT)
        self.send([group()])
        self.refused([group(), group()])
        self.refused([group(names=WORDCRAFT - {'execute'})])
        self.refused([group(names=(WORDCRAFT - {'execute'}) | {'word-history'})])
        duplicate = group()
        duplicate['tools'][0] = duplicate['tools'][1]
        self.refused([duplicate])

    def test_wordcraft_descriptors_require_the_wordcraft_namespace(self):
        for ns in ('mcp__deckcraft', 'mcp__pdfcraft', 'mcp__solidcraft', 'mcp__gridcraft'):
            self.refused([group(ns)])
            self.refused([], pair('save_document', 'ok', ns))
            if ns != 'mcp__solidcraft':
                self.refused([], pair('execute', 'ok', ns))

    def test_execute_requires_an_exact_wordcraft_or_solidcraft_pair(self):
        solid = 'mcp__solidcraft'
        history = pair('execute', 'updated', NS, 'word') + pair('execute', 'measured', solid, 'part')
        self.send([], history)
        for row, wrong in ((1, solid), (3, NS)):
            mixed = [dict(item) for item in history]
            mixed[row]['namespace'] = wrong
            self.refused([], mixed)

    def test_unrelated_scalar_commands(self):
        local = member('exec_command')
        local['parameters']['properties']['cmd'] = {'type': 'string'}
        self.send([local, group()], pair('exec_command', 'plain text', None, 'cmd'))
        self.refused([member('mcp__wordcraft__execute')])
        self.refused([member('execute')])

    def test_shared_function_name_is_qualified(self):
        files = group('mcp__files', ['open_document'])
        tools = [files, group()]
        history = pair('open_document', 'opened', 'mcp__files', 'f') + pair('open_document', 'ok')
        self.send(tools, history)
        history[1]['namespace'] = NS
        self.refused(tools, history)

    def test_previous_apps_and_local_helpers(self):
        tools = [group(), group('mcp__weather', ['forecast']), group('mcp__files', ['open_document']),
                 group('mcp__desktop', ['list_windows', 'list_apps', 'launch_app', 'focus_window', 'arrange_window']),
                 group('message_user', ['request_user_input']), group('goals', ['create_goal', 'get_goal', 'update_goal'])]
        self.send(tools, pair('forecast', 'ok', 'mcp__weather', 'wx') + pair('execute', 'updated'))

    def test_paired_images_are_limited_to_two_functions(self):
        images = [dict(type='input_text', text='page'), picture()]
        for name in WORDCRAFT:
            with self.subTest(name=name):
                if name in ('screenshot', 'render_page'):
                    self.send([group()], pair(name, images))
                    self.send([], pair(name, images))
                else:
                    self.refused([group()], pair(name, images))

    def test_cancelled_and_repeated_results(self):
        history = pair('screenshot', 'interrupted')
        self.send([group()], history)
        self.refused([group()], history + history[1:])
        self.refused([group()], history[:1])

    def test_image_still_validated(self):
        for url in ('https://example.invalid/preview.png', 'data:image/png;base64,AA=='):
            self.refused([group()], pair('render_page', [dict(type='input_image', image_url=url)]))

    def test_single_use_image_call(self):
        history = pair('screenshot', [picture()])
        self.refused([group()], history + history[1:])
        history[1]['call_id'] = 'different'
        self.refused([group()], history)

    def test_old_actions_and_nested_namespaces_stay_unavailable(self):
        for name in ('word-history', 'insert-text', 'read-document', 'select-text',
                     'format-selection', 'move-cursor'):
            self.refused([group()], pair(name, 'ok'))
        nested = group()
        nested['tools'][0] = group()
        self.refused([nested])
