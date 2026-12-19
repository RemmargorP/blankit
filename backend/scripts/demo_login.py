"""Create private demo login codes and optionally provision them on AWS.

From backend/, choose a JSON file outside the repository:
    python -m scripts.demo_login --codes-file /private/path/demo-login-codes.json
To provision an existing Sydney development stack, add --account ACCOUNT_ID
and, optionally, --profile PROFILE. The command never prints login codes.
"""

import argparse
import hashlib
import json
import os
import re
import secrets
from pathlib import Path

import boto3


REGION = "ap-southeast-2"
STACK = "blanket-run-dev"
FIXTURES = Path(__file__).resolve().parents[1] / "demo" / "fixtures.json"
ROLES = {"hub": "hubId", "shelter": "shelterId", "volunteer": "volunteerId"}
TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")
ENTITY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


def demo_identities():
    with FIXTURES.open(encoding="utf-8") as file:
        fixtures = json.load(file)
    return {
        role: {record[id_field] for record in fixtures[role + "s"]}
        for role, id_field in ROLES.items()
    }


def private_path(value):
    path = Path(value).expanduser().resolve()
    backend = Path(__file__).resolve().parents[1]
    repository = next(
        (parent for parent in (backend, *backend.parents) if (parent / ".git").exists()),
        backend,
    )
    if path.is_relative_to(repository) or any((parent / ".git").exists() for parent in path.parents):
        raise ValueError("Choose a private codes file outside the Git repository.")
    return path


def validate_code(role, entity_id, code):
    if role not in ROLES or not isinstance(entity_id, str) or not ENTITY_PATTERN.fullmatch(entity_id):
        raise ValueError("Demo login has an invalid role or entity ID.")
    if not isinstance(code, str) or not TOKEN_PATTERN.fullmatch(code):
        raise ValueError("Demo login must be a generated 32-byte URL-safe token.")


def validate_codes(codes):
    identities = demo_identities()
    if not isinstance(codes, dict) or set(codes) != set(identities):
        raise ValueError("The private codes file does not match the demo roles.")
    used_codes = set()
    for role, ids in identities.items():
        entries = codes[role]
        if not isinstance(entries, dict) or set(entries) != ids:
            raise ValueError(f"The private codes file does not match the demo {role} IDs.")
        for entity_id, code in entries.items():
            validate_code(role, entity_id, code)
            if code in used_codes:
                raise ValueError("Each demo actor must have a different login code.")
            used_codes.add(code)


def load_codes(path):
    path = private_path(path)
    with path.open(encoding="utf-8") as file:
        codes = json.load(file)
    validate_codes(codes)
    return codes


def create_or_load_codes(path):
    path = private_path(path)
    if path.exists():
        return load_codes(path)

    codes = {
        role: {entity_id: secrets.token_urlsafe(32) for entity_id in sorted(ids)}
        for role, ids in demo_identities().items()
    }
    validate_codes(codes)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return load_codes(path)
    with os.fdopen(descriptor, "w", encoding="utf-8") as file:
        json.dump(codes, file, indent=2)
        file.write("\n")
    return codes


def provision_code(table, role, entity_id, code):
    """Create one active login per actor without storing its plaintext code."""
    validate_code(role, entity_id, code)
    digest = hashlib.sha256(code.encode("utf-8")).hexdigest()
    login = {
        "pk": f"LOGIN#{digest}", "sk": "METADATA",
        "role": role, "entityId": entity_id,
    }
    guard = {
        "pk": f"LOGIN_ID#{role}#{entity_id}", "sk": "METADATA",
        "loginDigest": digest,
    }
    client = table.meta.client
    try:
        client.transact_write_items(TransactItems=[
            {"Put": {
                "TableName": table.name, "Item": item,
                "ConditionExpression": "attribute_not_exists(pk)",
            }}
            for item in (login, guard)
        ])
    except client.exceptions.TransactionCanceledException:
        existing = [
            table.get_item(Key={"pk": item["pk"], "sk": item["sk"]}, ConsistentRead=True).get("Item")
            for item in (login, guard)
        ]
        if existing == [login, guard]:
            return False
        if any(existing):
            raise RuntimeError(f"A different login is already registered for {role} {entity_id}.")
        raise
    return True


def provision_demo_logins(table, codes):
    validate_codes(codes)
    return sum(
        provision_code(table, role, entity_id, code)
        for role, entries in codes.items()
        for entity_id, code in entries.items()
    )


def development_stack(session, account):
    if session.client("sts").get_caller_identity()["Account"] != account:
        raise SystemExit("Connected AWS account is not the intended Sydney development account.")
    stack = session.client("cloudformation").describe_stacks(StackName=STACK)["Stacks"][0]
    if stack["StackStatus"] not in {"CREATE_COMPLETE", "UPDATE_COMPLETE"}:
        raise SystemExit("The development stack is not ready.")
    return {output["OutputKey"]: output["OutputValue"] for output in stack["Outputs"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codes-file", required=True, type=Path)
    parser.add_argument("--account", help="If provided, provision login records on this AWS account")
    parser.add_argument("--profile")
    args = parser.parse_args()
    codes = create_or_load_codes(args.codes_file)
    print(f"Private demo file ready with {sum(map(len, codes.values()))} codes.")
    if args.account:
        session = boto3.Session(profile_name=args.profile, region_name=REGION)
        outputs = development_stack(session, args.account)
        table = session.resource("dynamodb").Table(outputs["TableName"])
        if not table.get_item(Key={"pk": "NETWORK#delhi", "sk": "METADATA"}, ConsistentRead=True).get("Item"):
            raise SystemExit("Seed a fresh Delhi table before provisioning Delhi logins.")
        added = provision_demo_logins(table, codes)
        print(f"Created {added} login records. Existing codes were preserved.")


if __name__ == "__main__":
    main()
