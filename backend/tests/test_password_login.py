"""Username and password sign-in for everyone except the admin."""

import json
import tempfile
from pathlib import Path

from scripts import demo_passwords
from src import browser_auth, password_login, requests_api, trips
from test_demo_reset_admin import ResetAdminTests as _ResetAdminTests


class PasswordLoginTests(_ResetAdminTests):
    for _name in [n for n in dir(_ResetAdminTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "passwords.json"
        self.passwords = demo_passwords.create_or_load(self.file)
        demo_passwords.provision(self.table, {name: self.passwords[name] for name in ("asha", "kamla-nagar", "shelter-a")})

    def login(self, username, password, expected=200):
        result = requests_api.handler({"routeKey": "POST /login", "body": json.dumps(
            {"username": username, "password": password})}, None)
        self.assertEqual(result["statusCode"], expected, result["body"])
        return json.loads(result["body"])

    def authorize(self, code, **headers):
        return browser_auth.handler({"headers": {"Authorization": "Bearer " + code, **headers}}, None)

    def test_each_person_becomes_only_themself(self):
        for username, role, identity in (("asha", "volunteer", "volunteer-a"), ("Kamla Nagar", "hub", "hub-a"),
                                         (" SHELTER A ", "shelter", "shelter-a")):
            code = self.login(username, self.passwords[password_login.normal(username)])["code"]
            for headers in ({}, {"X-Act-As": "hub/hub-b"}):
                self.assertEqual(self.authorize(code, **headers)["context"], {"role": role, "entityId": identity})

    def test_wrong_or_missing_details_are_refused_alike(self):
        wrong = self.login("asha", "not-the-password", 401)
        self.assertEqual(wrong, self.login("nobody", self.passwords["asha"], 401))
        self.assertEqual(wrong, self.login("admin", self.admin, 401))
        self.login("kamla-nagar", self.passwords["asha"], 401)
        for username, password in (("", "x"), ("asha", ""), (None, "x"), ("asha", 5), ("a" * 65, "x"), ("asha", "x" * 129)):
            self.login(username, password, 400)

    def test_a_session_ends(self):
        code = self.login("asha", self.passwords["asha"])["code"]
        item = next(i for i in self.table.scan()["Items"] if "expiresAt" in i)
        item["expiresAt"] = trips.now_epoch()
        self.table.put_item(Item=item)
        self.assertEqual(self.authorize(code), {"isAuthorized": False})
        self.assertTrue(self.authorize(self.admin)["isAuthorized"])  # The admin code has no end date.

    def test_only_hashes_are_stored_and_reset_keeps_them(self):
        self.login("asha", self.passwords["asha"])
        self.assertNotIn(self.passwords["asha"], str(self.table.scan()["Items"]))
        self.admin_call("POST /demo/reset", body={"confirm": True})
        self.login("asha", self.passwords["asha"])

    def test_passwords_file(self):
        self.assertEqual(len(self.passwords), 22)
        self.assertEqual(demo_passwords.create_or_load(self.file), self.passwords)
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        demo_passwords.provision(self.table, {"asha": "a-new-password"})
        self.login("asha", self.passwords["asha"], 401)
        self.login("asha", "a-new-password")


del _ResetAdminTests
