"""Boot the pinned browser guest and a synthetic history account without network access."""
import argparse
import hashlib
import mimetypes
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--runtime', type=Path, required=True, help='Guest runtime root with dist/web.mjs')
parser.add_argument('--disk', type=Path, required=True, help='qcodex EROFS disk with Python')
parser.add_argument('--resume', type=Path, help='Override resume.mjs for an isolated test')
options = parser.parse_args()
here = Path(__file__).resolve().parent
origin = 'https://guest.invalid'
assets = {'/': here / 'history-browser.html', '/history.mjs': here.parent / 'history.mjs',
          '/resume.mjs': options.resume or here.parent / 'resume.mjs',
          '/tests/history-fixture.mjs': here / 'history-fixture.mjs', '/tests/history-guest.py': here / 'history-guest.py',
          '/linux.erofs': options.disk}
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
    if path == '/linux.erofs':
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


with options.disk.open('rb') as file:
    print('disk', hashlib.file_digest(file, 'sha256').hexdigest())
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(args=['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'])
    context = browser.new_context(service_workers='block')
    context.route('**/*', serve)
    context.route_web_socket('**/*', lambda socket: (errors.append('socket'), socket.close()))
    page = context.new_page()
    page.on('pageerror', lambda err: (print('page error', str(err.stack)), errors.append(str(err))))
    page.on('console', lambda msg: print(msg.type, msg.text.strip()))
    try:
        page.goto(origin)
        page.wait_for_function('window.result?.done', timeout=180000)
        outcome = page.evaluate('result')
        print(outcome, errors)
        assert outcome['ok'] and not errors
    finally:
        browser.close()
