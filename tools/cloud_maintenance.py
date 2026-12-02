"""Owner-authenticated Supabase maintenance commands."""

import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://wmzdkwdzdmliknvpznuw.supabase.co"
BOARD = "evwatch-esp32-s3-n16r8"
ENVIRONMENT = "esp32-s3-devkitc-1"
PUBLIC_HEADER = ROOT / "include" / "EvWatchOtaTrust.h"
IMAGE_IDENTITY_OFFSET = 24 + 8 + 256


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, *, method=None, payload=None, headers=None, timeout=30):
    req = Request(url, data=payload, headers=headers or {}, method=method)
    try:
        with build_opener(NoRedirect()).open(req, timeout=timeout) as response:
            return response.read(2_000_000)
    except HTTPError as error:
        # Avoid formatting signed URLs, requests, authorization headers, or Firebase responses.
        raise ValueError(f"{urlsplit(url).hostname} returned HTTP {error.code}.") from None


def firebase_api_key():
    key = os.environ.get("EVWATCH_FIREBASE_WEB_API_KEY")
    if key:
        return key
    config = ROOT.parent / "EVWatch Android app" / "app" / "google-services.json"
    if config.is_file():
        clients = json.loads(config.read_text()).get("client", [])
        for client in clients:
            for entry in client.get("api_key", []):
                if entry.get("current_key"):
                    return entry["current_key"]
    raise ValueError("Set EVWATCH_FIREBASE_WEB_API_KEY to the EVWatch Firebase Web API key.")


class OwnerSession:
    def __init__(self, token_prompt):
        self.token = os.environ.get("EVWATCH_FIREBASE_ID_TOKEN")
        self.refresh_token = None
        self.expires = 0
        if token_prompt and not self.token:
            self.token = getpass.getpass("Firebase ID token: ").strip()
            if not self.token:
                raise ValueError("A Firebase ID token is required.")
        if self.token:
            return
        self.firebase_key = firebase_api_key()
        email = input("EVWatch Firebase email: ").strip()
        password = getpass.getpass("Firebase password: ")
        raw = request("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?" +
                      urlencode({"key": self.firebase_key}),
                      payload=json.dumps({"email": email, "password": password,
                                          "returnSecureToken": True}).encode(),
                      headers={"Content-Type": "application/json"})
        session = json.loads(raw)
        self.refresh_token = session["refreshToken"]
        self.token = session["idToken"]
        self.expires = time.monotonic() + int(session["expiresIn"])

    def api(self, action, device, payload=None, **query):
        if self.refresh_token and time.monotonic() >= self.expires - 60:
            raw = request("https://securetoken.googleapis.com/v1/token?" +
                          urlencode({"key": self.firebase_key}),
                          payload=urlencode({"grant_type": "refresh_token", "refresh_token": self.refresh_token}).encode(),
                          headers={"Content-Type": "application/x-www-form-urlencoded"})
            session = json.loads(raw)
            self.token = session["id_token"]
            self.refresh_token = session["refresh_token"]
            self.expires = time.monotonic() + int(session["expires_in"])
        query = {"action": action, **query}
        if payload is None:
            query["deviceId"] = device
        else:
            payload = json.dumps({"deviceId": device, **payload}).encode()
        return json.loads(request(ORIGIN + "/functions/v1/app-api?" + urlencode(query),
                                  payload=payload, headers={"Content-Type": "application/json",
                                                           "X-Firebase-Token": self.token}))


def private_key_path(value):
    path = Path(value).expanduser().resolve()
    if path.is_relative_to(ROOT):
        raise ValueError("Keep the firmware signing key outside the ESP32 checkout.")
    return path


def trust_key(key):
    pem = subprocess.check_output(["openssl", "pkey", "-in", str(key), "-pubout"], text=True)
    if not re.fullmatch(r"-----BEGIN PUBLIC KEY-----\n(?:[A-Za-z0-9+/=]+\n)+-----END PUBLIC KEY-----\n", pem):
        raise ValueError("Unexpected PEM public key format.")
    import tempfile
    with tempfile.NamedTemporaryFile(dir=PUBLIC_HEADER.parent, mode="w", delete=False) as temporary:
        temporary.write('#pragma once\n#define EVWATCH_OTA_PUBLIC_KEY ')
        temporary.write(json.dumps(pem) + "\n")
    Path(temporary.name).replace(PUBLIC_HEADER)
    print("Installed the public trust key in include/EvWatchOtaTrust.h.")


def keygen(key):
    if PUBLIC_HEADER.exists():
        raise ValueError("A public trust key already exists. Keep using its original private key.")
    fd = os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as file:
            subprocess.run(["openssl", "genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256"],
                           stdout=file, check=True)
        trust_key(key)
    except (OSError, ValueError, subprocess.CalledProcessError):
        key.unlink(missing_ok=True)
        raise


def manifest_bytes(device, version, size, digest):
    return f"EVWATCH-OTA/1\n{device}\n{BOARD}\n{version}\n{size}\n{digest}\n".encode("ascii")


def publish(session, device, version, key, pio):
    if not PUBLIC_HEADER.is_file():
        raise ValueError("Generate the trust key and install it on the ESP32 over USB first.")
    if not key.is_file():
        raise FileNotFoundError("Firmware signing key not found.")
    public = subprocess.check_output(["openssl", "pkey", "-in", str(key), "-pubout"], text=True)
    if json.dumps(public) not in PUBLIC_HEADER.read_text():
        raise ValueError("The private signing key does not match the firmware trust key.")
    current = session.api("cloud-status", device).get("status")
    if not current:
        raise ValueError("No device firmware status yet. Install the trusted USB build and wait for it to report.")
    if version <= max(current["installed"], current["target"]):
        raise ValueError("Choose a version higher than the installed and last attempted versions.")
    env = os.environ.copy()
    env.pop("EVWATCH_FIREBASE_ID_TOKEN", None)
    env["PLATFORMIO_BUILD_FLAGS"] = (env.get("PLATFORMIO_BUILD_FLAGS", "") +
                                     f" -DEVWATCH_FIRMWARE_VERSION={version}").strip()
    subprocess.run([pio, "run", "-e", ENVIRONMENT], cwd=ROOT, env=env, check=True)
    image = (ROOT / ".pio" / "build" / ENVIRONMENT / "firmware.bin").read_bytes()
    if not 1 <= len(image) <= 6553600:
        raise ValueError("Firmware image does not fit the OTA slot.")
    identity = struct.Struct("<8sI24s")
    if len(image) < IMAGE_IDENTITY_OFFSET + identity.size:
        raise ValueError("Firmware is missing its embedded board/version record.")
    marker, built_version, built_board = identity.unpack_from(image, IMAGE_IDENTITY_OFFSET)
    if (marker != b"EVWOTA1\0" or built_version != version or
            built_board.rstrip(b"\0") != BOARD.encode("ascii")):
        raise ValueError("Built firmware does not match the requested board and version.")
    digest = hashlib.sha256(image).hexdigest()
    signature = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", str(key)],
                                        input=manifest_bytes(device, version, len(image), digest))
    manifest = {"board": BOARD, "version": version, "size": len(image), "sha256": digest,
                "signature": base64.b64encode(signature).decode("ascii")}
    url = session.api("cloud-upload", device, manifest)["url"]
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.netloc != urlsplit(ORIGIN).netloc or
            not parsed.path.startswith("/storage/v1/object/upload/sign/evwatch-firmware/")):
        raise ValueError("The server returned an unexpected signed upload location.")
    request(url, method="PUT", payload=image, headers={"Content-Type": "application/octet-stream"}, timeout=120)
    session.api("cloud-publish", device, manifest)
    print(f"Published signed version {version} for {device}.")


def log_tail(session, device, follow):
    cursor = None
    while True:
        query = {} if cursor is None else {"after": cursor}
        for row in session.api("cloud-logs", device, **query)["logs"]:
            # Device logs are untrusted. Strip terminal control characters.
            text = "".join(char for char in row["log_text"] if char in "\n\t" or 32 <= ord(char) < 127)
            print(text, end="" if text.endswith("\n") else "\n", flush=True)
            cursor = row["id"]
        if not follow:
            return
        time.sleep(4)


def add_commands(parser):
    parser.add_argument("--token", action="store_true", help="Prompt privately for an existing Firebase ID token")
    commands = parser.add_subparsers(dest="cloud_mode", required=True)
    key = commands.add_parser("keygen")
    key.add_argument("--key", required=True)
    commands.add_parser("status").add_argument("device")
    logs = commands.add_parser("logs")
    logs.add_argument("device")
    logs.add_argument("--follow", action="store_true")
    release = commands.add_parser("publish")
    release.add_argument("device")
    release.add_argument("version", type=int)
    release.add_argument("--key", required=True)


def run(args, pio):
    if args.cloud_mode == "keygen":
        keygen(private_key_path(args.key))
        return
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,32}", args.device):
        raise ValueError("Invalid EVWatch device ID.")
    session = OwnerSession(args.token)
    if args.cloud_mode == "status":
        print(json.dumps(session.api("cloud-status", args.device)["status"], indent=2))
    elif args.cloud_mode == "logs":
        log_tail(session, args.device, args.follow)
    else:
        if not 1 <= args.version <= 2147483647:
            raise ValueError("Firmware version must be a positive integer.")
        publish(session, args.device, args.version, private_key_path(args.key), pio)
