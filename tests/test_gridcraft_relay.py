"""Offline signed transport tests for GridCraft and cross-app turns."""
import json
from unittest import TestCase

from aiohttp import web

from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode
from webos_qcodex.gridcraft_catalog import GRIDCRAFT


NS = 'mcp__gridcraft'


class GridCraft(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def refused(self, tools, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(tools, history)

    def test_complete_registry(self):
        self.assertEqual(len(GRIDCRAFT), 23)
        self.assertTrue({'open_workbook', 'write_range', 'save_workbook'} <= GRIDCRAFT)
        tools = group(NS, GRIDCRAFT)
        spec = next(item for item in tools['tools'] if item['name'] == 'set_cell')
        spec['parameters']['properties']['input'] = {
            'description': 'Typed input: number, text or =formula',
            'type': ['string', 'number', 'boolean']}
        self.send([group(), tools])
        self.refused([tools, tools])
        self.refused([group(NS, GRIDCRAFT - {'select'})])
        self.refused([group(NS, (GRIDCRAFT - {'select'}) | {'grid-set-cell'})])
        self.refused([group('mcp__wordcraft', GRIDCRAFT)])
        self.refused([member('set_cell')])
        self.refused([member('mcp__gridcraft__set_cell')])

    def test_all_tool_pairs(self):
        for name in GRIDCRAFT:
            self.send([group(NS, GRIDCRAFT)], pair(name, 'ok', NS, name))
            self.refused([], pair(name, 'ok', 'mcp__other', name))

    def test_same_names_have_different_owners(self):
        desktop = group('mcp__desktop', ['list_windows', 'list_apps', 'launch_app',
                                         'focus_window', 'arrange_window'])
        tools = [desktop, group(), group(NS, GRIDCRAFT)]
        history = (pair('list_windows', 'grid', NS, 'a')
                   + pair('list_windows', 'apps', 'mcp__desktop', 'b')
                   + pair('agent_folders', 'grid', NS, 'c')
                   + pair('agent_folders', 'text', 'mcp__wordcraft', 'd'))
        self.send(tools, history)
        history[1]['namespace'] = 'mcp__desktop'
        self.refused(tools, history)

    def test_screenshot_writes_a_local_file(self):
        self.send([], pair('screenshot', 'Chart.png', NS))
        self.refused([], pair('screenshot', [picture()], NS))
        self.send([], pair('screenshot', [picture()], 'mcp__wordcraft'))
