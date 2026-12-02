#!/usr/bin/env python3
"""Open EVWatch's Wi-Fi console or upload through ArduinoOTA."""

import argparse
import hashlib
import hmac
import importlib.util
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys

import cloud_maintenance

ROOT = Path(__file__).resolve().parents[1]
SECRET = ROOT / "include" / "EvWatchMaintenanceSecret.h"
CORE = Path(os.environ.get("PLATFORMIO_CORE_DIR", "~/.platformio")).expanduser()
ENVIRONMENT = "esp32-s3-devkitc-1"
DEFAULT_HOST = "evwatch.local"


def initialize():
    try:
        fd = os.open(SECRET, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        print("Local maintenance password already exists.")
        return
    with os.fdopen(fd, "w", encoding="ascii") as file:
        file.write(f'#pragma once\n#define EVWATCH_MAINTENANCE_PASSWORD "{secrets.token_hex(24)}"\n')
    print("Created the local maintenance password. Include it in the first USB upload.")


def password():
    match = re.search(r'^#define EVWATCH_MAINTENANCE_PASSWORD "([0-9a-f]{48})"$',
                      SECRET.read_text(encoding="ascii"), re.MULTILINE)
    if not match:
        raise ValueError("Local maintenance password is invalid.")
    return match[1]


def monitor(host, key):
    with socket.create_connection((host, 2323), timeout=8) as connection:
        with connection.makefile("rb") as reader:
            marker, _, nonce = reader.readline(48).strip().partition(b" ")
            if marker != b"EVWATCH/1" or not re.fullmatch(rb"[0-9a-f]{32}", nonce):
                raise ValueError("Unexpected console challenge.")
            response = hmac.new(key.encode("ascii"), nonce, hashlib.sha256).hexdigest()
            connection.sendall(response.encode("ascii") + b"\n")
            if reader.readline(8).strip() != b"OK":
                raise PermissionError("Console authentication was rejected.")
            connection.settimeout(None)
            while chunk := reader.read1(4096):
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()


def upload(host, key, version=None):
    pio = shutil.which("pio") or str(Path.home() / ".platformio" / "penv" / "bin" / "pio")
    env = os.environ.copy()
    if version is not None:
        if not 1 <= version <= 2147483647:
            raise ValueError("Firmware version must be a positive integer.")
        env["PLATFORMIO_BUILD_FLAGS"] = (env.get("PLATFORMIO_BUILD_FLAGS", "") +
                                         f" -DEVWATCH_FIRMWARE_VERSION={version}").strip()
    subprocess.run([pio, "run", "-e", ENVIRONMENT], cwd=ROOT, env=env, check=True)
    uploader = CORE / "packages" / "framework-arduinoespressif32" / "tools" / "espota.py"
    if not uploader.is_file():
        raise FileNotFoundError("The ESP32 ArduinoOTA uploader is missing from PlatformIO.")
    spec = importlib.util.spec_from_file_location("evwatch_espota", uploader)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    image = ROOT / ".pio" / "build" / ENVIRONMENT / "firmware.bin"
    # Pass the password in memory, without putting it on the command line or in debug logs.
    return module.main(["--ip", host, "--auth", key, "--file", str(image)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    commands.add_parser("init", help="Generate a local password for the first USB flash")
    cloud_maintenance.add_commands(commands.add_parser("cloud", help="Read remote logs and publish signed firmware"))
    for name in ("find", "monitor", "upload"):
        command = commands.add_parser(name)
        command.add_argument("host", nargs="?", default=DEFAULT_HOST,
                             help=f"ESP32 IP or local name (default: {DEFAULT_HOST})")
        if name == "upload":
            command.add_argument("--version", type=int, help="Keep or increase the installed cloud firmware version")
    args = parser.parse_args()
    if args.mode == "init":
        initialize()
        return 0

    if args.mode == "cloud":
        pio = shutil.which("pio") or str(CORE / "penv" / "bin" / "pio")
        cloud_maintenance.run(args, pio)
        return 0

    try:
        ip = socket.gethostbyname(args.host)
    except socket.gaierror:
        raise ValueError(f"Could not find {args.host}. Check that both devices share a Wi-Fi network, "
                         "or pass the ESP32's IP address.") from None
    if args.mode == "find":
        print(ip)
    elif args.mode == "monitor":
        monitor(ip, password())
    else:
        return upload(ip, password(), args.version)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Maintenance failed: {error}", file=sys.stderr)
        sys.exit(1)
