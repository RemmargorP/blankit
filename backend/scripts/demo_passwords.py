"""Give every demo hub, shelter and driver a username and a password.

From backend/, choose a JSON file outside the repository:
    python -m scripts.demo_passwords --passwords-file /private/path/blankit-passwords.json
Add --account ACCOUNT_ID and, optionally, --profile PROFILE to store them on AWS.
Only salted hashes are stored there, and the command never prints a password.
Running it again with an edited file changes the passwords.
"""

import argparse
import json
import os
import secrets
from pathlib import Path

import boto3

from src import password_login

from . import demo_login

ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # No letters or digits that look alike.


def usernames():
    """"Kamla Nagar" signs in as kamla-nagar."""
    fixtures = json.loads(Path(demo_login.FIXTURES).read_text(encoding="utf-8"))
    return {password_login.normal(record["name"]): (role, record[field])
            for role, field in demo_login.ROLES.items() for record in fixtures[role + "s"]}


def create_or_load(path):
    path = demo_login.private_path(path)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        passwords = {name: "".join(secrets.choice(ALPHABET) for _ in range(10)) for name in usernames()}
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
            json.dump(passwords, file, indent=2)
            file.write("\n")
    passwords = json.loads(path.read_text(encoding="utf-8"))
    if set(passwords) != set(usernames()):
        raise ValueError("The passwords file does not match the demo usernames.")
    if any(not isinstance(value, str) or not 8 <= len(value) <= 128 for value in passwords.values()):
        raise ValueError("Every password needs 8 to 128 characters.")
    return passwords


def provision(table, passwords):
    people = usernames()
    for name, password in passwords.items():
        table.put_item(Item=password_login.user_record(name, password, *people[name]))
    return len(passwords)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--passwords-file", required=True, type=Path)
    parser.add_argument("--account", help="If provided, store the hashed passwords on this AWS account")
    parser.add_argument("--profile")
    args = parser.parse_args()
    passwords = create_or_load(args.passwords_file)
    print(f"Private passwords file ready for {len(passwords)} people.")
    if args.account:
        session = boto3.Session(profile_name=args.profile, region_name=demo_login.REGION)
        outputs = demo_login.development_stack(session, args.account)
        print(f"Stored {provision(session.resource('dynamodb').Table(outputs['TableName']), passwords)} hashed passwords.")


if __name__ == "__main__":
    main()
