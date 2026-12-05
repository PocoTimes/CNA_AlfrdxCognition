"""Shared helpers for the integration layer. Python 3.10+, standard library only.

Every script in integration/ adds this folder to sys.path and imports from here.
Nothing in here writes outside integration/.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

INTEG_ROOT = Path(__file__).resolve().parent
PACK_ROOT = INTEG_ROOT.parent
MESSAGE_SCHEMA = PACK_ROOT / "schema" / "message.schema.json"

# Fields we add on top of schema/message.schema.json when POSTing to /reply (see contract.md).
REPLY_EXTRAS = {"transcript", "transcript_source", "attachment_paths", "staged"}
TRANSCRIPT_SOURCES = {"elevenlabs", "organiser_file", "none"}


def load_env(path: Path | None = None) -> None:
    """Load KEY=VALUE lines from the repo's single .env into os.environ (real env vars win)."""
    path = path or PACK_ROOT / ".env"
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key.strip(), value)


def env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or default


def rel(path: Path | str) -> str:
    """Path relative to the pack root, POSIX style (the form used in every source.file)."""
    p = Path(path).resolve()
    try:
        return p.relative_to(PACK_ROOT).as_posix()
    except ValueError:
        return p.as_posix()


def pack_path(relative: str) -> Path:
    return PACK_ROOT / relative


def log(tag: str, *parts: Any) -> None:
    print(f"[{tag}]", *parts, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- schema


def validate_message(rec: dict) -> list[str]:
    """Minimal stdlib check of a message record against schema/message.schema.json.

    Accepts the REPLY_EXTRAS fields from contract.md on top of the schema.
    Returns a list of error strings (empty = valid).
    """
    schema = json.loads(MESSAGE_SCHEMA.read_text(encoding="utf-8"))
    props = schema["properties"]
    errors: list[str] = []
    if not isinstance(rec, dict):
        return ["record is not an object"]
    for key in schema["required"]:
        if key not in rec:
            errors.append(f"missing required field: {key}")
    extra = set(rec) - set(props) - REPLY_EXTRAS
    if extra:
        errors.append(f"unexpected fields: {sorted(extra)}")
    if not isinstance(rec.get("id"), str) or not rec.get("id"):
        errors.append("id must be a non-empty string")
    if rec.get("client") not in props["client"]["enum"]:
        errors.append(f"client not in enum: {rec.get('client')!r}")
    if rec.get("channel") not in props["channel"]["enum"]:
        errors.append(f"channel not in enum: {rec.get('channel')!r}")
    src = rec.get("source")
    if not isinstance(src, dict) or not isinstance(src.get("file"), str) or not src.get("file"):
        errors.append("source must be an object with a non-empty file")
    else:
        extra_src = set(src) - {"file", "line", "message_id"}
        if extra_src:
            errors.append(f"unexpected source fields: {sorted(extra_src)}")
        if "line" in src and (not isinstance(src["line"], int) or isinstance(src["line"], bool) or src["line"] < 1):
            errors.append("source.line must be an integer >= 1")
        if "message_id" in src and not isinstance(src["message_id"], str):
            errors.append("source.message_id must be a string")
    for key in ("timestamp", "sender", "body"):
        if key in rec and not isinstance(rec[key], str):
            errors.append(f"{key} must be a string")
    for key in ("attachments", "recipients", "attachment_paths"):
        if key in rec and (not isinstance(rec[key], list) or not all(isinstance(x, str) for x in rec[key])):
            errors.append(f"{key} must be a list of strings")
    for key in ("subject", "transcript_file", "transcript"):
        if key in rec and rec[key] is not None and not isinstance(rec[key], str):
            errors.append(f"{key} must be a string or null")
    if "transcript_source" in rec and rec["transcript_source"] not in TRANSCRIPT_SOURCES:
        errors.append(f"transcript_source must be one of {sorted(TRANSCRIPT_SOURCES)}")
    if "staged" in rec and not isinstance(rec["staged"], bool):
        errors.append("staged must be a boolean")
    return errors


# --------------------------------------------------------------------------- HTTP


def http_json(method: str, url: str, body: Any = None, timeout: float = 60) -> Any:
    """Send JSON, return parsed JSON. Raises RuntimeError with the server's text on HTTP errors."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"{method} {url} -> HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:500]}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"{method} {url} -> {exc.reason}") from exc
    return json.loads(raw) if raw else None


def multipart(fields: dict[str, str], files: dict[str, tuple[str, bytes, str]]) -> tuple[bytes, str]:
    """Encode multipart/form-data. files: name -> (filename, bytes, content_type)."""
    boundary = "----kk" + os.urandom(12).hex()
    out = bytearray()
    for name, value in fields.items():
        out += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
    for name, (filename, content, ctype) in files.items():
        out += (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode()
        out += content + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"
