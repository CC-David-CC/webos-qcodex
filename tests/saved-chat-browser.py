"""Click Resume in the packaged browser app with a synthetic account and the local ARM64 disk."""
import argparse
import hashlib
import json
import mimetypes
import re
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

parser = argparse.ArgumentParser()
parser.add_argument('--runtime', type=Path, required=True, help='Packaged qcodex immutable runtime and Linux disk')
parser.add_argument('--bundle', type=Path, required=True, help='Packaged qcodex browser app directory')
parser.add_argument('--phone', action='store_true')
parser.add_argument('--shortcut', action='store_true', help='Also verify the native codex resume shortcut')
parser.add_argument('--model-restart', action='store_true', help='Test per-chat settings in fresh ARM64 guests')
opts = parser.parse_args()
here = Path(__file__).resolve().parent
origin = 'https://guest.invalid'
disk = opts.runtime / 'linux.erofs'
with disk.open('rb') as stream:
    digest = hashlib.file_digest(stream, 'sha256').hexdigest()
prefix = '/assets/qcodex/' + digest + '/'
assets = {'/': here / 'saved-chat-browser.html', '/tests/history-fixture.mjs': here / 'history-fixture.mjs',
          '/index.mjs': opts.bundle / 'index.mjs', '/index.css': opts.bundle / 'index.css',
          prefix + 'linux.erofs': disk}
for item in (opts.runtime / 'dist').rglob('*'):
    if item.is_file():
        assets[prefix + item.relative_to(opts.runtime).as_posix()] = item
if (opts.runtime / 'parts.json').is_file():
    assets[prefix + 'parts.json'] = opts.runtime / 'parts.json'
    parts = json.loads((opts.runtime / 'parts.json').read_bytes())
    assert parts['disk'] == digest
    for name, size, _ in parts['parts']:
        assert len(name) == 64 and set(name).issubset('0123456789abcdef')
        item = opts.runtime / 'parts' / name
        assert item.stat().st_size == size
        assets[prefix + 'parts/' + name] = item
errors = []
home = """
export function createAccountHome(){
  return {close(){},list:async path=>({entries:path==='/' ? [{name:'Documents',directory:true}]
    : path==='/Documents' ? [{name:'project1',directory:true}] : []})};
}
"""


def serve(route):
    request = route.request
    name = urlsplit(request.url).path
    headers = {'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}
    if not request.url.startswith(origin + '/') or request.method != 'GET':
        errors.append('unexpected request')
        return route.abort()
    if name == '/storage/browser/account-home.mjs':
        return route.fulfill(body=home, headers=headers, content_type='application/javascript')
    if name not in assets:
        errors.append(name)
        return route.abort()
    item = assets[name]
    mime = mimetypes.guess_type(item.name)[0] or 'application/octet-stream'
    if item == disk:
        headers['Accept-Ranges'] = 'bytes'
        if 'range' in request.headers:
            left, right = request.headers['range'].removeprefix('bytes=').split('-')
            total = disk.stat().st_size
            left, right = int(left), min(int(right) + 1, total) if right else total
            headers['Content-Range'] = f'bytes {left}-{right-1}/{total}'
            with disk.open('rb') as stream:
                stream.seek(left)
                return route.fulfill(status=206, body=stream.read(right-left), headers=headers, content_type=mime)
    return route.fulfill(path=item, headers=headers, content_type=mime)


def submit(page,value):
    page.keyboard.type(value)
    if opts.phone:
        page.get_by_role('button',name='Enter',exact=True).tap()
    else:
        page.keyboard.press('Enter')


def shortcut(page,from_hint):
    # The fixture identity is fixed. Never turn text from the display into a command.
    target = '019b019f-ae81-7c62-b098-000000000003'
    bash = "check.text().trimEnd().endsWith('/workspace/Documents/project1 $')"
    if from_hint:
        text = page.evaluate('check.text()').replace('\n','')
        assert re.search(r'codex resume\s*'+target,text)
    else:
        submit(page, 'cd Documents/project1')
        page.wait_for_function(bash)
    before = page.evaluate('check.state().reads')
    submit(page, "codex resume 'wrong; echo invalid'")
    page.wait_for_function("check.text().includes('Run qcodex --help') && " + bash)
    assert not re.search(r'^invalid$',page.evaluate('check.text()'),re.M)
    submit(page, 'codex resume 019b019f-ae81-7c62-b098-000000000099')
    page.wait_for_function("check.text().includes('No matching conversations') && " + bash)
    submit(page, 'codex resume')
    page.wait_for_function("check.text().includes('Number to resume')")
    assert 'Grove 1' in page.evaluate('check.text()')
    page.keyboard.press('Control+c')
    page.wait_for_function(bash)
    assert page.evaluate('check.state().reads') == before
    submit(page, 'codex resume '+target)
    page.wait_for_function("check.text().includes('Ask Codex') && check.text().replaceAll('\\n','').includes('orange trees in row 3')",timeout=120000)
    submit(page, '/model')
    page.wait_for_function("check.text().replaceAll('\\n','').includes('nemochonk-llm-60-gpu (current)')")
    assert 'qwen4-r730-gpu' in page.evaluate('check.text()')
    page.keyboard.press('Escape')
    page.wait_for_function("check.text().includes('Ask Codex')")
    page.keyboard.type('cancel-only')
    page.wait_for_function("check.text().includes('cancel-only')")
    page.keyboard.press('Control+c')
    page.wait_for_function("check.text().includes('Ask Codex') && !check.text().includes('cancel-only')")
    submit(page, '/exit')
    page.wait_for_function(bash,timeout=60000)
    assert page.evaluate('check.state().reads') == [3]
    assert page.evaluate('check.state().requests') == 0
    print('PASS shortcut', 'printed' if from_hint else 'ordinary', 'invalid input, absent ID, menu, selected chat, NemoChonk, Ctrl+C, cwd')


def model_restart(pw):
    """Each stage gets an empty temporary browser profile. Share synthetic history only."""
    r730 = 'qwen4-r730-gpu'
    default = 'qwen4-llm-49-gpu'
    saved = None

    def visible(value, timeout=30000):
        # The narrow terminal pads both ends of wrapped selector lines.
        page.wait_for_function(r"s=>check.text().replace(/\s+/g,' ').includes(s)", arg=value, timeout=timeout)

    def choose(label):
        text = page.evaluate('check.text()')
        index = re.search(r'^\s*[›❯>]?\s*(\d+)\.\s*' + re.escape(label), text, re.M)
        assert index, label
        page.keyboard.press(index[1])

    def inspect(model, effort=None, change=None):
        submit(page, '/model')
        visible(model + ' (current)')
        if effort or change:
            choose(r730)
            visible('Select Reasoning Level for ' + r730)
            if effort:
                row = r'^\s*[›❯>]\s*\d+\.\s*' + effort + r'\b'
                assert re.search(row, page.evaluate('check.text()'), re.M)
        if change:
            choose(change)
            visible('Model changed to ' + r730 + ' ' + change.lower())
        else:
            page.keyboard.press('Escape')
            if effort:
                page.keyboard.press('Escape')
        visible('Ask Codex')
        submit(page, '/exit')
        visible('/workspace/Documents/project1 $', 60000)
        assert page.evaluate('check.state().requests') == 0

    def resume():
        page.get_by_role('button', name='Manage saved chats').click()
        row = page.locator('.qcodex-chats li').nth(2)
        row.get_by_role('button', name='Resume', exact=True).click()

    def wait_for_chat(n):
        visible('orange trees in row ' + str(n), 180000)
        visible('Ask Codex', 60000)

    for stage in ('initial', 'resume', 'changed', 'unavailable'):
        browser = pw.chromium.launch(args=['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'])
        try:
            size = {'width':390, 'height':844} if opts.phone else {'width':1366, 'height':810}
            context = browser.new_context(viewport=size, has_touch=opts.phone, service_workers='block')
            context.route('**/*', serve)
            context.route_web_socket('**/*', lambda sock: (errors.append('socket'), sock.close()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(origin)
            page.wait_for_function('!!window.check')
            checkbox = page.get_by_role('checkbox', name='Use saved model and reasoning on resume')
            expect(checkbox).to_be_checked()
            if stage == 'unavailable':
                rows = list(map(json.loads, saved.splitlines()))
                recorded = [row['payload']['thread_settings'] for row in rows
                            if row['payload'].get('type') == 'thread_settings_applied']
                assert recorded[-1]['reasoning_effort'] == 'high'
                recorded[-1]['model'] = 'retired-model'
                saved = ''.join(json.dumps(row) + '\n' for row in rows)
            if saved:
                page.evaluate('text=>check.seed(text)', saved)
            if stage == 'changed':
                page.get_by_role('combobox', name='Starting model').select_option(r730)
            resume()
            if stage == 'unavailable':
                expect(page.locator('.qcodex-chats')).to_contain_text('reasoning level is unavailable')
                assert page.locator('[data-serial-view]').count() == 0
                assert page.evaluate('check.state().requests') == 0
                page.get_by_role('button', name='Back').click()
                page.get_by_role('combobox', name='Starting model').select_option(r730)
                checkbox.uncheck()
                resume()
            wait_for_chat(3)
            if stage == 'initial':
                inspect(default, change='Low')
            elif stage == 'resume':
                inspect(r730, 'Low', 'High')
                submit(page, 'qcodex resume 019b019f-ae81-7c62-b098-000000000003')
                wait_for_chat(3)
                inspect(r730, 'High')
                submit(page, 'codex resume 019b019f-ae81-7c62-b098-000000000001')
                wait_for_chat(1)
                inspect(default)
            elif stage == 'changed':
                inspect(r730, 'High')
            else:
                inspect(r730, 'None')
            saved = page.evaluate('check.saved()')
            assert not errors, errors
            print('PASS per-chat model', stage, page.evaluate('check.state()'), flush=True)
        finally:
            browser.close()


with sync_playwright() as pw:
    if opts.model_restart:
        model_restart(pw)
        raise SystemExit(0)
    browser = pw.chromium.launch(args=['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'])
    size = {'width':390,'height':844} if opts.phone else {'width':1366,'height':810}
    context = browser.new_context(viewport=size, has_touch=opts.phone, service_workers='block')
    context.route('**/*', serve)
    context.route_web_socket('**/*', lambda sock: (errors.append('socket'), sock.close()))
    print('disk',digest,'bundle',opts.bundle.name,'width',size['width'])
    try:
        scenarios = ('swap', 'stale', 'cancel', 'race', 'open')
        for scenario in scenarios + (('ordinary',) if opts.shortcut else ()):
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(origin)
            page.wait_for_function('!!window.check')
            page.get_by_role('combobox').select_option('nemochonk-llm-60-gpu')
            if scenario == 'ordinary':
                page.get_by_role('button',name='Open terminal').click()
                # The independent Python indicator can finish long before qcodex.
                page.get_by_text('Ready · Type qcodex or qcodex resume',exact=True).wait_for(timeout=330000)
                shortcut(page,False)
                page.get_by_role('button',name='End session').click()
                page.wait_for_function('check.state().stops===1')
                assert not errors, errors
                print('PASS',scenario,page.evaluate('check.state()'))
                page.close()
                continue
            page.get_by_role('button',name='Manage saved chats').click()
            panel = page.locator('.qcodex-chats')
            rows = panel.locator('li')
            expect(rows).to_have_count(3)
            assert panel.evaluate('(el)=>el.scrollWidth<=el.clientWidth')
            assert page.evaluate('check.state().reads.length') == 0
            row = rows.nth(2)
            row.get_by_role('button',name='Delete…').click()
            row.get_by_role('button',name='Cancel').click()
            if scenario == 'cancel':
                page.evaluate('check.pause()')
            if scenario == 'race':
                page.evaluate('check.discard()')
            if scenario == 'stale':
                page.evaluate('check.stale()')
            if scenario == 'swap':
                page.evaluate('check.hold()')
            resume = row.get_by_role('button',name='Resume',exact=True)
            resume.evaluate('(button)=>button.click()')
            assert page.evaluate('check.state().reads.length') == 0
            resume.tap() if opts.phone else resume.click()
            if scenario == 'swap':
                page.wait_for_function('check.blocked()')
                page.evaluate('check.swap()')
                expect(page.get_by_text('This account session ended.')).to_be_visible()
                assert page.locator('[data-serial-view]').count() == 0
            elif scenario == 'stale':
                expect(panel).to_contain_text('The chat changed.')
                assert page.evaluate('check.state().reads.length') == 0
                page.get_by_role('button',name='Back',exact=True).click()
                expect(page.get_by_role('button',name='Open terminal')).to_be_enabled()
            elif scenario == 'cancel':
                page.wait_for_function('check.blocked()',timeout=120000)
                page.evaluate("document.querySelector('[data-serial-view]').terminal.input('echo CANCEL-DRAFT\\r',true)")
                page.get_by_role('button',name='End session').click()
                page.evaluate('check.release()')
                page.wait_for_function('check.state().stops===1')
                expect(page.locator('.terminal-startup')).to_contain_text('Terminal closed.')
                assert 'CANCEL-DRAFT' not in page.evaluate('check.text()')
                assert 'orange trees' not in page.evaluate('check.text()')
            elif scenario == 'race':
                page.wait_for_selector('[data-serial-view]')
                page.evaluate("""document.querySelector('[data-serial-view]').terminal.input('echo EARLY-DRAFT\\r',true)""")
                page.wait_for_function("check.text().trimEnd().endsWith('/workspace/Documents/project1 $')",timeout=120000)
                expect(page.locator('.terminal-startup')).to_contain_text('The saved chat did not open.')
                assert 'EARLY-DRAFT' not in page.evaluate('check.text()')
                assert 'orange trees' not in page.evaluate('check.text()')
                assert page.evaluate('check.state().reads') == [3]
                page.get_by_role('button',name='End session').click()
                page.wait_for_function('check.state().stops===1')
            else:
                page.wait_for_selector('[data-serial-view]')
                page.evaluate('check.outside()')
                field = page.locator('#external')
                field.click()
                page.keyboard.type('elsewhere')
                page.wait_for_function("check.text().includes('Ask Codex') && check.text().includes('orange trees')",timeout=180000)
                expect(field).to_be_focused()
                expect(field).to_have_value('elsewhere')
                page.evaluate('check.back()')
                text = page.evaluate('check.text()').replace('\n', '')
                assert 'orange trees in row 3' in text and 'orange trees in row 1' not in text
                assert page.evaluate('check.state()') == {'starts':1,'stops':0,'requests':0,'reads':[3]}

                submit(page,'/model')
                page.wait_for_function("check.text().replaceAll('\\n','').includes('nemochonk-llm-60-gpu (current)')",timeout=30000)
                page.keyboard.press('Escape')
                page.wait_for_function("check.text().includes('Ask Codex')")
                submit(page,'/exit')
                bash = "check.text().trimEnd().endsWith('/workspace/Documents/project1 $')"
                page.wait_for_function(bash,timeout=60000)
                assert 'did not open' not in page.locator('.terminal-startup').inner_text()
                if opts.shortcut:
                    shortcut(page,True)
                submit(page,'qcodex resume')
                page.wait_for_function("check.text().includes('Number to resume')",timeout=60000)
                choice = re.search(r'(\d+)\. Grove 1\b',page.evaluate('check.text()'))
                assert choice
                submit(page,choice[1])
                page.wait_for_function("check.text().includes('Ask Codex') && check.text().replaceAll('\\n','').includes('orange trees in row 1')",timeout=120000)
                submit(page,'/exit')
                page.wait_for_function(bash,timeout=60000)
                page.get_by_role('button',name='End session').click()
                page.wait_for_function('check.state().stops===1')
                assert page.evaluate('check.state().reads') == [3,1]
            assert page.evaluate('check.state().requests') == 0
            assert not errors, errors
            print('PASS',scenario,page.evaluate('check.state()'))
            page.close()
    finally:
        browser.close()
