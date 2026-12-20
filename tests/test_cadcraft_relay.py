"""Match a drawing operation to its authenticated application namespace."""
import json
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.pdfcraft_catalog import PDFCRAFT
from webos_qcodex.solidcraft_catalog import SOLIDCRAFT

NS = 'mcp__cadcraft'


class CadCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_account_catalog(self):
        tools = {'new_drawing', 'open', 'inspect_drawing', 'execute', 'save'}
        cad = group(NS, tools)
        self.send([group(), group('mcp__pdfcraft', PDFCRAFT), group('mcp__solidcraft', SOLIDCRAFT), cad])
        self.refused([cad, cad])
        for key in tools:
            with self.subTest(name=key):
                self.refused([group(NS, tools - {key})])
                self.refused([group(NS, (tools - {key}) | {'batch'})])
                self.refused([member(key)])
                self.refused([], pair(key, [picture()], NS))
                self.send([], pair(key, 'done', NS))

    def test_namespace_replay(self):
        history = (pair('execute', '1', NS, 'a') + pair('execute', '2', NS, 'b')
                   + pair('inspect_drawing', '3', NS, 'c') + pair('save', '4', NS, 'd'))
        self.send([group(NS, {'new_drawing', 'open', 'inspect_drawing', 'execute', 'save'})], history)
        for index, field, bad in ((0, 'namespace', 'mcp__desktop'), (3, 'call_id', 'a'),
                                  (5, 'namespace', 'mcp__gridcraft'), (7, 'name', 'open')):
            with self.subTest(index=index):
                altered = [dict(item) for item in history]
                altered[index][field] = bad
                self.refused([], altered)
        self.refused([], history[:-1])
        self.refused([], history + history)

    def test_opencadstudio_browser_only(self):
        studio = 'mcp__opencadstudio'
        names = {'new_drawing', 'open', 'inspect_drawing', 'execute', 'save'}
        both = [group(NS, names), group(studio, names)]
        history = pair('execute', '1', NS, 'a') + pair('execute', '2', studio, 'b')
        self.send(both, history)
        self.refused(both + [group(studio, names)])
        self.refused(both, history + pair('execute', '3', studio, 'a'))
        self.refused(both, pair('ocs_execute', 'done', studio))
        for name in names:
            self.refused([group(studio, names - {name})])
            self.refused([group(studio, names | {'ocs_read'})])
            self.refused(both, pair(name, [picture()], studio))
            self.send(both, pair(name, 'done', studio))
