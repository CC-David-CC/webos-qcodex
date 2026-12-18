"""Offline Chromium. Exercise both Bash and the native interactive mouse mode."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

app = Path(__file__).resolve().parents[1]
builder = app.parents[1] / 'platform/runtime/active-system/tools/app-builder'
xterm = Path(os.environ.get('XTERM_ROOT', builder / 'node_modules/@xterm/xterm'))
origin = 'https://terminal.invalid'
html = r"""<!doctype html><link rel=stylesheet href=/xterm.css>
<link rel=stylesheet href=/style.css>
<div class="window-content qcodex" style="width:680px;height:380px"><div id="surface"></div></div>
<script type=module>
import {Terminal} from '/xterm.mjs';
import {installSelection} from '/selection.mjs';
const node=document.querySelector('#surface');
const term=new Terminal({cols:64,rows:14,fontSize:15});
term.open(node);
node.terminal=term;
const abort=new AbortController();
const make=(tag,cls,text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
window.received=[];
term.onData(text=>received.push(text));
installSelection(node,node.parentNode,{make,feedback:message=>window.warning=message},abort.signal);
Object.assign(window,{term,abort,write:text=>new Promise(done=>term.write(text,done))});
</script>"""
assets = {'/': ('text/html', html.encode()), '/style.css': ('text/css', (app/'style.css').read_bytes()),
          '/selection.mjs': ('text/javascript', (app/'selection.mjs').read_bytes()),
          '/xterm.css': ('text/css', (xterm/'css/xterm.css').read_bytes()),
          '/xterm.mjs': ('text/javascript', (xterm/'lib/xterm.mjs').read_bytes())}


def serve(route):
    url = route.request.url
    if not url.startswith(origin+'/') or url[len(origin):] not in assets:
        return route.abort()
    mime, content = assets[url[len(origin):]]
    return route.fulfill(content_type=mime, body=content)


def select(page, start, end, literal):
    left, top, col, row = page.evaluate("""()=>{
      const b=document.querySelector('.xterm-screen').getBoundingClientRect();
      return [b.left,b.top,b.width/term.cols,b.height/term.rows]
    }""")
    point = lambda x: (left+(x+.08)*col, top+row*.5)
    page.mouse.move(*point(start))
    page.mouse.down()
    page.mouse.move(*point(end), steps=8)
    page.mouse.up()
    page.wait_for_timeout(75)
    page.mouse.move(*point((start+end)//2))
    assert page.evaluate('term.getSelection()') == literal
    page.mouse.click(*point((start+end)//2), button='right')
    copy = page.get_by_role('menuitem', name='Copy')
    expect(copy).to_be_visible()
    copy.click()
    page.wait_for_function('async expected=>await navigator.clipboard.readText()===expected', arg=literal, timeout=4000)
    expect(copy).to_be_hidden()
    assert not page.evaluate('window.warning')


with sync_playwright() as api:
    browser = api.chromium.launch()
    ctx = browser.new_context(service_workers='block')
    ctx.grant_permissions(['clipboard-read','clipboard-write'], origin=origin)
    ctx.route('**/*', serve)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(e))
    page.goto(origin)
    page.wait_for_function('!!window.term')
    page.evaluate("write('Keep a short phrase here')")
    select(page, 7, 19, 'short phrase')
    page.evaluate(r"write('\x1b[?1049h\x1b[H\x1b[?1003h\x1b[?1006hOne two three four')")
    assert page.evaluate('term.modes.mouseTrackingMode') == 'any'
    select(page, 4, 13, 'two three')
    select(page, 18, 14, 'four')
    page.keyboard.press('Control+c')
    assert page.evaluate(r"received.at(-1)==='\x03' && !term.hasSelection()")
    page.evaluate('abort.abort()')
    expect(page.locator('.qcodex-copy')).to_have_count(0)
    assert not errors, errors
    browser.close()
    print('PASS Bash and interactive drags, hover, reverse range, right-click copy, Ctrl+C and cleanup')
