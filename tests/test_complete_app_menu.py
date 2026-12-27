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

    def test_browser_client_history(self):
        # Observed in the 0.179 terminal. These are client tools, outside
        # the WebOS application registry. Do not execute thread actions.
        ns = 'mcp__codex_tui'
        names = {
            'create_thread', 'create_worktree', 'fork_thread',
            'get_worktree_creation_status', 'list_archived_threads',
            'list_threads', 'list_worktrees', 'open_in_codex', 'read_thread',
            'send_message_to_thread', 'set_thread_archived',
            'set_thread_title', 'wait_threads',
        }
        for name in sorted(names):
            with self.subTest(name=name):
                msg = packet()
                msg['body']['tools'] = [group(ns, names)]
                msg['body']['input'].extend(pair(name, '{}', ns))
                decode(json.dumps(msg).encode(), msg['requestId'])
