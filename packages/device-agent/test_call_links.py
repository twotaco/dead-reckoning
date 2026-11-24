"""The agent's requests reuse one kept connection, reconnect once when it was closed, and never resend a claim."""
from __future__ import annotations

import json
import threading
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import animates_agent


class Server(object):
    def __init__(self) -> None:
        seen = self.seen = []  # (connection id, path)
        self.close_next = False
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args) -> None:  # quiet
                pass

            def handle_one(self, method: str) -> None:
                length = int(self.headers.get("content-length") or 0)
                self.rfile.read(length)
                if server.close_next:
                    server.close_next = False
                    self.close_connection = True
                    self.connection.close()  # the far end drops a kept connection without answering
                    return
                seen.append((id(self.connection), self.path))
                body = json.dumps({"ok": True}).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                self.handle_one("GET")

            def do_POST(self) -> None:
                self.handle_one("POST")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class KeptConnectionTest(unittest.TestCase):
    def setUp(self) -> None:
        animates_agent._LINKS.links = {}  # noqa: SLF001
        self.server = Server()
        self.addCleanup(self.server.stop)

    def test_requests_reuse_one_kept_connection(self):
        for _ in range(3):
            self.assertEqual(animates_agent.call(self.server.url, "GET", "/api/controller/return-policy"), {"ok": True})
        self.assertEqual(len({conn for conn, _ in self.server.seen}), 1)

    def test_a_closed_kept_connection_is_reconnected_once_and_the_request_resent(self):
        animates_agent.call(self.server.url, "GET", "/a")
        self.server.close_next = True
        self.assertEqual(animates_agent.call(self.server.url, "GET", "/b"), {"ok": True})
        self.assertEqual([path for _, path in self.server.seen], ["/a", "/b"])

    def test_a_claim_is_never_sent_twice(self):
        animates_agent.call(self.server.url, "GET", "/a")
        self.server.close_next = True
        with self.assertRaises(urllib.error.URLError):
            animates_agent.call(self.server.url, "POST", "/api/controller/actions/claim", {"wait": 50})
        self.assertEqual([path for _, path in self.server.seen], ["/a"])
        # The next round asks again on a new connection.
        self.assertEqual(animates_agent.call(self.server.url, "POST", "/api/controller/actions/claim", {}), {"ok": True})
