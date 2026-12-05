"""Build the evidence context for one client (Hughes Build & Renovate)."""
from __future__ import annotations

from datetime import date
from pathlib import Path

import ingest

CLIENTS = {
    "hughes": {
        "name": "Sam Hughes (Hughes Build & Renovate)",
        "first_name": "Sam",
        "prefix": "hug",
        "channel": "WhatsApp",
        "as_of": date(2026, 11, 30),
    }
}


def build(pack: Path, client: str = "hughes", extra_bank: list[Path] | None = None,
          extra_docs: list[Path] | None = None, ocr_cache: Path | None = None) -> dict:
    cfg = CLIENTS[client]
    cdir = pack / "clients" / client
    ocr_cache = ocr_cache or Path(__file__).parent / "ocr_cache"

    bank = ingest.load_bank_jsonl(pack, cfg["prefix"])
    for i, p in enumerate(extra_bank or []):
        bank += ingest.load_bank_format_a(pack, p, cfg["prefix"], f"new{i + 1}")

    invoices = ingest.load_sales_invoices(pack, cdir / "sales-invoices")

    doc_folders = [cdir / "cis", cdir / "receipts", cdir / "merchant-statements", cdir / "whatsapp"]
    docs = ingest.load_documents(pack, doc_folders + list(extra_docs or []), ocr_cache)

    import hashlib
    seen, unique = set(), []
    for d in docs:
        h = hashlib.sha1((pack / d["file"]).read_bytes()).hexdigest()
        if h not in seen:
            seen.add(h)
            unique.append(d)
    docs = unique

    chat = cdir / "whatsapp"
    chat_msgs = []
    for p in chat.rglob("_chat.txt"):
        import re
        for m in re.finditer(r"^\[(\d{2}/\d{2}/\d{4}), (\d{2}:\d{2}:\d{2})\] ([^:]+): (.*)$", p.read_text(encoding="utf-8", errors="replace"), re.M):
            chat_msgs.append({"who": m.group(3), "text": m.group(4),
                              "source": {"file": p.relative_to(pack).as_posix(), "locator": f"message {m.group(1)} {m.group(2)}",
                                         "excerpt": m.group(4)[:120]}})

    cis, receipts = [], []
    for d in docs:
        c = ingest.parse_cis(d["text"], d["source"])
        if c:
            cis.append(c)
        else:
            receipts.append(ingest.parse_receipt(d["text"], d["source"]))

    return {"client": client, "cfg": cfg, "as_of": cfg["as_of"], "bank": bank,
            "invoices": invoices, "cis": cis, "receipts": receipts, "chat": chat_msgs}
