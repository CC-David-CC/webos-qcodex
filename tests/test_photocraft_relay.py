"""PhotoCraft relay compatibility, catalog generation and image receipts."""
import hashlib
import json
import os
from pathlib import Path
import unittest
from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.photocraft_catalog import PHOTOCRAFT, CATALOG_SHA256
from webos_qcodex.pdfcraft_catalog import PDFCRAFT

NS = 'mcp__photocraft'


class PhotoCraft(unittest.TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return json.loads(decode(json.dumps(data).encode(), data['requestId']))

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_both_reviewed_catalogs_and_no_arbitrary_partial_group(self):
        full = group(NS, PHOTOCRAFT)
        old = group(NS, ['flip_copy'])
        self.send([full])
        self.send([old])
        self.send([full, group('mcp__vectorcraft', ['flip_copy']), group('mcp__pdfcraft', PDFCRAFT)])
        self.refused([full, old])
        for key in PHOTOCRAFT:
            with self.subTest(key=key):
                self.refused([member(key)])
                self.refused([group(NS, PHOTOCRAFT - {key})])
                self.refused([group(NS, (PHOTOCRAFT - {key}) | {'arbitrary_method'})])
                self.send([], pair(key, 'done', NS))

    def test_only_paired_image_calls_and_exact_namespaces(self):
        full = group(NS, PHOTOCRAFT)
        for name in PHOTOCRAFT:
            reply = pair(name, [picture()], NS)
            if name in ('ui_screenshot', 'render_preview'):
                self.send([full], reply)
                self.send([], reply)
            else:
                self.refused([full], reply)
            self.refused([full], reply[:1])
        mixed = pair('render_preview', [picture()], NS, 'a') + pair('render_preview', [picture()], 'mcp__pdfcraft', 'b')
        self.send([], mixed)
        mixed[1]['namespace'] = 'mcp__pdfcraft'
        self.refused([], mixed)
        self.refused([full], pair('doc_save', [picture()], NS))
        self.refused([full], pair('doc_export', 'ok', 'mcp__vectorcraft'))

    @unittest.skipUnless(os.getenv('PHOTOCRAFT_MCP_CATALOG'), 'supply packaged mcp-tools.json')
    def test_complete_packaged_tool_schema(self):
        raw = Path(os.environ['PHOTOCRAFT_MCP_CATALOG']).read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), CATALOG_SHA256)
        catalog = json.loads(raw)
        self.assertEqual({tool['name'] for tool in catalog}, PHOTOCRAFT)
        tools = [dict(type='namespace',name=NS,tools=[
            dict(type='function',name=t['name'],parameters=t['inputSchema'],description=t['description'])
            for t in catalog])]
        out = self.send(tools)
        self.assertEqual(out['tools'], tools)
