"""Username and password sign-in. A correct pair gets a random session code for the API."""

import hashlib
import hmac
import secrets

if __package__:
    from . import trips
else:
    import trips


SESSION_SECONDS = 7 * 24 * 3600
WRONG = {"message": "Wrong username or password"}


def user_key(username):
    return {"pk": f"USER#{username}", "sk": "METADATA"}


def normal(username):
    """Accept "Shelter A" as well as "shelter-a"."""
    return "-".join(username.lower().split())


def digest(password, salt):
    return hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt), n=2**14, r=8, p=1).hex()


def user_record(username, password, role, entity_id):
    salt = secrets.token_hex(16)
    return {**user_key(username), "role": role, "entityId": entity_id, "salt": salt,
            "passwordHash": digest(password, salt)}


def sign_in(table, payload):
    username, password = payload.get("username"), payload.get("password")
    if not (isinstance(username, str) and isinstance(password, str)
            and 0 < len(username) <= 64 and 0 < len(password) <= 128):
        raise ValueError("username and password are required")
    user = trips.get_item(table, user_key(normal(username)))
    # Hash even for an unknown name, so the reply time does not reveal which names exist.
    given = digest(password, user["salt"] if user else "00" * 16)
    if not user or not hmac.compare_digest(given, user["passwordHash"]):
        return 401, WRONG
    code = secrets.token_urlsafe(32)
    expires = trips.now_epoch() + SESSION_SECONDS
    table.put_item(Item={
        "pk": f"LOGIN#{hashlib.sha256(code.encode('ascii')).hexdigest()}", "sk": "METADATA",
        "role": user["role"], "entityId": user["entityId"], "expiresAt": expires,
    })
    return 200, {"code": code, "expiresAt": expires}
