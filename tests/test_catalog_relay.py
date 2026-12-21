"""The directory is a fixed provider. A menu is never a new authorization."""
import json
import subprocess
from pathlib import Path
from unittest import TestCase

from aiohttp import web
from test_broker import packet
from test_wordcraft_relay import group, member, pair
from webos_qcodex import decode


class CatalogRelay(TestCase):
    def setUp(self):
        source="""import {catalogTools} from './catalog-mcp.mjs';
          console.log(JSON.stringify(catalogTools.map(({name,description,inputSchema})=>
            ({name,description,parameters:inputSchema,type:'function'}))))"""
        tools=json.loads(subprocess.check_output(['node','--input-type=module','-e',source],
                                                cwd=Path(__file__).resolve().parent.parent))
        self.catalog=dict(type='namespace',name='mcp__catalog',tools=tools)

    def send(self, tools, items=()):
        data=packet()
        data['body']['tools']=tools
        data['body']['input'].extend(items)
        return decode(json.dumps(data).encode(),data['requestId'])

    def test_menu_and_history_when_the_active_app_changes(self):
        history=pair('load_apps','{"catalog_selection":{"scope":"all"}}',ns='mcp__catalog')
        self.send([self.catalog],history)
        self.send([self.catalog,group()],history)
        self.send([],history)
        self.send([self.catalog],pair('list_documents','[]'))

    def test_only_the_complete_catalog_is_accepted(self):
        g=self.catalog
        for tools in ([g,g],[dict(g,tools=g['tools'][1:])],
                      [dict(g,tools=g['tools'][:-1]+[member('launch_app')])],
                      [dict(g,name='mcp__other')],[member('find_tools')]):
            with self.assertRaises(web.HTTPBadRequest):
                self.send(tools)
        with self.assertRaises(web.HTTPBadRequest):
            self.send([g],pair('load_apps','{}',ns='mcp__wordcraft'))
