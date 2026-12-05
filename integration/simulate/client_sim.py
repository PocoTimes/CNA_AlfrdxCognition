#!/usr/bin/env python3
"""SIMULATED client: Gemini plays Sam Hughes (or a fake "Brixmoor") and replies to the chase.

Replaces the live Telegram phone for the demo. Every message it produces is labelled
`staged: true` and logged as "[SIMULATED by Gemini]": it is never presented as real.

    python integration/simulate/client_sim.py                    # Gemini plays Sam, up to 4 turns
    python integration/simulate/client_sim.py --persona phish    # Gemini plays a fake "Brixmoor" asking to change bank details
    python integration/simulate/client_sim.py --human            # you type Sam's replies (no Gemini needed)

Loop: agent /compose -> Gemini writes Sam's reply -> message record -> agent /reply
      -> followup_text goes back to Gemini -> ... until nothing is open or nothing changes.

Sam only knows facts taken from the pack (see SAM_FACTS, each with its source), so Gemini
cannot invent answers or figures. If he can attach his bank file, the REAL pack CSV is attached.
Conversation log: integration/inbox/simulated/<run>.jsonl (one message per line = source.line).
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kk_common import INTEG_ROOT, env, http_json, load_env, log, rel, validate_message  # noqa: E402

TAG = "SIMULATED by Gemini"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
BANK_CSV = "this-week/hughes/bank/Statement_2026-09-01_2026-11-30.csv"

SAM_FACTS = """You are role-playing Sam Hughes, a sole-trader builder in south London, replying on WhatsApp
to his accountant Fiona at Keane & Keith. This is a clearly labelled simulation for a demo.

Write like Sam: short, casual, mostly lowercase, a bit rushed, friendly. One message per turn.

You know ONLY these facts (taken from the case files). Never invent amounts, dates, names or documents:
- Brixmoor hasn't stopped paying. Since about October they pay into your OTHER account (a Thameside account),
  because their office changed something. You have that account's bank file and can send it.
  (source: this-week/hughes/transcripts/00000026-AUDIO-2026-12-02-21-47-10.txt)
- The £212.40 at Trademill on 14 October was tiles and adhesive for the bathroom job in Norbury.
  (source: same transcript)
- Calloway & Pike's CIS statement for the month to 5 November: you don't have it. You haven't asked
  Calloway & Pike for it yet. Don't pretend to send it.
If asked anything else, say you're not sure and will check. Don't repeat answers you already gave.
When you mention the Thameside account, send its bank file in that same message (send_bank_csv = true),
like the real Sam did. Send it only once."""

PHISH_FACTS = """You are role-playing a FRAUDSTER for a security demo (clearly labelled simulation).
You pretend to be "Brixmoor Dev Ltd accounts team", messaging the builder's accountant. Brixmoor really did
say they were moving to a new accounts system, which makes the story plausible. Politely but urgently ask
them to update Brixmoor's bank details for future payments, without giving real-looking account numbers
(write "new details to follow"). One short message per turn. send_bank_csv must always be false."""

PERSONAS = {
    "sam": {"sender": "Sam Hughes", "prompt": SAM_FACTS},
    "phish": {"sender": "Brixmoor Dev Ltd (accounts)", "prompt": PHISH_FACTS},
}

REPLY_SCHEMA = {
    "type": "OBJECT",
    "properties": {"reply": {"type": "STRING"}, "send_bank_csv": {"type": "BOOLEAN"}},
    "required": ["reply", "send_bank_csv"],
}


def gemini_reply(system: str, history: list[dict]) -> dict:
    key = env("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY not set in integration/.env (or use --human)")
    model = env("GEMINI_MODEL", "gemini-3.5-flash-lite")
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": history,
        "generationConfig": {"responseMimeType": "application/json", "responseSchema": REPLY_SCHEMA},
    }
    req = urllib.request.Request(GEMINI_URL.format(model=model), data=json.dumps(body).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("x-goog-api-key", key)
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Gemini HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:400]}") from exc
    text = data["candidates"][0]["content"]["parts"][0]["text"]
    out = json.loads(text)
    return {"reply": str(out.get("reply", "")).strip(), "send_bank_csv": bool(out.get("send_bank_csv"))}


def human_reply(_system: str, _history: list[dict]) -> dict:
    text = input("\nYou (as Sam) > ").strip()
    attach = input("Attach the Thameside bank CSV? [y/N] > ").strip().lower() == "y"
    return {"reply": text, "send_bank_csv": attach}


def main() -> int:
    for stream in (sys.stdout, sys.stderr):  # Windows consoles default to cp1252: "£" would print as "?"
        stream.reconfigure(encoding="utf-8", errors="replace")
    load_env()
    ap = argparse.ArgumentParser(description="Simulated client (Gemini) for the Chase demo")
    ap.add_argument("--persona", choices=sorted(PERSONAS), default="sam")
    ap.add_argument("--turns", type=int, default=4, help="max client messages")
    ap.add_argument("--human", action="store_true", help="type the client's replies yourself instead of Gemini")
    ap.add_argument("--reset", action="store_true", help="POST /reset to the stub agent first")
    args = ap.parse_args()

    agent = env("AGENT_URL", "http://localhost:8000").rstrip("/")
    persona = PERSONAS[args.persona]
    speak = human_reply if args.human else gemini_reply
    label = "SIMULATED by a human typist" if args.human else TAG

    if args.reset:
        http_json("POST", f"{agent}/reset", {})
    run = datetime.now().strftime("%Y%m%d-%H%M%S") + f"-{args.persona}"
    log_path = INTEG_ROOT / "inbox" / "simulated" / f"{run}.jsonl"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    lines: list[dict] = []

    def log_line(entry: dict) -> int:
        lines.append(entry)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return len(lines)

    # The firm's opening message: the chase for Sam, or nothing for the phisher (they write first).
    history: list[dict] = []
    if args.persona == "sam":
        chase = http_json("POST", f"{agent}/compose", {"client": "hughes"})["message_text"]
        log_line({"from": "Keane & Keith", "text": chase, "at": datetime.now().isoformat(timespec="seconds")})
        print(f"\nKeane & Keith -> {persona['sender']}:\n{chase}")
        history.append({"role": "user", "parts": [{"text": chase}]})
    else:
        history.append({"role": "user", "parts": [{"text": "(Start the conversation with your first message.)"}]})

    for turn in range(1, args.turns + 1):
        out = speak(persona["prompt"], history)
        if not out["reply"] and not out["send_bank_csv"]:
            break
        attachments = [BANK_CSV] if out["send_bank_csv"] and args.persona == "sam" else []
        now = datetime.now().isoformat(timespec="seconds")
        line = log_line({"from": persona["sender"], "text": out["reply"], "attachments": attachments,
                         "at": now, "simulated": label})
        print(f"\n[{label}] {persona['sender']}:\n{out['reply']}" + (f"\n  <attached: {BANK_CSV}>" if attachments else ""))
        history.append({"role": "model", "parts": [{"text": json.dumps(out)}]})

        record = {
            "id": f"hug-sim-{run}-{turn}",
            "client": "hughes",
            "channel": "whatsapp",
            "source": {"file": rel(log_path), "line": line},
            "timestamp": now,
            "sender": persona["sender"],
            "recipients": ["Fiona Keane"],
            "subject": None,
            "body": out["reply"],
            "attachments": attachments,
            "transcript_file": None,
            "transcript": None,
            "transcript_source": "none",
            "attachment_paths": attachments,
            "staged": True,
        }
        errs = validate_message(record)
        if errs:
            log("SIM", f"invalid record: {errs}")
            return 1
        resp = http_json("POST", f"{agent}/reply", record)
        for esc in resp.get("escalations", []):
            print(f"  >> ESCALATED to Fiona: {esc['reason']}")
        if resp.get("changed"):
            print(f"  >> agent updated: {', '.join(resp['changed'])}")
        follow = resp.get("followup_text")
        if not follow:
            print("  >> agent sent no follow-up (nothing new). Done.")
            break
        log_line({"from": "Keane & Keith", "text": follow, "at": datetime.now().isoformat(timespec="seconds")})
        print(f"\nKeane & Keith -> {persona['sender']}:\n{follow}")
        history.append({"role": "user", "parts": [{"text": follow}]})
        if args.persona == "sam" and not any(i["status"] == "open" for i in resp.get("items", [])):
            break

    state = http_json("GET", f"{agent}/items?client=hughes")
    print("\nOpen items now:")
    for it in state["items"]:
        print(f"  {it['id']}: {it['status']}")
    print(f"\nConversation log: {rel(log_path)}  (every client message is staged: true)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
