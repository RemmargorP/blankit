"""Provision one private, application-only demo admin login."""
import argparse
import hashlib
import json
import os
import secrets
from pathlib import Path

import boto3
from .demo_login import REGION, TOKEN_PATTERN, development_stack, private_path


def admin_code(path):
    path = private_path(path)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                json.dump({"admin": secrets.token_urlsafe(32)}, file)
                file.write("\n")
    code = json.loads(path.read_text(encoding="utf-8"))["admin"]
    if not isinstance(code, str) or not TOKEN_PATTERN.fullmatch(code):
        raise ValueError("Invalid admin code file")
    return code


def provision_admin(table, code):
    digest = hashlib.sha256(code.encode()).hexdigest()
    items = [
        {"pk": f"LOGIN#{digest}", "sk": "METADATA", "role": "admin", "entityId": "admin"},
        {"pk": "LOGIN_ID#admin#admin", "sk": "METADATA", "loginDigest": digest},
    ]
    client = table.meta.client
    try:
        client.transact_write_items(TransactItems=[
            {"Put": {"TableName": table.name, "Item": item,
                     "ConditionExpression": "attribute_not_exists(pk)"}} for item in items
        ])
    except client.exceptions.TransactionCanceledException:
        existing = [table.get_item(Key={"pk": item["pk"], "sk": item["sk"]},
                                   ConsistentRead=True).get("Item") for item in items]
        if existing != items:
            raise RuntimeError("A different admin login already exists") from None
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", required=True)
    parser.add_argument("--codes-file", required=True, type=Path)
    parser.add_argument("--profile")
    args = parser.parse_args()
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    table = session.resource("dynamodb").Table(development_stack(session, args.account)["TableName"])
    provision_admin(table, admin_code(args.codes_file))
    print("Private demo admin code is ready.")


if __name__ == "__main__":
    main()
