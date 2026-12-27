"""Exercise every registered application name through the Responses relay.

The paired results are synthetic transport fixtures. These tests do not
claim to run the corresponding editor commands.
"""
import json
from unittest import TestCase
from aiohttp import web
from webos_qcodex import _APP_TOOLS, decode
from test_broker import packet
from test_wordcraft_relay import group, pair


class Menu(TestCase):
    def test_all_registered_app_tools(self):
        for namespace, names in _APP_TOOLS.items():
            for name in sorted(names):
                with self.subTest(namespace=namespace, name=name):
                    msg = packet()
                    msg['body']['tools'] = [group(namespace,names)]
                    msg['body']['input'].extend(pair(name, '{}', namespace))
                    decode(json.dumps(msg).encode(), msg['requestId'])
                    msg['body']['input'][-2]['name'] = 'unregistered_fixture_action'
                    with self.assertRaises(web.HTTPBadRequest):
                        decode(json.dumps(msg).encode(), msg['requestId'])
