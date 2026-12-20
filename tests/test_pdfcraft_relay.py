"""Exercise the complete signed PDF group, including schema-only link names."""
import json
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.pdfcraft_catalog import PDFCRAFT

NS = 'mcp__pdfcraft'
PREVIEWS = {'page_render', 'render_preview', 'model_render', 'comment_image_preview', 'ui_screenshot'}


class PdfCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_full_group(self):
        self.assertEqual(len(PDFCRAFT), 150)
        self.assertTrue(PREVIEWS | {'doc_save_copy', 'doc_open', 'text_find', 'page_show',
                                    'undo_human_edit'} <= PDFCRAFT)
        pdf = group(NS, PDFCRAFT)
        self.send([group(), pdf])
        self.refused([pdf, pdf])
        self.refused([group(NS, PDFCRAFT - {'undo_human_edit'})])
        self.refused([member('doc_open')])
        pdf['tools'][0] = pdf['tools'][-1]
        self.refused([pdf])

    def test_schema_field_only(self):
        pdf = group(NS, PDFCRAFT)
        fields = {m['name']: m['parameters']['properties'] for m in pdf['tools']}
        for key in ('link_add', 'link_edit'):
            fields[key]['url'] = {'type': 'string'}
        self.send([pdf])
        for key in ('link_add', 'link_edit'):
            for value in ('https://example.invalid', {'type': 'string', 'default': 'x'}, {'type': 'number'}):
                fields[key]['url'] = value
                self.refused([pdf])
            fields[key]['url'] = {'type': 'string'}
            fields[key]['hidden'] = {'url': {'type': 'string'}}
            self.refused([pdf])
            del fields[key]['hidden']
        fields['doc_open']['url'] = {'type': 'string'}
        self.refused([pdf])
        word = group()
        word['tools'][0]['parameters']['properties']['url'] = {'type': 'string'}
        self.refused([word])

    def test_page_images_belong_to_one_call(self):
        for name in PDFCRAFT:
            with self.subTest(name=name):
                history = pair(name, [picture()], NS)
                if name in PREVIEWS:
                    self.send([], history)
                else:
                    self.refused([], history)
        self.refused([], pair('ui_screenshot', [picture()], 'mcp__gridcraft'))
        history = pair('page_render', [picture()], NS, 'a') + pair('doc_save_copy', 'copied', NS, 'b')
        self.send([], history)
        history[1]['call_id'] = 'b'
        self.refused([], history)
