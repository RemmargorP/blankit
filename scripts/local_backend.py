"""Run the real backend code (backend/src) on this computer, without AWS.

    uv run --python 3.12 --with "moto[dynamodb]>=5,<6" scripts/local_backend.py

It puts an HTTP server in front of the same Lambda handlers that run in Sydney,
with an in-memory DynamoDB (moto) holding the Delhi demo. Data disappears when
it stops. Login codes are generated on first run and saved outside the repo.

The /__local routes exist only here. They move the server clock and reset the
data so timeouts can be tested without waiting. The deployed API has neither.
"""

import argparse
import json
import os
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.dont_write_bytecode = True
TABLE = "blankit-local"
os.environ.update(
    AWS_ACCESS_KEY_ID="local", AWS_SECRET_ACCESS_KEY="local", AWS_SESSION_TOKEN="local",
    AWS_DEFAULT_REGION="ap-southeast-2", BLANKET_RUN_TABLE=TABLE,
)

import boto3  # noqa: E402
from moto import mock_aws  # noqa: E402

from scripts import demo_admin, demo_login, demo_passwords, seed_demo  # noqa: E402
from src import activity, board, browser_auth, demo_reset, detours, dispatch, requests_api, trips, urgent  # noqa: E402

ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:5174"}
lock = threading.RLock()
offset = timedelta(0)


class ServerClock(datetime):
    """datetime whose now() can be moved forward by the /__local/clock route."""

    @classmethod
    def now(cls, tz=None):
        return datetime.now(tz) + offset


for module in (activity, board, browser_auth, demo_reset, detours, dispatch, requests_api, trips, urgent):
    if hasattr(module, "datetime"):
        module.datetime = ServerClock


def deployed_routes():
    """Read the route list from the SAM template so this server never offers extras."""
    template = (ROOT / "backend" / "template.yaml").read_text(encoding="utf-8")
    routes = []
    for method, path in re.findall(r"Method: (\w+)\s+Path: (\S+)", template):
        pattern = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", path) + "$")
        routes.append((method, f"{method} {path}", pattern))
    return routes


ROUTES = deployed_routes()


def create_data(codes):
    global offset
    offset = timedelta(0)
    dynamodb = boto3.resource("dynamodb")
    if TABLE in dynamodb.meta.client.list_tables()["TableNames"]:
        dynamodb.Table(TABLE).delete()
    table = dynamodb.create_table(
        TableName=TABLE, BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[{"AttributeName": n, "AttributeType": "S"} for n in ("pk", "sk")],
        KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}, {"AttributeName": "sk", "KeyType": "RANGE"}],
    )
    seed_demo.seed_demo(table, Handler.fixtures)
    demo_login.provision_demo_logins(table, codes)
    demo_admin.provision_admin(table, Handler.admin)
    demo_passwords.provision(table, Handler.passwords)


def sweep():
    """What the one-minute EventBridge schedule does in AWS."""
    with lock:
        requests_api.handler({"action": "expireDetourOffers"}, None)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    codes = None
    admin = None
    passwords = None
    fixtures = seed_demo.FIXTURES

    def log_message(self, *_args):
        pass

    def reply(self, status, payload=None):
        body = b"" if payload is None else (payload if isinstance(payload, str) else json.dumps(payload)).encode()
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "authorization,content-type,x-act-as")
            self.send_header("Access-Control-Allow-Methods", "GET,POST,PATCH,OPTIONS")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.reply(204)

    def local(self, path, body):
        global offset
        if path == "/__local/clock":
            data = json.loads(body or "{}")
            now = datetime.now(timezone.utc)
            if "toEpoch" in data:
                offset = max(offset, datetime.fromtimestamp(data["toEpoch"], timezone.utc) - now + timedelta(milliseconds=50))
            else:
                offset += timedelta(seconds=max(0, data.get("seconds", 0)))
            if data.get("sweep", True):
                sweep()
            return self.reply(200, {"serverTime": int((now + offset).timestamp() * 1000)})
        if path == "/__local/reset":
            create_data(self.codes)
            return self.reply(200, {"reset": True})
        return self.reply(404, {"message": "Not Found"})

    def handle_call(self):
        path = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode() if length else None
        with lock:
            if path.startswith("/__local/") and self.command == "POST":
                return self.local(path, body)
            for method, key, pattern in ROUTES:
                match = pattern.match(path)
                if method == self.command and match:
                    break
            else:
                return self.reply(404, {"message": "Not Found"})
            if key == "POST /login":  # The only route without the authorizer.
                result = requests_api.handler({"routeKey": key, "body": body}, None)
                return self.reply(result["statusCode"], result["body"])
            if not self.headers.get("Authorization"):
                return self.reply(401, {"message": "Unauthorized"})
            headers = {"authorization": self.headers["Authorization"]}
            if self.headers.get("X-Act-As"):
                headers["x-act-as"] = self.headers["X-Act-As"]
            allowed = browser_auth.handler({"headers": headers}, None)
            if not allowed["isAuthorized"]:
                return self.reply(403, {"message": "Forbidden"})
            try:
                result = requests_api.handler({
                    "routeKey": key, "pathParameters": match.groupdict() or None, "body": body,
                    "requestContext": {"authorizer": {"lambda": allowed["context"]}},
                }, None)
            except Exception as error:  # API Gateway answers 500 when a Lambda crashes.
                print(f"{key} crashed: {error!r}", file=sys.stderr, flush=True)
                return self.reply(500, {"message": "Internal Server Error"})
        if self.command != "GET":
            print(f"{result['statusCode']} {key}", flush=True)
        return self.reply(result["statusCode"], result["body"])

    do_GET = do_POST = do_PATCH = handle_call


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--codes-file", type=Path, default=Path.home() / ".blankit" / "local-demo-codes.json")
    parser.add_argument("--fixtures", type=Path, default=seed_demo.FIXTURES, help="demo data to load")
    args = parser.parse_args()
    Handler.fixtures = demo_login.FIXTURES = args.fixtures
    codes = demo_login.create_or_load_codes(args.codes_file)
    with mock_aws():
        Handler.codes = codes
        Handler.admin = demo_admin.admin_code(args.codes_file.with_name("local-admin-code.json"))
        Handler.passwords = demo_passwords.create_or_load(args.codes_file.with_name("local-passwords.json"))
        create_data(codes)

        def schedule():
            while True:
                time.sleep(60)
                sweep()

        threading.Thread(target=schedule, daemon=True).start()
        server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
        print(f"Blankit backend (local copy, {args.fixtures.name}) on http://localhost:{args.port}")
        print(f"Passwords file: {args.codes_file.with_name('local-passwords.json')}")
        print(f"Admin code file: {args.codes_file.with_name('local-admin-code.json')}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
