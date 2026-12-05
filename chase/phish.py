"""Phish-proof: flag questionable senders and hold their requests until a person verifies them.

Reads every email the firm and its clients have (firm/inbox, clients/*/email, this-week/*/email) and
learns which sender domains are normal. An email is held when it:
  - comes from a look-alike of a known domain (bluebell-coffee.test vs bluebellcoffee.test), or
  - claims to be an official body (HMRC/gov) from a domain that isn't one, and
  - asks for money-related action: change bank details, send card/bank details, click to claim.
For each hold it says exactly what to check, and how: a phone number taken from the
records on file, never from the suspicious email itself.
"""
from __future__ import annotations

import email
import re
from collections import Counter
from email import policy
from pathlib import Path

import ingest

URGENT = re.compile(r"\b(urgent|immediate(ly)?|with immediate effect|within 48 hours|avoid cancellation|no delay)\b", re.I)
MONEY_ASK = re.compile(r"(update (our|your)? ?(payment|bank) details|updated bank details|new (bank|account) details|"
                       r"bank account and card details|card details|sort code|account number|claim your refund)", re.I)
OFFICIAL = re.compile(r"\b(hmrc|hm revenue|gov\.uk|companies house|dvla)\b", re.I)


def _norm(domain: str) -> str:
    d = domain.lower().split(".")[0]
    return re.sub(r"[^a-z]", "", d.replace("0", "o").replace("1", "l"))


def _read(path: Path) -> dict:
    m = email.message_from_file(path.open(encoding="utf-8", errors="replace"), policy=policy.default)
    body = m.get_body(preferencelist=("plain",))
    text = body.get_content() if body else ""
    frm = str(m["From"] or "")
    dom = frm.split("@")[-1].strip("> ").lower() if "@" in frm else ""
    return {"path": path, "from": frm, "domain": dom, "to": str(m["To"] or ""), "date": str(m["Date"] or ""),
            "subject": str(m["Subject"] or ""), "body": text,
            "links": re.findall(r"https?://[^\s>\"]+", text)}


def scan(pack: Path) -> list[dict]:
    files = sorted(list(pack.glob("firm/inbox/*.eml")) + list(pack.glob("clients/*/email/*.eml"))
                   + list(pack.glob("this-week/*/email/*.eml")))
    mails = [_read(p) for p in files]
    counts = Counter(m["domain"] for m in mails)
    known = {d for d, n in counts.items() if n >= 2}

    holds = []
    for m in mails:
        rel = m["path"].relative_to(pack).as_posix()
        reasons, evidence = [], [{"file": rel, "locator": "email headers + body",
                                  "excerpt": f"From: {m['from']} | {m['subject']}"}]
        dom = m["domain"]
        # Forwarded copies: judge the original sender quoted inside
        fwd = re.search(r"From:.*?<([^>]+@([^>]+))>", m["body"]) if m["subject"].lower().startswith("fwd") else None
        if fwd:
            dom = fwd.group(2).lower()

        lookalike = next((k for k in known if k != dom and _norm(k) == _norm(dom)), None)
        if lookalike:
            reasons.append(f"Sender domain {dom} is a look-alike of {lookalike}, the domain used in "
                           f"{counts[lookalike]} earlier emails")
        fake_official = OFFICIAL.search(m["from"] + " " + dom) and not dom.endswith("gov.uk")
        if fake_official:
            reasons.append(f"Claims to be an official body but is sent from {dom}, not a gov.uk address")
        for link in m["links"]:
            ld = link.split("/")[2]
            if fake_official or (lookalike and lookalike not in ld):
                reasons.append(f"Link goes to {ld}")
        money = MONEY_ASK.search(m["body"] + " " + m["subject"])
        if money:
            reasons.append(f"Asks for a money action: \"{money.group(0)}\"")
        if URGENT.search(m["body"] + " " + m["subject"]):
            reasons.append("Uses pressure / urgency wording")

        if not ((lookalike or fake_official) and money):
            continue

        # What's on file for the real organisation, from documents we already trust
        on_file = {}
        if lookalike:
            for pdf in sorted(pack.glob("clients/*/bills/*.pdf")):
                try:  # an unreadable bill must never stop the scan
                    t = ingest.pdf_text(pdf)
                except SystemExit:
                    continue
                if True:
                    if lookalike in t:
                        tel = re.search(r"Tel:?\s*([\d ]{10,14}\d)", t)
                        bank = re.search(r"Sort Code:?\s*([\d-]{8})\s*\|?\s*Account Number:?[\s\S]{0,120}?(\d{8})\b", t)
                        on_file = {"phone": tel.group(1).strip() if tel else None,
                                   "bank": f"{bank.group(1)} / {bank.group(2)}" if bank else None,
                                   "source": {"file": pdf.relative_to(pack).as_posix(), "locator": "page 1",
                                              "excerpt": f"genuine document from {lookalike}"}}
                        evidence.append(dict(on_file["source"], note="contact details on file"))
                        break
        new_bank = re.search(r"Sort Code:?\s*([\d-]{8}).*?Account Number:?\s*(\d{8})", m["body"], re.S)

        if new_bank and on_file.get("bank"):
            reasons.append(f"New account {new_bank.group(1)} / {new_bank.group(2)} doesn't match the one on "
                           f"the genuine invoice ({on_file['bank']})")
        action = ("Do NOT update any bank details or pay to the new account. " if new_bank else
                  "Do NOT click the link or send any details. ")
        if on_file.get("phone"):
            action += (f"Verify by calling {on_file['phone']} (the number on the genuine invoice), "
                       "not any number in this email.")
        elif fake_official:
            action += "HMRC never asks for bank or card details by email. Report it to phishing@hmrc.gov.uk and delete it."
        else:
            action += "Verify with the sender using contact details already on file."

        holds.append({
            "id": f"phish:{m['path'].stem}", "kind": "suspicious_email", "ask": "fiona", "status": "on_hold",
            "title": f"On hold: \"{m['subject'][:70]}\"",
            "question": action, "reasons": reasons,
            "requested_change": {"sort_code": new_bank.group(1), "account_number": new_bank.group(2)} if new_bank else None,
            "forwarded_by": m["from"] if fwd else None,
            "evidence": evidence, "answer": None, "resolution": None,
            "date": m["date"], "amount": None,
        })
    return holds
