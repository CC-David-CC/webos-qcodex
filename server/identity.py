"""Owner-bound WebOS inference access. No client receives a provider credential."""
import base64
import hashlib
import hmac
import uuid
from aiohttp import web
from webos_inference.store import InferenceError

LABEL = 'qcodex'


class Billing:
    def __init__(self, store, secret):
        if not isinstance(secret, bytes) or len(secret) != 32:
            raise ValueError('Set a 32-byte qcodex service credential.')
        self._key = secret
        self.store = store

    def identity(self, owner):
        digest = hmac.digest(self._key, b'webos/qcodex/key/v1\0'+owner.encode(), 'sha256')
        return uuid.UUID(bytes=digest[:16], version=4)

    def credential(self, owner):
        kid = self.identity(owner)
        raw = hmac.digest(self._key, b'webos/qcodex/token/v1\0'+kid.bytes+owner.encode(), 'sha256')
        value = 'ccapi_' + kid.hex + '_' + base64.urlsafe_b64encode(raw).decode().rstrip('=')
        verifier = hashlib.sha256(value.encode()).digest()
        try:
            with self.store.transaction() as db:
                self.store.lock_account(db, owner)
                row = db.execute("""
                    SELECT k.owner,k.verifier,k.revoked_at,b.key_id FROM webos_inference.api_key k
                    LEFT JOIN webos_qcodex.billing_key b ON k.id=b.key_id
                    WHERE k.id=%s FOR UPDATE OF k
                    """, (kid,)).fetchone()
                if row:
                    if (row['owner'] != owner or row['key_id'] != kid or row['revoked_at'] is not None
                            or not hmac.compare_digest(row['verifier'],verifier)):
                        # Reopening the app must not undo an owner's revocation.
                        raise web.HTTPForbidden()
                else:
                    # Rotation must migrate the existing verifier explicitly. A
                    # different service credential cannot restore revoked access.
                    existing = db.execute("""
                        SELECT 1 FROM webos_qcodex.billing_key b
                        JOIN webos_inference.api_key k ON b.key_id=k.id
                        WHERE k.owner=%s LIMIT 1""", (owner,)).fetchone()
                    if existing:
                        raise web.HTTPForbidden()
                    count = db.execute("""
                        SELECT count(*) AS n FROM webos_inference.api_key
                        WHERE owner=%s AND revoked_at IS NULL""", (owner,)).fetchone()
                    if count['n'] >= 20:
                        raise web.HTTPTooManyRequests()
                    db.execute("""
                        INSERT INTO webos_inference.api_key(id,owner,label,verifier)
                        VALUES(%s,%s,%s,%s)""", (kid,owner,LABEL,verifier))
                    db.execute("INSERT INTO webos_qcodex.billing_key(key_id) VALUES (%s)",(kid,))
            key = self.store.authenticate(value)
            if key['owner'] != owner or key['id'] != kid:
                raise web.HTTPForbidden()
            return value
        except InferenceError as error:
            if error.status == 401:
                raise web.HTTPForbidden() from None
            raise web.HTTPServiceUnavailable() from None

    def refused_before_generation(self, owner, retry, request_id):
        # A busy response alone cannot authorize a retry. Match the exact
        # attempt to this account and require a settled zero-cost refusal.
        kid = self.identity(owner)
        with self.store.transaction() as db:
            return db.execute("""
                SELECT r.id FROM webos_inference.request r
                JOIN webos_qcodex.billing_key b ON r.key_id=b.key_id
                JOIN webos_inference.meter_order m ON m.request_id=r.id
                WHERE r.owner=%s AND r.key_id=%s AND r.retry_key=%s AND r.id=%s
                  AND r.status='tier_busy' AND r.cc=0 AND m.settled_at IS NOT NULL
                """,(owner,kid,retry,request_id)).fetchone() is not None

    def receipt(self, owner, retry, request_id):
        # The authenticated join is authoritative. Never trust a client-reported
        # CC value or total an entire goal when displaying one model request.
        kid = self.identity(owner)
        with self.store.transaction() as db:
            row = db.execute("""
                SELECT r.id,r.status,r.cc,m.request_id AS metered,m.settled_at
                FROM webos_inference.request r
                JOIN webos_qcodex.billing_key b ON r.key_id=b.key_id
                LEFT JOIN webos_inference.meter_order m ON m.request_id=r.id
                WHERE r.owner=%s AND r.key_id=%s
                  AND (r.retry_key=%s OR r.id=%s)
                ORDER BY (r.status <> 'tier_busy') DESC,r.started_at DESC LIMIT 1
                """,(owner,kid,retry,request_id)).fetchone()
        if row is None or row['status'] in ('running','generated'):
            return {'pending':True}
        if row['metered'] is None and row['status']=='completed' and row['cc'] is not None:
            return {'pending':False,'cc':row['cc']}
        if row['settled_at'] is None or row['cc'] is None:
            if row['status'] in ('tier_busy','insufficient_cc') and not row['cc']:
                return {'pending':False, 'cc':0}
            return {'pending':True}
        return {'pending':False,'cc':row['cc']}
