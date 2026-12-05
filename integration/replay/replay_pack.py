#!/usr/bin/env python3
"""Replay the pack's real Hughes replies (this-week/hughes/*) through the pipeline.

    python integration/replay/replay_pack.py --dry-run
    python integration/replay/replay_pack.py --target agent [--reset] [--no-stt]
    python integration/replay/replay_pack.py --target n8n

Reads (never modifies) the iPhone WhatsApp export, the voice note, its organiser
transcript and the bank CSV. Builds one message record per chat message sent after
Fiona's question of 28/11/2026 10:15:00, each with source.file + source.line, and
sends it to the agent's /reply (or to n8n workflow B's webhook, which forwards it
to the same /reply step as live Telegram messages).
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "transcribe"))
from kk_common import PACK_ROOT, env, http_json, load_env, log, rel, validate_message  # noqa: E402

TAG = "REPLAY"
CHAT = PACK_ROOT / "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/_chat.txt"
FIRM_SENDERS = {"Fiona Keane", "Tom Keith", "Keane & Keith"}
LINE_RE = re.compile(r"^\[(\d{2})/(\d{2})/(\d{4}), (\d{2}):(\d{2}):(\d{2})\] ([^:]+): ?(.*)$")
ATTACH_RE = re.compile(r"<attached: ([^>]+)>")
EDITED = "<This message was edited>"
CHAR_MARKS = "‎‏﻿"


def parse_chat(path: Path) -> list[dict]:
    """Parse an iPhone WhatsApp export. Each message keeps its 1-based start line."""
    msgs: list[dict] = []
    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        for lineno, raw in enumerate(fh, start=1):
            line = raw.rstrip("\r\n")
            clean = line.lstrip(CHAR_MARKS)
            m = LINE_RE.match(clean)
            if m:
                d, mo, y, hh, mi, ss, sender, text = m.groups()
                msgs.append({"line": lineno, "ts": datetime(int(y), int(mo), int(d), int(hh), int(mi), int(ss)),
                             "sender": sender.strip(), "lines": [text]})
            elif msgs:  # continuation of a multi-line message
                msgs[-1]["lines"].append(line)
    for m in msgs:
        text = "\n".join(m.pop("lines"))
        text = "".join(ch for ch in text if ch not in CHAR_MARKS)
        m["edited"] = EDITED in text
        m["attachments"] = ATTACH_RE.findall(text)
        m["body"] = ATTACH_RE.sub("", text.replace(EDITED, "")).strip()
    return msgs


def build_records(after: datetime, client: str, use_stt: bool) -> list[dict]:
    chat_dir = CHAT.parent
    records = []
    for m in parse_chat(CHAT):
        if m["ts"] <= after or m["sender"] in FIRM_SENDERS:
            continue
        att_paths = [rel(chat_dir / a) for a in m["attachments"]]
        missing = [a for a in att_paths if not (PACK_ROOT / a).exists()]
        if missing:
            log(TAG, f"WARNING line {m['line']}: attachment not found in pack: {missing}")
        is_voice = any(a.lower().endswith((".opus", ".ogg")) for a in att_paths)
        rec = {
            "id": f"hug-wa-L{m['line']}",
            "client": client,
            "channel": "voice_note" if is_voice else "whatsapp",
            "source": {"file": rel(CHAT), "line": m["line"]},
            "timestamp": m["ts"].isoformat(),
            "sender": m["sender"],
            "recipients": ["Fiona Keane"],
            "subject": None,
            "body": m["body"],
            "attachments": att_paths,
            "transcript_file": None,
            "transcript": None,
            "transcript_source": "none",
            "attachment_paths": att_paths,
        }
        if is_voice:
            from stt import transcribe  # local import: only needed for voice notes
            audio = next(a for a in att_paths if a.lower().endswith((".opus", ".ogg")))
            res = transcribe(PACK_ROOT / audio, use_api=use_stt)
            rec.update(transcript=res["text"], transcript_source=res["transcript_source"],
                       transcript_file=res["transcript_file"])
        records.append(rec)
    return records


def main() -> int:
    load_env()
    ap = argparse.ArgumentParser(description="Replay this-week/hughes through the Chase pipeline")
    ap.add_argument("--target", choices=["agent", "n8n"], help="where to send records")
    ap.add_argument("--dry-run", action="store_true", help="print + validate records, send nothing")
    ap.add_argument("--after", default="2026-11-28T10:15:00", help="replay messages strictly after this time")
    ap.add_argument("--no-stt", action="store_true", help="don't call ElevenLabs; use the organiser transcript (labelled)")
    ap.add_argument("--reset", action="store_true", help="POST /reset to the stub agent first (stub only)")
    args = ap.parse_args()
    if not args.dry_run and not args.target:
        ap.error("give --dry-run or --target agent|n8n")

    records = build_records(datetime.fromisoformat(args.after), "hughes", use_stt=not args.no_stt)
    bad = 0
    for rec in records:
        errs = validate_message(rec)
        if errs:
            bad += 1
            log(TAG, f"INVALID {rec['id']}: {errs}")
    log(TAG, f"{len(records)} records after {args.after}, {bad} invalid")
    if args.dry_run:
        for rec in records:
            print(json.dumps(rec, ensure_ascii=False))
        return 1 if bad else 0
    if bad:
        return 1

    agent = env("AGENT_URL", "http://localhost:8000").rstrip("/")
    if args.reset:
        http_json("POST", f"{agent}/reset", {})
        log(TAG, "agent store reset")
    for rec in records:
        if args.target == "agent":
            resp = http_json("POST", f"{agent}/reply", rec)
        else:
            url = env("N8N_REPLAY_WEBHOOK_URL")
            if not url:
                log(TAG, "N8N_REPLAY_WEBHOOK_URL is not set")
                return 2
            resp = http_json("POST", url, rec)
        log(TAG, f"sent {rec['id']} ({rec['channel']}, line {rec['source']['line']})")
        print(json.dumps({"record": rec["id"], "response": resp}, ensure_ascii=False, indent=2))

    if args.target == "agent":
        state = http_json("GET", f"{agent}/items?client=hughes")
        print("\nFinal open items:")
        for it in state["items"]:
            rows = [e["row"] for e in it["evidence"] if e.get("row")]
            print(f"  {it['id']}: {it['status']:<9} {('CSV rows ' + str(rows)) if rows else ''}")
        for esc in state["escalations"]:
            print(f"  escalation -> {esc['to']}: {esc['reason']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
