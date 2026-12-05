#!/usr/bin/env python3
"""STUB AGENT for the Chase route. NOT the real agent.

Implements the contract in integration/contract.md with keyword rules, so the
integration (Telegram, n8n, STT, replay, store) can be tested end to end before
the real agent exists. The real agent replaces this by changing AGENT_URL.

    python integration/stub_agent/server.py [--port 8000] [--reset]

Endpoints: POST /compose, POST /reply, GET /items?client=hughes, GET /health, POST /reset
State: integration/store/open_items.json (created from open_items.seed.json).
Standard library only. Never writes outside integration/.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kk_common import INTEG_ROOT, PACK_ROOT, load_env, log, validate_message  # noqa: E402

TAG = "STUB AGENT"
STORE = INTEG_ROOT / "store" / "open_items.json"
SEED = INTEG_ROOT / "store" / "open_items.seed.json"
LOCK = threading.Lock()

# Per-client facts the stub needs. The real agent derives these from the pack.
CLIENTS = {
    "hughes": {
        "first_name": "Sam",
        "known_senders": ["Sam Hughes"],
        "accounts_file": "clients/hughes/bank/accounts.json",
    }
}

STATUS_RANK = {"open": 0, "answered": 1, "verified": 2, "escalated": 3}
SUSPICIOUS = re.compile(
    r"bank details|account details|new (bank )?account|changed (our|my|their) (bank|account)|"
    r"sort code.*(changed|new)|update (our|the) (bank|payment) details",
    re.I,
)


# --------------------------------------------------------------------------- store


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def load_store() -> dict:
    if not STORE.exists():
        return reset_store()
    return json.loads(STORE.read_text(encoding="utf-8"))


def save_store(store: dict) -> None:
    store["updated_at"] = now()
    tmp = STORE.with_suffix(".tmp")
    tmp.write_text(json.dumps(store, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, STORE)


def reset_store() -> dict:
    store = json.loads(SEED.read_text(encoding="utf-8"))
    store["_note"] = "Written by the STUB agent. Reset from open_items.seed.json."
    save_store(store)
    return store


def client_state(store: dict, client: str) -> dict:
    if client not in store["clients"]:
        raise KeyError(f"unknown client: {client}")
    return store["clients"][client]


# --------------------------------------------------------------------------- rules


def sentences_with(text: str, words: list[str]) -> str | None:
    """Verbatim sentences from the client's message that mention any of the words."""
    parts = re.split(r"(?<=[.!?])\s+", text.strip())
    hits = [p for p in parts if any(w in p.lower() for w in words)]
    return " ".join(hits) if hits else None


def csv_brixmoor_rows(rel_path: str) -> tuple[list[dict], str | None]:
    """Find BRIXMOOR credits in a bank CSV. Returns (evidence rows, account id 'sortcode+acct')."""
    path = PACK_ROOT / rel_path
    rows: list[dict] = []
    account = None
    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        for row_no, row in enumerate(reader, start=2):  # header is row 1 of the file
            if account is None and row.get("Sort Code") and row.get("Account Number"):
                account = row["Sort Code"].replace("-", "") + row["Account Number"].strip()
            desc = (row.get("Transaction Description") or "").upper()
            credit = (row.get("Credit Amount") or "").strip()
            if "BRIXMOOR" in desc and credit:
                rows.append({
                    "file": rel_path,
                    "row": row_no,
                    "note": f"{row['Transaction Date']} {row['Transaction Description']} credit {credit}",
                })
    return rows, account


def known_accounts(client: str) -> set[str]:
    data = json.loads((PACK_ROOT / CLIENTS[client]["accounts_file"]).read_text(encoding="utf-8"))
    ids = set()
    for acc in data.get("Data", {}).get("Account", []):
        for sub in acc.get("Account", []):
            ids.add(sub.get("Identification", ""))
    return ids


def raise_status(item: dict, status: str) -> bool:
    if STATUS_RANK[status] > STATUS_RANK[item["status"]]:
        item["status"] = status
        return True
    return False


def answered_by(rec: dict, attachment: str | None = None) -> dict:
    src = rec.get("source", {})
    out = {
        "message_id": rec["id"],
        "channel": rec["channel"],
        "file": src.get("file"),
        "line": src.get("line"),
        "timestamp": rec.get("timestamp"),
    }
    if attachment:
        out["attachment"] = attachment
    if rec.get("channel") == "voice_note":
        out["transcript_source"] = rec.get("transcript_source")
    return out


def apply_reply(state: dict, client: str, rec: dict) -> tuple[list[str], list[dict], bool]:
    """Apply keyword rules. Returns (changed item ids, new escalations, suspicious)."""
    items = {it["id"]: it for it in state["items"]}
    changed: list[str] = []
    escalations: list[dict] = []
    text = " ".join(filter(None, [rec.get("body"), rec.get("transcript")]))
    low = text.lower()
    cfg = CLIENTS[client]
    src_ref = {"file": rec["source"]["file"], "line": rec["source"].get("line"), "message_id": rec["id"]}

    # Safety first: unknown sender or bank-detail change -> escalate, touch nothing.
    if rec.get("sender") not in cfg["known_senders"]:
        escalations.append({"item_id": None, "to": "fiona", "source": src_ref,
                            "reason": f"Message from unknown sender {rec.get('sender')!r}; no items updated."})
        return changed, escalations, True
    if SUSPICIOUS.search(text):
        escalations.append({"item_id": None, "to": "fiona", "source": src_ref,
                            "reason": "Message asks to change bank/payment details. Never actioned from chat: "
                                      "confirm by phone on a known number. No items updated."})
        return changed, escalations, True

    # hug-q1: Brixmoor paid into another account
    q1 = items.get("hug-q1")
    if q1 and "brixmoor" in low and re.search(r"\b(other|another|different|second|new)\b[\w\s]{0,25}\baccount", low):
        q1["answer"] = sentences_with(text, ["brixmoor", "account"])
        q1["answered_by"] = answered_by(rec)
        raise_status(q1, "answered")
        changed.append("hug-q1")

    # hug-q2: Trademill £212.40
    q2 = items.get("hug-q2")
    if q2 and re.search(r"\btiles?\b|adhesive", low):
        q2["answer"] = sentences_with(text, ["tile", "adhesive", "trademill"])
        q2["answered_by"] = answered_by(rec)
        raise_status(q2, "answered")
        changed.append("hug-q2")

    # hug-q3: Calloway & Pike CIS statement arrives as a file
    q3 = items.get("hug-q3")
    for att in rec.get("attachment_paths") or []:
        name = att.lower()
        if q3 and ("calloway" in name or "calloway" in low) and name.endswith((".pdf", ".jpg", ".jpeg", ".png")):
            q3["answer"] = f"Client sent {Path(att).name}"
            q3["answered_by"] = answered_by(rec, att)
            q3["evidence"].append({"file": att, "line": None, "note": "file sent by client; Fiona to check it is the month to 5 Nov"})
            raise_status(q3, "answered")
            changed.append("hug-q3")

    # Bank CSV with BRIXMOOR credits -> hug-q1 verified, with row numbers
    for att in rec.get("attachment_paths") or []:
        if not att.lower().endswith(".csv") or not (PACK_ROOT / att).exists():
            continue
        rows, account = csv_brixmoor_rows(att)
        if q1 and rows:
            q1["evidence"].extend(rows)
            total = sum(float(r["note"].rsplit(" ", 1)[1]) for r in rows)
            q1["verification"] = (f"{len(rows)} BRIXMOOR DEV LTD credits found in {Path(att).name} "
                                  f"(rows {', '.join(str(r['row']) for r in rows)}), total {total:.2f}")
            if not q1.get("answered_by"):
                q1["answered_by"] = answered_by(rec, att)
            raise_status(q1, "verified")
            changed.append("hug-q1")
        if account and account not in known_accounts(client):
            escalations.append({
                "item_id": "hug-q1", "to": "fiona", "source": {**src_ref, "attachment": att},
                "reason": f"Bank file is for account {account[0:2]}-{account[2:4]}-{account[4:6]} {account[6:]}, which is not in "
                          f"{CLIENTS[client]['accounts_file']}. Confirm it is a business account before booking.",
            })

    for it in items.values():
        if it["id"] in changed:
            it["updated_at"] = now()
    return sorted(set(changed)), escalations, False


SHORT = {"hug-q1": "the Brixmoor one", "hug-q2": "the Trademill one", "hug-q3": "the Calloway & Pike CIS statement"}


def followup_text(state: dict, client: str, changed: list[str], suspicious: bool, attachment: bool = False) -> str | None:
    name = CLIENTS[client]["first_name"]
    if suspicious:
        return ("Thanks, we've received your message. We never change bank or payment details over chat, "
                "so Fiona will call you on the number we already hold to confirm.")
    if not changed:
        return None  # nothing new: don't message the client again
    still_open = [it for it in state["items"] if it["status"] == "open"]
    status = {it["id"]: it["status"] for it in state["items"]}
    verified = [i for i in changed if status.get(i) == "verified"]
    answered = [i for i in changed if i not in verified]
    said = []
    if answered or (verified and not attachment):
        said.append("that clears " + " and ".join(SHORT.get(i, i) for i in answered + (verified if not attachment else [])))
    if verified and attachment:
        said.append("the file you sent confirms " + " and ".join(SHORT.get(i, i) for i in verified))
    opener = f"Thanks {name}, " + "; ".join(said) + "."
    if not still_open:
        return f"{opener} That's everything we needed for the quarter."
    asks = "\n".join(f"- {it['question']}" for it in still_open)
    return f"{opener} Just this to go:\n{asks}"


def compose_text(state: dict, client: str) -> str:
    name = CLIENTS[client]["first_name"]
    open_items = [it for it in state["items"] if it["status"] == "open"]
    if not open_items:
        return f"Hi {name}, it's Keane & Keith. Nothing outstanding from you this quarter, thanks!"
    lines = "\n".join(f"{n}. {it['question']}" for n, it in enumerate(open_items, 1))
    return (f"Hi {name}, it's Keane & Keith. {len(open_items)} quick thing{'s' if len(open_items) > 1 else ''} "
            f"and your September to November quarter is done:\n{lines}\n"
            "A text, a voice note or a photo/file is fine.")


# --------------------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    server_version = "KKStubAgent/0.1"

    def log_message(self, fmt, *args):  # noqa: N802
        log(TAG, self.address_string(), fmt % args)

    def send_json(self, code: int, obj) -> None:
        body = json.dumps(obj, indent=2, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_OPTIONS(self):  # noqa: N802  (CORS preflight for the front-end)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):  # noqa: N802
        url = urlparse(self.path)
        if url.path == "/health":
            return self.send_json(200, {"ok": True, "agent": "stub"})
        if url.path == "/items":
            client = parse_qs(url.query).get("client", ["hughes"])[0]
            with LOCK:
                store = load_store()
                try:
                    st = client_state(store, client)
                except KeyError as exc:
                    return self.send_json(404, {"error": str(exc)})
            return self.send_json(200, {"agent": "stub", "client": client, "items": st["items"],
                                        "escalations": st["escalations"], "updated_at": store.get("updated_at")})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        url = urlparse(self.path)
        try:
            body = self.read_json()
        except json.JSONDecodeError as exc:
            return self.send_json(400, {"error": f"bad JSON: {exc}"})
        try:
            if url.path == "/compose":
                return self.compose(body)
            if url.path == "/reply":
                return self.reply(body)
            if url.path == "/reset":
                with LOCK:
                    reset_store()
                log(TAG, "store reset from seed")
                return self.send_json(200, {"ok": True})
        except KeyError as exc:
            return self.send_json(404, {"error": str(exc)})
        self.send_json(404, {"error": "not found"})

    def compose(self, body: dict):
        client = body.get("client", "hughes")
        with LOCK:
            store = load_store()
            st = client_state(store, client)
            text = compose_text(st, client)
            st.setdefault("chases", []).append({"sent_at": now(), "items": [i["id"] for i in st["items"] if i["status"] == "open"]})
            save_store(store)
        log(TAG, f"compose for {client}")
        return self.send_json(200, {"agent": "stub", "message_text": text,
                                    "items": [i for i in st["items"] if i["status"] == "open"]})

    def reply(self, rec: dict):
        errors = validate_message(rec)
        if errors:
            return self.send_json(400, {"error": "invalid message record", "details": errors})
        client = rec["client"]
        with LOCK:
            store = load_store()
            st = client_state(store, client)
            if rec["id"] in st["processed_message_ids"]:
                log(TAG, f"{rec['id']} already processed; returning current state unchanged")
                return self.send_json(200, {"agent": "stub", "duplicate": True, "items": st["items"],
                                            "escalations": [], "followup_text": None})
            changed, escalations, suspicious = apply_reply(st, client, rec)
            for esc in escalations:
                esc["created_at"] = now()
                esc["staged"] = bool(rec.get("staged"))
            st["escalations"].extend(escalations)
            st["processed_message_ids"].append(rec["id"])
            text = followup_text(st, client, changed, suspicious,
                                 attachment=any(not a.lower().endswith((".opus", ".ogg")) for a in rec.get("attachment_paths") or []))
            save_store(store)
        log(TAG, f"reply {rec['id']} ({rec['channel']}): changed={changed} escalations={len(escalations)}"
                 f"{' STAGED' if rec.get('staged') else ''}")
        return self.send_json(200, {"agent": "stub", "items": st["items"], "changed": changed,
                                    "escalations": escalations, "followup_text": text})


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser(description="STUB agent for the Chase route (keyword rules).")
    ap.add_argument("--port", type=int, default=int(os.environ.get("STUB_AGENT_PORT", "8000")))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--reset", action="store_true", help="restore store/open_items.json from the seed first")
    args = ap.parse_args()
    if args.reset or not STORE.exists():
        reset_store()
    log(TAG, f"THIS IS A STUB, not the real agent. Listening on http://{args.host}:{args.port}  store={STORE}")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
