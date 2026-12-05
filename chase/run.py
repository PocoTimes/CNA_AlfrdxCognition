"""Chase agent CLI.

  python run.py detect --pack <pack>                       # find gaps, draft the message
  python run.py reply  --pack <pack> --inbox <pack>/this-week/hughes   # read the reply, update items

Writes out/open_items.json (for the review queue / n8n) and out/message.txt (to send).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import date, datetime
from pathlib import Path

import context
import detect as det
import llm
import phish
import reply as rep

HERE = Path(__file__).parent


def jsonable(o):
    if isinstance(o, (date, datetime)):
        return o.isoformat()
    if isinstance(o, set):
        return sorted(o)
    raise TypeError(type(o))


def public(items: list[dict]) -> list[dict]:
    hidden = {"receipt_text", "match_terms"}
    return [{k: v for k, v in it.items() if k not in hidden} for it in items]


def draft_message(items: list[dict], cfg: dict, follow_up: bool = False) -> str:
    asks = [it for it in items if it["ask"] == "client" and it["status"] == "open"]
    done = [it for it in items if it["ask"] == "client" and it["status"] == "resolved" and it.get("answer")
            or (it["status"] == "resolved" and it["kind"] == "unpaid_invoice")]
    lines = [f"Hi {cfg['first_name']},"]
    if follow_up:
        lines.append("Thanks for the voice note and the bank file, that's cleared most of it:")
        for it in done:
            if it["kind"] == "unpaid_invoice":
                lines.append(f"✓ {it['title'].replace('No payment seen from ', '')}: found all "
                             f"{len(it.get('invoices', []))} payments in your other account")
            elif it["kind"] == "unclear_purpose":
                lines.append(f"✓ {it['title'].split(':')[0]}: logged against the job you mentioned")
            else:
                lines.append(f"✓ {it['title']}")
        if asks:
            lines.append("")
            lines.append("Just " + ("this one" if len(asks) == 1 else f"these {len(asks)}") + " left:")
    else:
        n = len(asks)
        lines.append(f"{'One quick question' if n == 1 else f'{n} quick questions'} so we can finish your "
                     "September to November quarter:")
    lines += [f"{i}. {it['question']}" for i, it in enumerate(asks, 1)]
    if not asks and follow_up:
        lines.append("Nothing else needed from you for now.")
    lines += ["", "Thanks, Fiona"]
    return llm.polish("\n".join(lines), cfg["first_name"], cfg["channel"])


def save(out: Path, ctx: dict, items: list[dict], message: str, stage: str, inputs: list[str]):
    out.mkdir(parents=True, exist_ok=True)
    summary = {s: sum(1 for it in items if it["status"] == s) for s in ("open", "needs_fiona", "resolved")}
    state = {"client": ctx["client"], "client_name": ctx["cfg"]["name"], "as_of": ctx["as_of"],
             "stage": stage, "generated_at": datetime.now().isoformat(timespec="seconds"),
             "inputs": inputs, "summary": summary,
             "message": {"channel": ctx["cfg"]["channel"], "to": ctx["cfg"]["name"], "text": message},
             "items": public(items),
             "holds": json.loads((out / "holds.json").read_text(encoding="utf-8")) if (out / "holds.json").exists() else []}
    (out / "open_items.json").write_text(json.dumps(state, indent=2, default=jsonable, ensure_ascii=False), encoding="utf-8")
    (out / f"open_items_{stage}.json").write_text(json.dumps(state, indent=2, default=jsonable, ensure_ascii=False), encoding="utf-8")
    (out / "message.txt").write_text(message, encoding="utf-8")
    # private copy with internals so the reply step can re-check receipts
    (out / ".state_internal.json").write_text(json.dumps(items, default=jsonable, ensure_ascii=False), encoding="utf-8")
    if stage == "chase":  # the reply step always restarts from this snapshot, so re-running it is safe
        (out / ".state_chase_internal.json").write_text(json.dumps(items, default=jsonable, ensure_ascii=False), encoding="utf-8")
    return state


def print_report(state: dict):
    print(f"\n{state['client_name']}  as of {state['as_of']}  [{state['stage']}]")
    print(f"open {state['summary']['open']} | for Fiona {state['summary']['needs_fiona']} | "
          f"resolved {state['summary']['resolved']}\n")
    for it in state["items"]:
        tag = {"open": "OPEN ", "needs_fiona": "FIONA", "resolved": "DONE "}[it["status"]]
        print(f"[{tag}] {it['title']}" + ("  (new)" if it.get("new") else ""))
        if it.get("answer"):
            print(f"        client: \"{it['answer']['text']}\"")
        if it.get("resolution"):
            print(f"        -> {it['resolution']}")
        for e in it["evidence"][:3]:
            print(f"        · {e['file']} ({e['locator']}){' - ' + e['note'] if e.get('note') else ''}")
        if len(it["evidence"]) > 3:
            print(f"        · ...and {len(it['evidence']) - 3} more")
    print("\n--- message to send ---\n" + state["message"]["text"] + "\n")


def discover_inbox(pack: Path, inbox: Path, since: datetime | None):
    """Pick up whatever arrived, without code changes: bank CSVs, transcripts, chat messages, photos."""
    bank, seen = [], set()
    for p in sorted(inbox.rglob("*.csv")):
        h = hashlib.sha1(p.read_bytes()).hexdigest()
        if h not in seen:  # same statement attached on WhatsApp and saved to bank/ -> read once
            seen.add(h)
            bank.append(p)
    texts, sources = [], []
    for p in sorted(inbox.rglob("transcripts/*.txt")):
        texts.append(p.read_text(encoding="utf-8").strip())
        sources.append({"file": p.relative_to(pack).as_posix(), "locator": "voice note transcript",
                        "excerpt": texts[-1][:120]})
    for chat in inbox.rglob("_chat.txt"):
        for m in re.finditer(r"^\[(\d{2}/\d{2}/\d{4}), (\d{2}:\d{2}:\d{2})\] ([^:]+): (.*)$",
                             chat.read_text(encoding="utf-8", errors="replace"), re.M):
            when = datetime.strptime(m.group(1) + " " + m.group(2), "%d/%m/%Y %H:%M:%S")
            who, msg = m.group(3), m.group(4)
            if (since is None or when > since) and "Fiona" not in who and "<attached" not in msg:
                texts.append(msg.strip())
                sources.append({"file": chat.relative_to(pack).as_posix(), "locator": f"message {m.group(1)} {m.group(2)}",
                                "excerpt": msg[:120]})
    photo_dirs = [d for d in inbox.rglob("*") if d.is_dir() and any(d.glob("*.jpg"))]
    return bank, "\n\n".join(texts), (sources[0] if sources else None), photo_dirs, sources


def main():
    for stream in (sys.stdout, sys.stderr):  # Windows consoles/pipes default to cp1252: "✓" and "£" would crash print()
        stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["detect", "reply", "phish", "verify"])
    ap.add_argument("--id", help="hold to release (verify)")
    ap.add_argument("--by", default="Fiona")
    ap.add_argument("--note", default="", help="how it was verified, e.g. 'called 020 7946 0320'")
    ap.add_argument("--pack", required=True, type=Path)
    ap.add_argument("--client", default="hughes")
    ap.add_argument("--out", type=Path, default=HERE / "out")
    ap.add_argument("--inbox", type=Path, help="folder of new arrivals, e.g. this-week/hughes")
    ap.add_argument("--since", default="2026-11-28 10:15:00", help="only read client messages after this time")
    args = ap.parse_args()
    pack = args.pack.resolve()

    if args.cmd in ("phish", "verify"):
        args.out.mkdir(parents=True, exist_ok=True)
        hp = args.out / "holds.json"
        if args.cmd == "phish":
            holds = phish.scan(pack)
            if hp.exists():  # a rescan keeps what a person already verified
                prev = {h["id"]: h for h in json.loads(hp.read_text(encoding="utf-8"))}
                for h in holds:
                    if prev.get(h["id"], {}).get("status") == "verified":
                        h["status"], h["resolution"] = "verified", prev[h["id"]]["resolution"]
        else:
            holds = json.loads(hp.read_text(encoding="utf-8"))
            for h in holds:
                if h["id"] == args.id:
                    h["status"] = "verified"
                    h["resolution"] = f"Verified by {args.by} at {datetime.now():%H:%M}: {args.note}".strip(": ")
        hp.write_text(json.dumps(holds, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
        for f in ("open_items.json", "open_items_chase.json", "open_items_after_reply.json"):
            if (args.out / f).exists():  # keep the UI files in step
                s = json.loads((args.out / f).read_text(encoding="utf-8"))
                s["holds"] = holds
                (args.out / f).write_text(json.dumps(s, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
        print(f"\n{sum(h['status'] == 'on_hold' for h in holds)} email(s) ON HOLD, "
              f"{sum(h['status'] == 'verified' for h in holds)} verified\n")
        for h in holds:
            print(f"[{'HOLD ' if h['status'] == 'on_hold' else 'OK   '}] {h['title']}")
            if h.get("forwarded_by"):
                print(f"        forwarded by {h['forwarded_by']}")
            for why in h["reasons"]:
                print(f"        ! {why}")
            print(f"        -> {h['resolution'] or h['question']}")
            print(f"        · {h['evidence'][0]['file']}\n")
        return

    if args.cmd == "detect":
        ctx = context.build(pack, args.client)
        items = det.detect(ctx)
        msg = draft_message(items, ctx["cfg"])
        state = save(args.out, ctx, items, msg, "chase", [f"clients/{args.client}/"])
    else:
        snap = args.out / ".state_chase_internal.json"
        if not snap.exists():
            raise SystemExit("Run `python run.py detect` first: reply starts from the detect output.")
        old = json.loads(snap.read_text(encoding="utf-8"))
        since = datetime.strptime(args.since, "%Y-%m-%d %H:%M:%S") if args.since else None
        bank, text, src, photo_dirs, all_src = discover_inbox(pack, args.inbox.resolve(), since)
        ctx = context.build(pack, args.client, extra_bank=bank, extra_docs=photo_dirs)
        items = rep.apply_reply(old, ctx, text, src)
        msg = draft_message(items, ctx["cfg"], follow_up=True)
        state = save(args.out, ctx, items, msg, "after_reply",
                     [p.relative_to(pack).as_posix() for p in bank] + [s["file"] for s in all_src])
    print_report(state)


if __name__ == "__main__":
    main()
