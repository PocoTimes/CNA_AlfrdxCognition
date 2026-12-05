#!/usr/bin/env python3
"""Telegram <-> agent gateway. Standard library only.

n8n Cloud cannot write to this laptop, so the parts that need local disk live here:
saving raw updates and media under integration/inbox/, running STT, enforcing the
client chat-id allowlist, and building message records for POST {AGENT_URL}/reply.
n8n keeps the Telegram trigger and the Telegram sends; it calls this gateway in between.

    python integration/gateway/server.py serve [--port 8001]   # HTTP, called by n8n
    python integration/gateway/server.py poll                  # no-n8n fallback: long-poll Telegram, send replies itself
    python integration/gateway/server.py chase                 # no-n8n fallback: workflow A from the command line

HTTP endpoints (all return {"replies": [{"chat_id", "text", "role"}], ...}; n8n sends each reply):
    POST /chase     {"client": "hughes"}            -> /compose, reply to the client chat
    POST /telegram  <Telegram update JSON>          -> live intake (text, voice, document, photo)
    POST /record    <ready-made message record>     -> replay intake (replay_pack.py --target n8n)
    GET  /health
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "transcribe"))
from kk_common import INTEG_ROOT, env, http_json, load_env, log, rel, validate_message  # noqa: E402

TAG = "GATEWAY"
INBOX = INTEG_ROOT / "inbox" / "telegram"
STAGED_TAG = re.compile(r"^\s*#staged\b[:\s]*", re.I)


def cfg() -> dict:
    return {
        "agent": env("AGENT_URL", "http://localhost:8000").rstrip("/"),
        "token": env("TELEGRAM_BOT_TOKEN"),
        "client_chat": env("TELEGRAM_CLIENT_CHAT_ID"),
        "fiona_chat": env("TELEGRAM_FIONA_CHAT_ID"),
        "client": env("CLIENT_ID", "hughes"),
        "client_name": env("CLIENT_SENDER_NAME", "Sam Hughes"),
    }


# --------------------------------------------------------------------------- Telegram API


def tg(method: str, payload: dict) -> dict:
    token = cfg()["token"]
    if not token:
        raise RuntimeError("TELEGRAM_BOT_TOKEN not set")
    return http_json("POST", f"https://api.telegram.org/bot{token}/{method}", payload, timeout=70)


def tg_download(file_id: str, dest_stem: str) -> Path:
    info = tg("getFile", {"file_id": file_id})["result"]
    remote = info["file_path"]
    dest = INBOX / f"{dest_stem}{Path(remote).suffix or ''}"
    url = f"https://api.telegram.org/file/bot{cfg()['token']}/{remote}"
    with urllib.request.urlopen(url, timeout=120) as resp:
        dest.write_bytes(resp.read())
    log(TAG, f"downloaded {remote} -> {rel(dest)}")
    return dest


def send_replies(replies: list[dict]) -> None:
    for r in replies:
        tg("sendMessage", {"chat_id": r["chat_id"], "text": r["text"]})
        log(TAG, f"sent to {r['role']} ({r['chat_id']})")


# --------------------------------------------------------------------------- core


def fiona_note(escalations: list[dict], header: str) -> str:
    lines = [header]
    for e in escalations:
        src = e.get("source") or {}
        where = src.get("file", "?") + (f":{src['line']}" if src.get("line") else "")
        staged = " [STAGED for demo]" if e.get("staged") else ""
        lines.append(f"- {e.get('item_id') or 'no item'}: {e['reason']}{staged}\n  source: {where}")
    return "\n".join(lines)


def route_agent_response(resp: dict, record: dict) -> list[dict]:
    """Turn an agent /reply response into Telegram replies (client follow-up, Fiona escalations)."""
    c = cfg()
    replies = []
    if resp.get("followup_text") and c["client_chat"]:
        replies.append({"role": "client", "chat_id": c["client_chat"], "text": resp["followup_text"]})
    if resp.get("escalations") and c["fiona_chat"]:
        replies.append({"role": "fiona", "chat_id": c["fiona_chat"],
                        "text": fiona_note(resp["escalations"], f"[Fiona] Needs your eyes ({record['id']}, {record['client']}):")})
    return [r for r in replies if r["chat_id"]]


def handle_record(record: dict) -> dict:
    errs = validate_message(record)
    if errs:
        return {"error": "invalid message record", "details": errs, "replies": []}
    resp = http_json("POST", f"{cfg()['agent']}/reply", record)
    return {"record_id": record["id"], "agent_response": resp, "replies": route_agent_response(resp, record)}


def handle_chase(client: str) -> dict:
    c = cfg()
    resp = http_json("POST", f"{c['agent']}/compose", {"client": client})
    replies = [{"role": "client", "chat_id": c["client_chat"], "text": resp["message_text"]}] if c["client_chat"] else []
    return {"agent_response": resp, "replies": replies}


def handle_update(update: dict) -> dict:
    c = cfg()
    msg = update.get("message") or update.get("edited_message") or (update if "chat" in update else None)
    if not msg:
        return {"ignored": "no message in update", "replies": []}
    INBOX.mkdir(parents=True, exist_ok=True)
    chat_id = str(msg["chat"]["id"])
    stem = f"{chat_id}_{msg['message_id']}"
    raw_path = INBOX / f"{stem}.update.json"
    raw_path.write_text(json.dumps(update, indent=2, ensure_ascii=False), encoding="utf-8")
    ts = datetime.fromtimestamp(msg.get("date", time.time())).isoformat()

    # Allowlist: anything not from the client's chat never reaches /reply.
    if chat_id != str(c["client_chat"]):
        who = msg.get("from", {})
        name = " ".join(filter(None, [who.get("first_name"), who.get("last_name")])) or who.get("username") or "unknown"
        text = (msg.get("text") or msg.get("caption") or "<non-text message>")[:300]
        esc = [{"item_id": None, "reason": f"Message from unknown Telegram chat {chat_id} ({name}): {text!r}. No items updated.",
                "source": {"file": rel(raw_path)}}]
        log(TAG, f"UNKNOWN chat {chat_id}: escalated to Fiona, agent not called")
        replies = [{"role": "fiona", "chat_id": c["fiona_chat"], "text": fiona_note(esc, "[Fiona] Message from an unknown chat:")}] if c["fiona_chat"] else []
        return {"unknown_chat": chat_id, "agent_called": False, "replies": replies}

    body = msg.get("text") or msg.get("caption") or ""
    staged = bool(STAGED_TAG.match(body))
    body = STAGED_TAG.sub("", body)
    attachments: list[str] = []
    channel, transcript, tsource, tfile = "whatsapp", None, "none", None

    media = None
    if msg.get("voice") or msg.get("audio"):
        media, channel = (msg.get("voice") or msg.get("audio")), "voice_note"
    elif msg.get("document"):
        media = msg["document"]
    elif msg.get("photo"):
        media = msg["photo"][-1]  # largest size
    if media:
        saved = tg_download(media["file_id"], stem + "_" + Path(media.get("file_name", "media")).stem)
        attachments.append(rel(saved))
        if channel == "voice_note":
            from stt import transcribe
            res = transcribe(saved)
            transcript, tsource = res["text"], res["transcript_source"]
            tfile = res["raw_json"]

    record = {
        "id": f"{c['client'][:3]}-tg-{stem}",
        "client": c["client"],
        "channel": channel,
        "source": {"file": rel(raw_path), "message_id": str(msg["message_id"])},
        "timestamp": ts,
        "sender": c["client_name"],
        "recipients": ["Fiona Keane"],
        "subject": None,
        "body": body,
        "attachments": attachments,
        "transcript_file": tfile,
        "transcript": transcript,
        "transcript_source": tsource,
        "attachment_paths": attachments,
    }
    if staged:
        record["staged"] = True
    log(TAG, f"live {channel} from client chat -> {record['id']}{' STAGED' if staged else ''}")
    out = handle_record(record)
    out["record"] = record
    return out


# --------------------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: N802
        log(TAG, self.address_string(), fmt % args)

    def send_json(self, code, obj):
        body = json.dumps(obj, indent=2, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        if self.path.startswith("/health"):
            c = cfg()
            return self.send_json(200, {"ok": True, "agent_url": c["agent"], "client_chat_set": bool(c["client_chat"]),
                                        "fiona_chat_set": bool(c["fiona_chat"]), "bot_token_set": bool(c["token"])})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        secret = env("GATEWAY_SECRET")
        if secret and self.headers.get("X-KK-Secret") != secret:
            log(TAG, f"REJECTED {self.path}: missing/wrong X-KK-Secret")
            return self.send_json(401, {"error": "bad secret", "replies": []})
        try:
            data = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            if self.path.startswith("/chase"):
                return self.send_json(200, handle_chase(data.get("client", cfg()["client"])))
            if self.path.startswith("/telegram"):
                return self.send_json(200, handle_update(data))
            if self.path.startswith("/record"):
                return self.send_json(200, handle_record(data))
            self.send_json(404, {"error": "not found"})
        except Exception as exc:  # report, don't crash the server
            log(TAG, f"ERROR {self.path}: {exc}")
            self.send_json(500, {"error": str(exc), "replies": []})


def poll() -> None:
    """Fallback without n8n. Telegram refuses getUpdates while a webhook is set, so
    deactivate n8n workflow B first (or this deletes the webhook)."""
    tg("deleteWebhook", {"drop_pending_updates": False})
    offset = None
    log(TAG, "polling Telegram (Ctrl+C to stop)")
    while True:
        try:
            payload = {"timeout": 50, **({"offset": offset} if offset else {})}
            for upd in tg("getUpdates", payload).get("result", []):
                offset = upd["update_id"] + 1
                send_replies(handle_update(upd).get("replies", []))
        except Exception as exc:
            log(TAG, f"poll error: {exc}")
            time.sleep(3)


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description="Telegram <-> agent gateway")
    ap.add_argument("mode", choices=["serve", "poll", "chase"], nargs="?", default="serve")
    ap.add_argument("--port", type=int, default=int(env("GATEWAY_PORT", "8001")))
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    if args.mode == "chase":
        out = handle_chase(cfg()["client"])
        send_replies(out["replies"])
        print(out["replies"][0]["text"] if out["replies"] else "no TELEGRAM_CLIENT_CHAT_ID set; nothing sent")
    elif args.mode == "poll":
        poll()
    else:
        log(TAG, f"listening on http://{args.host}:{args.port}  agent={cfg()['agent']}")
        ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
