"""Run the signed relay through the real LiteLLM Responses adapter on loopback."""

import asyncio
import hashlib
import json
import secrets
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from bridge import application
from capacity import Capacity
from test_broker import ORIGIN, enter, packet
from webos_qcodex import MODEL, PATH, Qcodex


class SignedWaiting(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enabled = True
        self.admitted = []
        self.pool = Capacity()
        self.rid = str(uuid4())
        fixture = web.Application()
        fixture.router.add_get("/v1/models", self.catalog)
        fixture.router.add_post("/v1/chat/completions", self.generate)
        chat = TestServer(fixture)
        await chat.start_server()
        self.addAsyncCleanup(chat.close)
        with patch("bridge.Capacity", return_value=self.pool):
            adapter = application(str(chat.make_url("/v1")))
        responses = TestServer(adapter, handler_cancellation=True)
        await responses.start_server()
        self.addAsyncCleanup(responses.close)
        scope = patch("webos_qcodex.ENDPOINT", str(responses.make_url("/v1/responses")))
        scope.start()
        self.addCleanup(scope.stop)
        relay = Qcodex(lambda *_: self.enabled, ORIGIN, None, secrets.token_bytes(32))
        self.identities = {}
        relay.billing = SimpleNamespace(
            credential=lambda owner: self.identities.setdefault(owner, secrets.token_hex(12))
        )
        front = web.Application()
        relay.register(front)
        self.client = TestClient(TestServer(front))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.use, self.run = enter(relay)

    async def catalog(self, req):
        if req.headers.get("Authorization") != "Bearer " + self.identities["alpha"]:
            raise web.HTTPUnauthorized()
        return web.json_response({"data": [{"id": MODEL, "webos": {"slots": 1}}]})

    async def generate(self, req):
        body = await req.json()
        self.admitted.append((req.headers, body))
        result = web.StreamResponse(headers={"Content-Type": "text/event-stream", "X-Request-ID": self.rid})
        await result.prepare(req)
        for delta in ({"role": "assistant"}, {"content": "Checked OLIVE41"}, {}):
            event = {
                "model": MODEL,
                "id": "chatcmpl-fixture",
                "object": "chat.completion.chunk",
                "created": 1,
                "choices": [{"index": 0, "delta": delta, "finish_reason": None if delta else "stop"}],
            }
            await result.write(b"data: " + json.dumps(event).encode() + b"\n\n")
        await result.write(b"data: [DONE]\n\n")
        return result

    async def post(self, invalid=False):
        msg = packet()
        msg["body"]["input"].append(
            {
                "type": "function_call_output",
                "namespace": "agent",
                "name": "goal_objective",
                "output": "Read OLIVE41",
            }
        )
        if invalid:
            del msg["body"]["input"][-1]["namespace"]
        raw = json.dumps(msg).encode()
        token = self.use(
            "authorize", run=self.run, call=msg["requestId"], digest=hashlib.sha256(raw).hexdigest()
        )
        headers = {"Origin": ORIGIN, "Content-Type": "application/json", "X-WebOS-Qcodex": token["ticket"]}
        async with self.client.post(PATH, data=raw, headers=headers) as reply:
            if invalid:
                self.assertEqual(reply.status, 400)
                self.assertEqual(reply.headers.get("X-WebOS-Qcodex-Error"), "input.1.function_call_output.call_id")
            return reply.status, await reply.read()

    async def test_invalid_result_never_waits_and_keeps_only_its_location(self):
        async with self.pool.slot(MODEL, 1, 0, 1, lambda: True):
            status, body = await asyncio.wait_for(self.post(invalid=True), 12)
        self.assertEqual(status, 400)
        self.assertNotIn(b"OLIVE41", body)
        self.assertEqual(self.pool.queued, 0)
        self.assertEqual(self.admitted, [])

    async def queued(self, count):
        async with asyncio.timeout(15):
            while self.pool.queued != count:
                await asyncio.sleep(0.01)

    async def test_wait_then_one_scoped_generation(self):
        async with self.pool.slot(MODEL, 1, 0, 1, lambda: True):
            call = asyncio.create_task(self.post())
            await self.queued(1)
            self.assertEqual(self.admitted, [])
        status, body = await asyncio.wait_for(call, 10)
        self.assertEqual(status, 200)
        self.assertIn(b"response.completed", body)
        self.assertIn(b"Checked OLIVE41", body)
        ((headers, request),) = self.admitted
        self.assertEqual(headers["Authorization"], "Bearer " + self.identities["alpha"])
        self.assertTrue(headers["Idempotency-Key"])
        self.assertNotIn("X-Qcodex-Wait-Seconds", headers)
        self.assertEqual(request["messages"][-1]["role"], "user")
        self.assertIn(
            "<external_goal_objective>Read OLIVE41</external_goal_objective>",
            str(request["messages"][-1]["content"]),
        )

    async def withdraw(self, revoke):
        async with self.pool.slot(MODEL, 1, 0, 1, lambda: True):
            call = asyncio.create_task(self.post())
            await self.queued(1)
            if revoke:
                self.enabled = False
            else:
                self.use("stop", run=self.run)
            await self.queued(0)
            self.assertEqual(self.pool.queued_bytes, 0)
            (result,) = await asyncio.wait_for(asyncio.gather(call, return_exceptions=True), 8)
            if isinstance(result, tuple):
                self.assertGreaterEqual(result[0], 400)
        self.assertEqual(self.admitted, [])
        self.assertEqual(self.pool.groups, {})

    async def test_stop_while_waiting(self):
        await self.withdraw(False)

    async def test_sign_out_while_waiting(self):
        await self.withdraw(True)


if __name__ == "__main__":
    unittest.main()
