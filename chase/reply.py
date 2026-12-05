"""Reply: take what the client sent back, update the open items, and say what is still outstanding.

Two kinds of reply evidence:
  1. New files (e.g. a bank CSV) -> re-run detection; items the data now explains are resolved with
     the new rows as evidence.
  2. Words (voice-note transcript, WhatsApp text, email) -> matched to open items, then checked against
     the records. An explanation the records support is resolved; one they can't support goes to Fiona.
"""
from __future__ import annotations

import re

import detect as det
import llm

NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
                "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "twenty": 20, "thirty": 30, "forty": 40,
                "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}


def spoken_numbers(text: str) -> set[int]:
    """'two hundred and twelve' -> 212 (voice notes say amounts out loud)."""
    found = {int(n) for n in re.findall(r"\b\d+\b", text)}
    words = re.findall(r"[a-z]+", text.lower())
    cur, active = 0, False
    for w in words + ["."]:
        if w in NUMBER_WORDS:
            cur += NUMBER_WORDS[w]
            active = True
        elif w == "hundred" and active:
            cur *= 100
        elif w == "and" and active:
            continue
        else:
            if active:
                found.add(cur)
            cur, active = 0, False
    return found


def split_by_item(text: str, items: list[dict]) -> dict[str, str]:
    """Rule-based fallback: assign each sentence to the item it names; follow-on sentences stick."""
    out = {}
    for para in re.split(r"\n\s*\n", text):  # one paragraph per message: answers don't leak across
        current = None
        for s in [s.strip() for s in re.split(r"(?<=[.!?])\s+", para) if s.strip()]:
            low, nums = s.lower(), spoken_numbers(s)
            hit, best = None, 0
            for it in items:
                terms = [t.lower() for t in it.get("match_terms", [])]
                amt = it.get("amount")
                score = (2 if amt and int(abs(amt)) in nums else 0) + \
                        (1 if any(t and t in low for t in terms if not re.fullmatch(r"[\d.]+", t)) else 0)
                if score > best:
                    hit, best = it["id"], score
            if hit:
                current = hit
            if current and not re.search(r"\b(nearly home|speak tomorrow|cheers|thanks)\b", low):
                out[current] = (out.get(current, "") + " " + s).strip()
    return out


def verify_purpose(item: dict, answer: str, ctx: dict) -> tuple[str, str, list[dict]]:
    """Does the receipt / job list back up the client's explanation of a purchase?"""
    receipt = (item.get("receipt_text") or "").lower()
    ans = answer.lower()
    checks, evidence = [], []
    goods = {"tile": ("tile", "porc", "wall 600"), "adhesive": ("adh",), "timber": ("timber",),
             "cement": ("cement",), "plaster": ("plaster",)}
    for word, hints in goods.items():
        if word in ans:
            ok = any(h in receipt for h in hints)
            checks.append((f"receipt shows {word}" if ok else f"receipt does NOT show {word}", ok))
    places = re.findall(r"\b(?:in|at|for)\s+(?:the\s+\w+\s+in\s+)?([A-Z][a-z]+)", answer)
    for place in places:
        jobs = [i for i in ctx["invoices"] if place.lower() in i["text"].lower()]
        kinds = [k for k in ("bath", "kitchen", "loft", "extension", "patio", "porch", "shelving") if k in ans]
        fitting = [j for j in jobs if any(k in j["text"].lower() for k in kinds)]
        jobs = fitting or jobs
        if jobs:
            names = sorted({j["customer"] for j in jobs})
            checks.append((f"{place} job on file: {', '.join(names)} ({', '.join(j['number'] for j in jobs)})", True))
            evidence += [dict(j["source"], note=f"{place} job that matches the client's explanation") for j in jobs]
            break
    if not checks:
        return "needs_fiona", "Client gave an explanation the records can't check.", evidence
    status = "resolved" if all(ok for _, ok in checks) else "needs_fiona"
    return status, "; ".join(c for c, _ in checks), evidence


def apply_reply(old_items: list[dict], ctx_new: dict, reply_text: str, reply_source: dict | None) -> list[dict]:
    new_items = {it["id"]: it for it in det.detect(ctx_new)}
    result = []

    # 1. Items explained by new data
    for it in old_items:
        it = dict(it)
        if it["status"] in ("resolved",):
            result.append(it)
            continue
        if it["id"] not in new_items and it["kind"] not in ("new_bank_account", "suspicious_email"):
            it["status"] = "resolved"
            ev = []
            if it["kind"] == "unpaid_invoice":
                paid = det.match_invoices(ctx_new["invoices"], ctx_new["bank"])
                for n in it.get("invoices", []):
                    if n in paid:
                        ev.append(dict(paid[n]["source"], note=f"payment for {n}"))
                accts = sorted({paid[n]["account"] for n in it.get("invoices", []) if n in paid})
                it["resolution"] = (f"All {len(ev)} invoices found paid in the new bank file "
                                    f"(account {', '.join(accts)}).")
            else:
                it["resolution"] = "No longer flagged once the new files were added."
            it["evidence"] = it["evidence"] + ev
        result.append(it)

    # 2. Words from the client
    open_ones = [it for it in result if it["status"] == "open"]
    mapping = llm.map_reply(reply_text, open_ones) if reply_text else None
    if mapping is None and reply_text:
        mapping = split_by_item(reply_text, [it for it in result if it["status"] != "needs_fiona"])
    for it in result:
        ans = (mapping or {}).get(it["id"])
        if not ans:
            continue
        it["answer"] = {"text": ans, "source": reply_source}
        if it["status"] == "resolved":
            continue  # already proven by data; keep the client's words as extra context
        if it["kind"] == "unclear_purpose":
            it["status"], it["resolution"], ev = verify_purpose(it, ans, ctx_new)
            it["evidence"] = it["evidence"] + ev + ([dict(reply_source, note="client's answer")] if reply_source else [])
        elif re.search(r"\b(i'?ll|will) send\b", ans.lower()):
            it["status"] = "open"
            it["resolution"] = "Client says they will send it; nothing received yet."
        else:
            it["status"] = "needs_fiona"
            it["resolution"] = "Client answered but the records can't confirm it yet."

    # 3. Anything new the new files raised (e.g. a contractor statement now due)
    old_ids = {it["id"] for it in result}
    for nid, nit in new_items.items():
        if nid not in old_ids:
            nit["new"] = True
            result.append(nit)

    # 4. Money we didn't know about: a bank account not on file -> Fiona
    other_accts = sorted({b["account"] for b in ctx_new["bank"] if b["account"] != "main"})
    for acct in other_accts:
        lines = [b for b in ctx_new["bank"] if b["account"] == acct]
        iid = f"account:{acct}"
        if iid in old_ids:
            continue
        result.append({
            "id": iid, "kind": "new_bank_account", "ask": "fiona", "status": "needs_fiona", "new": True,
            "title": f"Second business bank account found ({acct})",
            "question": f"{ctx_new['cfg']['first_name']}'s contractor income is landing in account {acct}, which isn't in his profile. "
                        f"It has {len(lines)} lines Sep to Nov (incl. "
                        f"£{sum(b['amount'] for b in lines if b['amount'] > 0):,.2f} in). Add it to the books "
                        "and confirm with Sam that nothing else is paid into it.",
            "amount": round(sum(b["amount"] for b in lines if b["amount"] > 0), 2), "date": None,
            "evidence": [lines[0]["source"]], "answer": None, "resolution": None, "match_terms": []})
    return result
