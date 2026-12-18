"""Private Qcodex rollout storage. The broker authenticates the owner and run.

No local path traversal, JSON reserialization or execution of guest data. Never
log packets or database exceptions. Call this synchronous API off the event loop.
"""
import base64
import binascii
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone
from uuid import UUID


MAX_BYTES = 64 * 1024 * 1024
MAX_ROLLOUTS = 4096
MAX_ACCOUNT_BYTES = 1024 * 1024 * 1024
_UUID = r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
_PATH = re.compile(
    rf'/([0-9]{{4}}/[0-9]{{2}}/[0-9]{{2}})/rollout-'
    rf'([0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}T[0-9]{{2}}-[0-9]{{2}}-[0-9]{{2}})-'
    rf'({_UUID})(?:_({_UUID}))?\.jsonl'
)
_KINDS = frozenset("""
    session_meta dynamic_tools_updated response_item inter_agent_communication
    inter_agent_communication_metadata compacted turn_context token_usage_record
    world_state retained_context security_risk_score event_msg realtime_item
""".split())
_FIELDS = {
    'history-list': set(),
    'history-save': {'path', 'expected', 'data'},
    'history-read': {'path', 'expected'},
    'history-name': {'path', 'expected', 'nameVersion', 'name'},
    'history-delete': {'path', 'expected', 'nameVersion'},
}
_INVALID = 'Use a complete native Qcodex session.'
_CONFLICT = 'This session changed. Reload its saved version before trying again.'
_UNAVAILABLE = 'Saved sessions are temporarily unavailable.'


class HistoryError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message
        super().__init__(message)


def _require(valid):
    if not valid:
        raise HistoryError(400, _INVALID)


def _identity(path):
    match = _PATH.fullmatch(path) if isinstance(path, str) else None
    _require(match)
    folder, stamp, thread, rollout = match.groups()
    _require(folder == stamp[:10].replace('-', '/') and rollout != thread)
    try:
        return UUID(thread), UUID(rollout or thread), datetime.strptime(stamp, '%Y-%m-%dT%H-%M-%S')
    except ValueError:
        raise HistoryError(400, _INVALID) from None


def _entry(row):
    stamp = row['file_time'].isoformat(timespec='seconds').replace(':', '-')
    suffix = '' if row['thread_id'] == row['rollout_id'] else '_' + str(row['rollout_id'])
    path = f"/{stamp[:10].replace('-', '/')}/rollout-{stamp}-{row['thread_id']}{suffix}.jsonl"
    return dict(path=path, bytes=row['byte_count'], **_named(row['sha256'], row, row['title']),
                cwd=row['cwd'], updated=row['updated'].astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'))


def _named(digest, row, fallback):
    return dict(sha256=digest, name=row['native_name'], nameVersion=str(row['name_version']),
                title=row['native_name'] or fallback)


def _object(pairs):
    obj = dict(pairs)
    _require(len(pairs) == len(obj))
    return obj


def _short(text):
    if not isinstance(text, str):
        return ''
    visible = ''.join(c if c.isprintable() else ' ' for c in text[:1024])
    return ' '.join(visible.split())[:120].strip()


def _prompt(event):
    if event.get('type') == 'user_message':
        return _short(event.get('message'))
    item = event.get('item')
    if (event.get('type') == 'item_completed' and isinstance(item, dict)
            and item.get('type') == 'UserMessage' and isinstance(item.get('content'), list)):
        for part in item['content']:
            if isinstance(part, dict) and part.get('type') == 'text':
                if title := _short(part.get('text')):
                    return title
    return ''


def _lines(raw, start=0):
    while start < len(raw):
        end = raw.index(b'\n', start) + 1
        yield raw[start:end]
        start = end


def _validate(encoded, thread):
    _require(isinstance(encoded, str) and encoded)
    if len(encoded) > 4 * ((MAX_BYTES + 2) // 3):
        raise HistoryError(413, 'A saved session can be at most 64 MiB.')
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_BYTES:
            raise HistoryError(413, 'A saved session can be at most 64 MiB.')
        _require(raw.endswith(b'\n'))
        title = goal = ''
        for count, line in enumerate(_lines(raw), 1):
            obj = json.loads(line.decode('utf-8'), object_pairs_hook=_object,
                             parse_constant=lambda _: _require(False))
            _require(isinstance(obj, dict) and isinstance(obj.get('type'), str)
                     and obj['type'] in _KINDS and isinstance(obj.get('payload'), dict)
                     and isinstance(obj.get('timestamp'), str) and obj['timestamp'].strip())
            payload = obj['payload']
            _require((count == 1) == (obj['type'] == 'session_meta'))
            if count == 1:
                _require(payload.get('id') == str(thread))
                if payload.get('history_base') is not None:
                    raise HistoryError(400, 'This session depends on another rollout and cannot be saved alone.')
                cwd = payload.get('cwd')
                _require(isinstance(cwd, str) and 0 < len(cwd) <= 4096 and cwd.isprintable())
            elif not title and obj['type'] == 'event_msg':
                title = _prompt(payload)
                if not goal and payload.get('type') == 'thread_goal_updated' and isinstance(payload.get('goal'), dict):
                    goal = _short(payload['goal'].get('objective'))
        return raw, count, title or goal or 'Qcodex session', cwd
    except (ValueError, binascii.Error, RecursionError):
        raise HistoryError(400, _INVALID) from None


class HistoryStore:
    def __init__(self, store):
        self.store = store

    def dispatch(self, subject, operation, data):
        _require(isinstance(subject, str) and subject and isinstance(data, dict)
                 and isinstance(operation, str) and operation in _FIELDS
                 and data.get('operation', operation) == operation
                 and data.keys() - {'resource', 'run', 'operation'} == _FIELDS[operation])
        if operation != 'history-list':
            thread, rollout, stamp = _identity(data['path'])
            expected = data['expected']
            _require((operation == 'history-save' and expected is None)
                     or isinstance(expected, str) and re.fullmatch('[0-9a-f]{64}', expected))
            if operation == 'history-save':
                upload = _validate(data['data'], thread)
            if operation in ('history-name', 'history-delete'):
                _require(isinstance(data['nameVersion'], str) and re.fullmatch(_UUID, data['nameVersion']))
            if operation == 'history-name':
                name = data['name']
                _require(name is None or (isinstance(name, str) and 1 <= len(name) <= 120
                                          and name == name.strip() and name.isprintable()))
        try:
            with self.store.transaction() as db:
                if operation == 'history-list':
                    rows = db.execute("""
                        SELECT thread_id, rollout_id, file_time, byte_count, sha256, title, cwd, updated,
                               native_name, name_version
                        FROM webos_qcodex.rollout JOIN webos_qcodex.thread USING (owner, thread_id)
                        WHERE owner=%s ORDER BY updated DESC, rollout_id
                    """, (subject,))
                    return {'entries': [_entry(row) for row in rows]}

                if operation != 'history-read':
                    self.store.lock_account(db, subject)
                key = subject, rollout
                row = db.execute("""
                    SELECT thread_id, file_time, byte_count, record_count, sha256, title, native_name, name_version
                    FROM webos_qcodex.rollout JOIN webos_qcodex.thread USING (owner, thread_id)
                    WHERE owner=%s AND rollout_id=%s FOR SHARE
                """, key).fetchone()
                if row and (row['thread_id'], row['file_time']) != (thread, stamp):
                    raise HistoryError(409, _CONFLICT)
                if (row and row['sha256'] != expected) or (not row and expected is not None):
                    raise HistoryError(409, _CONFLICT)
                if operation == 'history-read':
                    return self._read(db, key, row)
                if operation in ('history-name', 'history-delete') and str(row['name_version']) != data['nameVersion']:
                    raise HistoryError(409, _CONFLICT)
                if operation == 'history-name':
                    current = row
                    if row['native_name'] != name:
                        current = db.execute("""
                            UPDATE webos_qcodex.thread SET native_name=%s, name_version=gen_random_uuid()
                            WHERE owner=%s AND thread_id=%s AND name_version=%s
                            RETURNING native_name, name_version
                        """, (name, subject, thread, row['name_version'])).fetchone()
                        if not current:
                            raise HistoryError(409, _CONFLICT)
                    return _named(row['sha256'], current, row['title'])
                if operation == 'history-delete':
                    db.execute("DELETE FROM webos_qcodex.rollout WHERE owner=%s AND rollout_id=%s", key)
                    db.execute("""
                        DELETE FROM webos_qcodex.thread t WHERE owner=%s AND thread_id=%s
                        AND NOT EXISTS (SELECT 1 FROM webos_qcodex.rollout r
                                        WHERE r.owner=t.owner AND r.thread_id=t.thread_id)
                    """, (subject, thread))
                    # Invalidate other snapshots if a sibling rollout survives.
                    db.execute("""
                        UPDATE webos_qcodex.thread SET name_version=gen_random_uuid()
                        WHERE owner=%s AND thread_id=%s
                    """, (subject, thread))
                    return {}
                return self._save(db, key, thread, stamp, row, *upload)
        except HistoryError:
            raise
        except Exception:
            # Store.transaction translates database exceptions into service errors.
            raise HistoryError(503, _UNAVAILABLE) from None

    @staticmethod
    def _read(db, key, row):
        buf = bytearray()
        with db.cursor(binary=True) as cursor:
            for line in cursor.stream("""
                SELECT line FROM webos_qcodex.record
                WHERE owner=%s AND rollout_id=%s ORDER BY line_number
            """, key):
                buf.extend(line['line'])
        if len(buf) != row['byte_count'] or hashlib.sha256(buf).hexdigest() != row['sha256']:
            raise HistoryError(503, _UNAVAILABLE)
        return {'data': base64.b64encode(buf).decode('ascii'), 'sha256': row['sha256'],
                'nameVersion': str(row['name_version'])}

    @staticmethod
    def _save(db, key, thread, stamp, row, raw, count, title, cwd):
        owner, rollout = key
        offset = row['byte_count'] if row else 0
        if row and (len(raw) < offset or hashlib.sha256(memoryview(raw)[:offset]).hexdigest() != row['sha256']):
            raise HistoryError(409, _CONFLICT)
        if len(raw) == offset:
            return _named(row['sha256'], row, row['title'])
        quota = db.execute("""
            SELECT count(*) AS files, COALESCE(sum(byte_count),0) AS bytes
            FROM webos_qcodex.rollout WHERE owner=%s
        """, (owner,)).fetchone()
        if not row and quota['files'] >= MAX_ROLLOUTS:
            raise HistoryError(507, 'This account has 4,096 saved sessions. Delete an old session first.')
        if quota['bytes'] + len(raw) - offset > MAX_ACCOUNT_BYTES:
            raise HistoryError(507, 'Saved sessions can use up to 1 GiB per account. Delete an old session first.')
        digest = hashlib.sha256(raw).hexdigest()
        created = None
        if not row:
            created = db.execute("""
                INSERT INTO webos_qcodex.thread(owner,thread_id) VALUES (%s,%s) ON CONFLICT DO NOTHING
                RETURNING thread_id
            """, (owner, thread)).fetchone() is not None
            row = db.execute("""
                SELECT native_name, name_version, 0 AS record_count
                FROM webos_qcodex.thread WHERE owner=%s AND thread_id=%s
            """, (owner, thread)).fetchone()
            db.execute("""
                INSERT INTO webos_qcodex.rollout
                    (owner,rollout_id,thread_id,file_time,byte_count,record_count,sha256,title,cwd)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """, (*key, thread, stamp, len(raw), count, digest, title, cwd))
        else:
            db.execute("""
                UPDATE webos_qcodex.rollout SET byte_count=%s, record_count=%s, sha256=%s,
                    title=%s, updated=clock_timestamp() WHERE owner=%s AND rollout_id=%s
            """, (len(raw), count, digest, title, *key))
        first = row['record_count'] + 1
        with db.cursor() as cursor, cursor.copy("""
            COPY webos_qcodex.record(owner,rollout_id,line_number,line) FROM STDIN (FORMAT BINARY)
        """) as copy:
            copy.set_types(['text', 'uuid', 'int4', 'bytea'])
            for number, line in enumerate(_lines(raw, offset), first):
                copy.write_row((owner, rollout, number, line))
        reply = _named(digest, row, title)
        if created is not None:
            reply['createdThread'] = created
        return reply
