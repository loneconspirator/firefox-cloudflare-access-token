#!/usr/bin/python3
"""Optional macOS helper: keeps the service token in the Keychain and rotates it.

  access_token_helper.py setup --account ID --zone example.com [--exclude HOST]
  access_token_helper.py sync      add new Access applications
  access_token_helper.py rotate    get a new secret
  access_token_helper.py status

Firefox starts it with other arguments, and then it speaks native messaging.
"""
import argparse
import getpass
import json
import re
import struct
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

EXTENSION_ID = "cloudflare-access-token@loneconspirator.github.io"
HOST_NAME = "cloudflare_access_token"
KEYCHAIN = "cloudflare-access-token-firefox"
SUPPORT = Path.home() / "Library/Application Support"
CONFIG = SUPPORT / "cloudflare-access-token/config.json"
MANIFEST = SUPPORT / f"Mozilla/NativeMessagingHosts/{HOST_NAME}.json"
GRACE = timedelta(minutes=5)


class ApiError(RuntimeError):
    def __init__(self, status, message):
        super().__init__(f"Cloudflare API {status}: {message}")
        self.status = status


def keychain_read(account):
    run = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN, "-a", account, "-w"],
                         capture_output=True, text=True)
    if run.returncode:
        raise RuntimeError(f"Keychain has no {account}: {run.stderr.strip()}")
    return run.stdout.strip()


def keychain_write(account, value):
    if not re.fullmatch(r"[A-Za-z0-9._-]+", value):
        raise RuntimeError(f"Unexpected characters in {account}")
    # Through stdin, so the value never shows up in the process list.
    subprocess.run(["/usr/bin/security", "-i"], check=True, capture_output=True, text=True,
                   input=f"add-generic-password -U -s {KEYCHAIN} -a {account} -w {value}\n")
    if keychain_read(account) != value:
        raise RuntimeError(f"Keychain did not keep the new {account}")


def load_config():
    if not CONFIG.exists():
        raise RuntimeError("Not set up yet: run access_token_helper.py setup")
    return json.loads(CONFIG.read_text())


def save_config(config):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(config, indent=2) + "\n")


def api_token(config):
    command = config.get("api_token_command")
    if not command:
        return keychain_read("api_token")
    run = subprocess.run(["/bin/sh", "-c", command], capture_output=True, text=True, timeout=20)
    if run.returncode or not run.stdout.strip():
        raise RuntimeError(f"api_token_command gave no token: {run.stderr.strip()}")
    return run.stdout.strip()


def cloudflare(config, method, path, body=None):
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{config['account_id']}/access{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {api_token(config)}", "Content-Type": "application/json",
                 "User-Agent": "cloudflare-access-token-helper"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        try:
            reason = ", ".join(e["message"] for e in json.load(error)["errors"])
        except (ValueError, KeyError, TypeError):
            reason = error.reason
        raise ApiError(error.code, reason)


def list_all(config, path):
    items, page = [], 1
    while True:
        data = cloudflare(config, "GET", f"{path}?per_page=50&page={page}")
        items += data["result"]
        if page >= ((data.get("result_info") or {}).get("total_pages") or 1):
            return items
        page += 1


def now(offset=timedelta()):
    return (datetime.now(timezone.utc) + offset).strftime("%Y-%m-%dT%H:%M:%SZ")


def status():
    config = load_config()
    return {k: config[k] for k in ("sites", "rotated_at", "expires_at")}


def credentials():
    return {**status(), "client_id": load_config()["client_id"], "client_secret": keychain_read("client_secret"),
            "helper_path": str(Path(__file__).resolve())}


def rotate():
    config = load_config()
    path = f"/service_tokens/{config['token_id']}"
    grace = True
    try:
        new = cloudflare(config, "POST", f"{path}/rotate", {"previous_client_secret_expires_at": now(GRACE)})
    except ApiError as error:
        # Cloudflare allows no grace period for a secret reported as leaked.
        if error.status != 400:
            raise
        grace = False
        new = cloudflare(config, "POST", f"{path}/rotate", {})
    keychain_write("client_secret", new["result"]["client_secret"])
    config["rotated_at"] = now()
    save_config(config)
    config["expires_at"] = cloudflare(config, "POST", f"{path}/refresh")["result"]["expires_at"]
    save_config(config)
    return {**credentials(), "grace": grace}


def sync(assume_yes=False):
    """Accept the token on every application in the zones that has a login (allow) policy."""
    config = load_config()
    include = {"service_token": {"token_id": config["token_id"]}}
    ready, todo = [], []
    for app in list_all(config, "/apps"):
        domain = (app.get("domain") or "").rstrip("/")
        host = domain.split("/")[0]
        policies = app.get("policies") or []
        if (app["type"] != "self_hosted" or host in config["exclude"]
                or not any(host == zone or host.endswith("." + zone) for zone in config["zones"])
                or not any(p["decision"] == "allow" for p in policies)):
            continue
        if any(include in p["include"] for p in policies):
            ready.append(domain)
        else:
            todo.append((domain, app["id"]))
    if todo:
        print("These applications will accept the token instead of a login:")
        print("\n".join(f"  {domain}" for domain, _ in todo))
        if not assume_yes and input("Add the policy to them? [y/N] ").strip().lower() != "y":
            todo = []
    for domain, app_id in todo:
        cloudflare(config, "POST", f"/apps/{app_id}/policies", {
            "name": config["token_name"], "decision": "non_identity", "include": [include]})
        ready.append(domain)
    config["sites"] = config.get("fixed_sites") or sorted(ready)
    save_config(config)


def setup(args):
    config = json.loads(CONFIG.read_text()) if CONFIG.exists() else {
        "token_name": args.token_name, "exclude": [], "sites": []}
    if args.account:
        config["account_id"] = args.account
    if args.zone:
        config["zones"] = args.zone
    if args.exclude:
        config["exclude"] = args.exclude
    if args.site:
        config["fixed_sites"] = args.site
    if args.api_token_command:
        config["api_token_command"] = args.api_token_command
    if not config.get("account_id") or not config.get("zones"):
        raise RuntimeError("setup needs --account and --zone")
    if not config.get("api_token_command"):
        try:
            keychain_read("api_token")
        except RuntimeError:
            keychain_write("api_token", getpass.getpass("Cloudflare API token: ").strip())
    if not config.get("token_id"):
        if any(t["name"] == config["token_name"] for t in list_all(config, "/service_tokens")):
            raise RuntimeError(f"A service token named {config['token_name']} exists; use --token-name")
        token = cloudflare(config, "POST", "/service_tokens",
                           {"name": config["token_name"], "duration": "8760h"})["result"]
        keychain_write("client_secret", token["client_secret"])
        config.update(token_id=token["id"], client_id=token["client_id"],
                      rotated_at=now(), expires_at=token["expires_at"])
    save_config(config)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps({
        "name": HOST_NAME, "description": "Cloudflare Access service token helper",
        "path": str(Path(__file__).resolve()), "type": "stdio",
        "allowed_extensions": [EXTENSION_ID]}, indent=2) + "\n")
    sync(args.yes)


def serve():
    handlers = {"get": credentials, "rotate": rotate}
    while True:
        header = sys.stdin.buffer.read(4)
        if len(header) < 4:
            return
        message = json.loads(sys.stdin.buffer.read(struct.unpack("=I", header)[0]))
        try:
            reply = {"ok": True, **handlers[message["action"]]()}
        except Exception as error:
            reply = {"ok": False, "error": str(error) or repr(error)}
        body = json.dumps(reply).encode()
        sys.stdout.buffer.write(struct.pack("=I", len(body)) + body)
        sys.stdout.buffer.flush()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("setup", "sync", "rotate", "status"):
        sub = commands.add_parser(name)
        if name in ("setup", "sync"):
            sub.add_argument("--yes", action="store_true", help="do not ask before adding policies")
        if name == "setup":
            sub.add_argument("--account", help="Cloudflare account ID")
            sub.add_argument("--zone", action="append", help="domain to cover; repeatable")
            sub.add_argument("--exclude", action="append", help="hostname to leave alone; repeatable")
            sub.add_argument("--site", action="append",
                             help="where to send the token, such as '*.example.com', instead of "
                                  "listing each application; repeatable")
            sub.add_argument("--token-name", default="firefox")
            sub.add_argument("--api-token-command",
                             help="shell command that prints the API token, instead of the Keychain")
    args = parser.parse_args()
    try:
        if args.command == "setup":
            setup(args)
        elif args.command == "sync":
            sync(args.yes)
        elif args.command == "rotate":
            rotate()
        print(json.dumps(status(), indent=2))
    except (RuntimeError, urllib.error.URLError) as error:
        sys.exit(f"error: {error}")


if __name__ == "__main__":
    # Firefox passes the manifest path and the extension ID.
    if len(sys.argv) == 3 and sys.argv[2] == EXTENSION_ID:
        serve()
    else:
        main()
