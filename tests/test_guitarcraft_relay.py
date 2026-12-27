"""The complete GuitarCraft registry is one signed application namespace."""
import json
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode


NS = 'mcp__guitarcraft'
NAMES = {'new_score', 'open_score', 'score_info', 'list_commands', 'edit', 'transpose', 'convert'}


class GuitarCraft(TestCase):
    def send(self, groups, history=()):
        message = packet()
        message['body']['tools'] = groups
        message['body']['input'].extend(history)
        return decode(json.dumps(message).encode(), message['requestId'])

    def refuse(self, groups, history=()):
        with self.assertRaises(web.HTTPBadRequest):
            self.send(groups, history)

    def test_guitarcraft_uses_its_own_names(self):
        guitar = group(NS, NAMES)
        self.send([guitar, group()])
        self.send([group()])
        self.refuse([guitar, guitar])
        self.refuse([group('mcp__guitar', NAMES)])
        self.refuse([group('mcp__wordcraft', NAMES)])
        for name in NAMES:
            with self.subTest(name=name):
                self.refuse([group(NS, NAMES - {name})])
                self.refuse([group(NS, (NAMES - {name}) | {'other'})])
                self.refuse([member(name)])
                self.send([], pair(name, 'ok', NS))
                self.refuse([], pair(name, [picture()], NS))
        self.refuse([], pair('new_window', 'ok', NS))
        self.refuse([], pair('edit', 'ok', 'mcp__guitar'))
