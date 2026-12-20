"""Match a design operation to its authenticated application namespace."""
import json
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.pdfcraft_catalog import PDFCRAFT
from webos_qcodex.solidcraft_catalog import SOLIDCRAFT

NS = 'mcp__solidcraft'


class SolidCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_account_catalog(self):
        self.assertEqual(SOLIDCRAFT, {'new_design', 'open', 'execute', 'inspect_design',
                                     'measure', 'undo', 'redo', 'save'})
        solid = group(NS, SOLIDCRAFT)
        self.send([group(), group('mcp__pdfcraft', PDFCRAFT), solid])
        self.refused([solid, solid])
        for key in SOLIDCRAFT:
            with self.subTest(name=key):
                self.refused([group(NS, SOLIDCRAFT - {key})])
                self.refused([group(NS, (SOLIDCRAFT - {key}) | {'batch'})])
                self.refused([member(key)])
                self.refused([], pair(key, [picture()], NS))
                self.send([], pair(key, 'done', NS))

    def test_namespace_replay(self):
        history = (pair('execute', '1', NS, 'a') + pair('execute', '2', NS, 'b')
                   + pair('measure', '3', NS, 'c') + pair('save', '4', NS, 'd'))
        self.send([group(NS, SOLIDCRAFT)], history)
        for index, field, bad in ((0, 'namespace', 'mcp__desktop'), (3, 'call_id', 'a'),
                                  (5, 'namespace', 'mcp__gridcraft'), (7, 'name', 'open')):
            with self.subTest(index=index):
                altered = [dict(item) for item in history]
                altered[index][field] = bad
                self.refused([], altered)
        self.refused([], history[:-1])
        self.refused([], history + history)
