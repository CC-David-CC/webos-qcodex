"""Run offline guest history or interactive prompt checks against a local ARM64 build."""
import argparse
import hashlib
import json
import mimetypes
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--runtime', type=Path, required=True, help='Guest runtime root with dist/web.mjs')
parser.add_argument('--disk', type=Path, required=True, help='qcodex EROFS disk with Python')
parser.add_argument('--resume', type=Path, help='Override resume.mjs for an isolated test')
parser.add_argument('--composer', action='store_true', help='Type into the interactive CLI with the WebOS xterm')
parser.add_argument('--startup', choices=['68x36', '38x24', '20x4'], help='Check first launch and immediate /model')
parser.add_argument('--defaults', choices=['root', 'folder', 'resume', 'paths'], help='Check /model across interactive launches')
options = parser.parse_args()
if options.defaults:
    if options.startup:
        parser.error('Choose a startup or model defaults check')
    options.startup = '105x38'
if options.composer and options.startup:
    parser.error('Choose one interactive check')
here = Path(__file__).resolve().parent
origin = 'https://guest.invalid'
assets = {'/': here / 'history-browser.html', '/history.mjs': here.parent / 'history.mjs',
          '/resume.mjs': options.resume or here.parent / 'resume.mjs',
          '/tests/history-fixture.mjs': here / 'history-fixture.mjs', '/tests/history-guest.py': here / 'history-guest.py',
          '/linux.erofs': options.disk}
with options.disk.open('rb') as file:
    digest = hashlib.file_digest(file, 'sha256').hexdigest()
print('disk', digest)
disk = '/linux.erofs'
if (options.runtime / 'parts.json').is_file():
    parts = json.loads((options.runtime / 'parts.json').read_bytes())
    assert parts['disk'] == digest
    prefix = '/assets/qcodex/' + digest + '/'
    disk = prefix + 'linux.erofs'
    assets[disk] = options.disk
    for name, size, _ in parts['parts']:
        assert re.fullmatch('[a-f0-9]{64}', name)
        part = options.runtime / 'parts' / name
        assert part.stat().st_size == size
        assets[prefix + 'parts/' + name] = part
if options.composer or options.startup:
    app = here.parent
    builder = app.parents[1] / 'platform/runtime/active-system/tools/app-builder'
    xterm = Path(os.environ.get('XTERM_ROOT', builder / 'node_modules/@xterm/xterm'))
    assets.update({'/': here / 'composer-browser.html', '/desktop.mjs': app / 'desktop.mjs',
                   '/output.mjs': app.parent / 'terminal-arm64/output.mjs',
                   '/xterm.mjs': xterm / 'lib/xterm.mjs', '/xterm.css': xterm / 'css/xterm.css'})
    if options.startup:
        assets.update({'/': here / 'startup-browser.html', '/models.mjs': app / 'models.mjs', '/warm.mjs': app / 'warm.mjs'})
    if options.defaults:
        assets['/tests/defaults-browser.mjs'] = here / 'defaults-browser.mjs'
errors = []


def serve(route):
    request = route.request
    path = unquote(urlsplit(request.url).path)
    if not request.url.startswith(origin + '/') or '..' in path.split('/') or request.method != 'GET':
        errors.append('unexpected request')
        return route.abort()
    file = options.runtime / path[1:] if path.startswith('/dist/') else assets.get(path)
    if not file or not file.is_file():
        errors.append(path)
        return route.fulfill(status=404)
    headers = {'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'}
    mime = mimetypes.guess_type(file.name)[0] or 'application/octet-stream'
    if path == disk:
        headers['Accept-Ranges'] = 'bytes'
        bounds = re.fullmatch(r'bytes=(\d+)-(\d*)', request.headers.get('range', ''))
        if bounds:
            length = file.stat().st_size
            left = int(bounds[1])
            right = min(length, int(bounds[2]) + 1) if bounds[2] else length
            headers['Content-Range'] = f'bytes {left}-{right - 1}/{length}'
            with file.open('rb') as fd:
                fd.seek(left)
                return route.fulfill(status=206, headers=headers, content_type=mime, body=fd.read(right-left))
    return route.fulfill(path=file, content_type=mime, headers=headers)


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(args=['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'])
    context = browser.new_context(service_workers='block')
    context.route('**/*', serve)
    context.route_web_socket('**/*', lambda socket: (errors.append('socket'), socket.close()))
    page = context.new_page()
    page.add_init_script('window.guestDisk = ' + json.dumps(disk))
    if options.startup:
        page.add_init_script('window.startupSize = ' + json.dumps(options.startup))
    if options.defaults:
        page.add_init_script('window.defaults = ' + json.dumps(options.defaults))
    page.on('pageerror', lambda err: (print('page error', str(err.stack)), errors.append(str(err))))
    page.on('console', lambda msg: print(msg.type, msg.text.strip()))
    try:
        page.goto(origin)
        timeout = 300000 if options.composer else 180000
        if options.startup:
            timeout = 720000 if options.defaults else 420000
        page.wait_for_function('window.result?.done', timeout=timeout)
        outcome = page.evaluate('result')
        print(outcome, errors)
        assert outcome['ok'] and not errors
    finally:
        browser.close()
