"""Keep slide names, history and image results scoped to their actual calls."""
import json
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.deckcraft_catalog import DECKCRAFT
from webos_qcodex.gridcraft_catalog import GRIDCRAFT

NS = 'mcp__deckcraft'


class DeckCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_registry_requires_current_participant_history(self):
        self.assertEqual(len(DECKCRAFT), 27)
        self.assertTrue({'undo_human_edit', 'save_presentation', 'inspect_slide'} <= DECKCRAFT)
        slides = group(NS, DECKCRAFT)
        self.send([group(), group('mcp__gridcraft', GRIDCRAFT), slides])
        self.refused([slides, slides])
        self.refused([group(NS, DECKCRAFT - {'undo_human_edit'})])
        self.refused([group(NS, (DECKCRAFT - {'render_slide'}) | {'render_page'})])
        self.refused([group('mcp__wordcraft', DECKCRAFT)])
        self.refused([member('save_presentation')])
        self.refused([member('mcp__deckcraft__save_presentation')])

    def test_all_calls_and_image_scope(self):
        for name in DECKCRAFT:
            self.send([group(NS, DECKCRAFT)], pair(name, 'ok', NS))
            history = pair(name, [picture()], NS)
            if name in ('render_slide', 'screenshot'):
                self.send([], history)
            else:
                self.refused([], history)
        self.refused([], pair('render_page', [picture()], NS))
        self.refused([], pair('render_slide', [picture()], 'mcp__wordcraft'))

    def test_same_function_and_distinct_calls(self):
        history = (pair('screenshot', [picture()], NS, 'a')
                   + pair('screenshot', 'chart.png', 'mcp__gridcraft', 'b')
                   + pair('screenshot', [picture()], 'mcp__wordcraft', 'c')
                   + pair('screenshot', [picture()], NS, 'd'))
        self.send([], history)
        history[1]['namespace'] = 'mcp__wordcraft'
        self.refused([], history)
        history[1]['namespace'] = NS
        history[-1]['call_id'] = 'a'
        self.refused([], history)
