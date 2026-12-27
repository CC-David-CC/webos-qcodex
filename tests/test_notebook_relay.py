"""Signed relay accepts the reviewed Notebook namespace and rejects extras."""
import json
from pathlib import Path
import subprocess
from unittest import TestCase

from aiohttp import web
from test_broker import packet, picture
from test_wordcraft_relay import group, pair
from webos_qcodex import decode

NS = 'mcp__notebook'
NAMES = frozenset({'list_windows','connect_window','list_cells','read_cell','write_cell',
                   'insert_cell','delete_cell','run_cell','read_output','read_plot','run_all','save_copy'})


class NotebookRelay(TestCase):
    def send(self, tools, history=()):
        data = packet()
        data['body']['tools'] = tools
        data['body']['input'].extend(history)
        return decode(json.dumps(data).encode(), data['requestId'])

    def test_exact_tools_and_history(self):
        self.send([group(ns=NS,names=NAMES)],pair('list_cells','{}',ns=NS))
        self.send([group(ns=NS,names=NAMES-{'run_all','save_copy'})])
        self.send([group(ns=NS,names=NAMES-{'run_all','save_copy','read_plot'})],pair('list_cells','{}',ns=NS))
        for names in (NAMES-{'run_cell'}, NAMES|{'execute_shell'}):
            with self.assertRaises(web.HTTPBadRequest):
                self.send([group(ns=NS,names=names)])
        with self.assertRaises(web.HTTPBadRequest):
            self.send([group(ns=NS,names=NAMES)],pair('execute_shell','{}',ns=NS))

    def test_client_registry_matches_relay(self):
        root=Path(__file__).resolve().parent.parent
        code="""import {notebookMcp} from './notebook-mcp.mjs';
        const api={catalog:()=>[{id:'notebook',editor:true}],directory(){},share(){},run(){}};
        console.log(JSON.stringify(notebookMcp(api,new AbortController().signal)[0].tools.map(t=>t.name)));"""
        names=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],cwd=root))
        self.assertEqual(set(names),NAMES)

    def test_plot_images_are_limited_to_the_matching_notebook_call(self):
        self.send([group(ns=NS,names=NAMES)],pair('read_plot',[picture()],ns=NS))
        for name in ('read_output','write_cell','run_cell'):
            with self.assertRaises(web.HTTPBadRequest):
                self.send([group(ns=NS,names=NAMES)],pair(name,[picture()],ns=NS))
        history=pair('read_plot',[picture()],ns=NS)
        history[1]['call_id']='different'
        with self.assertRaises(web.HTTPBadRequest):
            self.send([group(ns=NS,names=NAMES)],history)
        with self.assertRaises(web.HTTPBadRequest):
            self.send([group(ns=NS,names=NAMES)],pair('read_plot',[{'type':'input_image','image_url':'https://example.invalid/plot.png'}],ns=NS))
