"""Verify request intake through the deployed IAM-protected HTTP API."""

import argparse
import json
import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.httpsession import URLLib3Session


def call_api(http, signer, method, url, expected_status, payload=None):
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    request = AWSRequest(
        method=method, url=url, data=body, headers={"Content-Type": "application/json"}
    )
    signer.add_auth(request)
    reply = http.send(request.prepare())
    if reply.status_code != expected_status:
        raise SystemExit(f"{method} {url}: expected HTTP {expected_status}, got {reply.status_code}")
    return json.loads(reply.content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("api_url", help="The ApiUrl output of the Blanket Run stack")
    args = parser.parse_args()
    api_url = args.api_url.rstrip("/")
    endpoint = re.fullmatch(
        r"https://[a-z0-9]+\.execute-api\.([a-z0-9-]+)\.amazonaws\.com", api_url
    )
    if not endpoint:
        parser.error("Use the HTTPS execute-api endpoint from the dev stack output")

    credentials = boto3.Session().get_credentials()
    if credentials is None:
        raise SystemExit("AWS credentials are unavailable. Open a signed-in AWS CloudShell session.")
    signer = SigV4Auth(credentials.get_frozen_credentials(), "execute-api", endpoint[1])
    http = URLLib3Session(timeout=15)

    now = datetime.now(timezone.utc).replace(microsecond=0)
    request_id = str(uuid4())
    payload = {
        "requestId": request_id,
        "shelterId": "shelter-a",
        "blanketsNeeded": 40,
        "blanketsOnHand": 8,
        "neededBy": (now + timedelta(hours=2)).isoformat(),
        "receivingStartsAt": now.isoformat(),
        "receivingEndsAt": (now + timedelta(hours=2)).isoformat(),
        "incomingDeliveries": [
            {"quantity": 12, "expectedAt": (now + timedelta(hours=1)).isoformat()}
        ],
    }

    requests_url = f"{api_url}/requests"
    created = call_api(http, signer, "POST", requests_url, 201, payload)
    retried = call_api(http, signer, "POST", requests_url, 200, payload)
    saved = call_api(http, signer, "GET", f"{requests_url}/{request_id}", 200)
    if (
        saved != created
        or retried != created
        or saved.get("requestId") != request_id
        or saved.get("shortage") != 20
        or saved.get("status") != "pending_dispatch"
    ):
        raise SystemExit("The saved request does not match the expected intake result")
    print(f"Intake passed for {request_id}. Shortage: 20. Retry and read returned the same request.")


if __name__ == "__main__":
    main()
