#!/usr/bin/env python3
"""ComplyOS macOS collector: FileVault status and local admin group members, signed and exported or uploaded.

Uses only built-in macOS tools (fdesetup, dscl) and the Python standard library.
"""
import argparse, base64, datetime, hashlib, hmac, json, pathlib, subprocess, urllib.request

def run(*cmd):
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        return out.returncode, out.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return 1, ""

def filevault():
    code, out = run("fdesetup", "status")
    if code != 0 or not out:
        return "Unknown"
    first = out.splitlines()[0]
    if "FileVault is On" in first:
        return "Protected"
    if "FileVault is Off" in first:
        return "Unencrypted"
    if "Encryption in progress" in out or "Decryption in progress" in out:
        return "InProgress"
    return "Unknown"

def admins():
    code, out = run("dscl", ".", "-read", "/Groups/admin", "GroupMembership")
    if code != 0 or "GroupMembership:" not in out:
        return None
    return sorted(set(out.split("GroupMembership:", 1)[1].split()))

def collect():
    members = admins()
    facts = [{"group": "Local administrators", "members": members, "status": "Observed"} if members is not None
             else {"group": "Local administrators", "status": "Unknown"},
             {"signal": "filevault", "protection": filevault()}]
    return facts

def main():
    p = argparse.ArgumentParser()
    p.add_argument("config")
    p.add_argument("output")
    args = p.parse_args()
    cfg = json.loads(pathlib.Path(args.config).read_text())
    facts = collect()
    status = "Unknown" if facts[0]["status"] == "Unknown" and facts[1]["protection"] == "Unknown" else "Observed"
    payload = json.dumps(dict(source=cfg["device"], owner=cfg.get("owner"), mode="Imported", status=status, collector="macos-posture/1",
                              observed=datetime.datetime.now(datetime.timezone.utc).isoformat(), facts=facts)).encode()
    bundle = json.dumps(dict(device=cfg["device"], payload=base64.b64encode(payload).decode(),
                             mac=hmac.new(bytes.fromhex(cfg["key"]), payload, hashlib.sha256).hexdigest())).encode()
    out = pathlib.Path(args.output)
    out.write_bytes(bundle)
    out.chmod(0o600)
    if cfg.get("url"):
        if not cfg["url"].startswith("https://"):
            raise ValueError("HTTPS required")
        urllib.request.urlopen(urllib.request.Request(cfg["url"], bundle, {"Content-Type": "application/json"}), timeout=20).read()

if __name__ == "__main__":
    main()
