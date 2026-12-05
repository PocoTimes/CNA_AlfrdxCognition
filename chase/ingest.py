"""Ingest: turn the raw client files into records that each keep a pointer to their source.

Every record has `source` = {"file": <path relative to pack>, "locator": <row/page/line>, "excerpt": <text>}
so any open item can show exactly where its evidence came from.
"""
from __future__ import annotations

import csv
import json
import re
import shutil
import subprocess
from datetime import date, datetime, timedelta
from pathlib import Path

MONEY = r"£?\s?(-?\d{1,3}(?:[ ,]?\d{3})*\.\d{2})"


def money(s: str) -> float:
    return float(s.replace(",", "").replace(" ", "").replace("£", ""))


def parse_date(s: str) -> date | None:
    s = s.strip()
    for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            pass
    return None


PDF_CACHE = Path(__file__).parent / "pdf_cache"


def pdf_text(path: Path) -> str:
    """PDF -> text. Results ship in pdf_cache/ (keyed by file hash), so no install is needed."""
    import hashlib
    PDF_CACHE.mkdir(exist_ok=True)
    cached = PDF_CACHE / (hashlib.sha1(path.read_bytes()).hexdigest() + ".txt")
    if cached.exists():
        return cached.read_text(encoding="utf-8")
    if not shutil.which("pdftotext"):
        raise SystemExit(f"\nERROR: no cached text for {path.name} and pdftotext is not installed.\n"
                         "Install poppler (Mac: brew install poppler) or make sure chase/pdf_cache/ is present.\n")
    try:
        txt = subprocess.run(["pdftotext", "-layout", str(path), "-"],
                             capture_output=True, text=True, timeout=30).stdout
    except Exception:
        txt = ""
    cached.write_text(txt, encoding="utf-8")
    return txt


def ocr_text(path: Path, cache_dir: Path) -> str:
    """OCR an image (receipt photo). Cached so re-runs are instant."""
    import hashlib
    cache_dir.mkdir(parents=True, exist_ok=True)
    cached = cache_dir / (hashlib.sha1(path.read_bytes()).hexdigest() + ".txt")
    if cached.exists():
        return cached.read_text(encoding="utf-8")
    if not shutil.which("tesseract"):
        raise SystemExit(f"\nERROR: no OCR result cached for {path.name} and tesseract is not installed.\n"
                         "Install it (Mac: brew install tesseract) or make sure chase/ocr_cache/ is present.\n")
    try:
        txt = subprocess.run(["tesseract", str(path), "-", "--psm", "6"],
                             capture_output=True, text=True, timeout=60).stdout
    except Exception:
        txt = ""
    cached.write_text(txt, encoding="utf-8")
    return txt


# ---------------------------------------------------------------- bank lines
def load_bank_jsonl(pack: Path, prefix: str) -> list[dict]:
    """Pre-parsed bank lines from the starter kit (Format B Open Banking for Hughes)."""
    out = []
    for line in (pack / "starter/data/bank_lines.jsonl").open(encoding="utf-8"):
        r = json.loads(line)
        if not r["id"].startswith(prefix + "-"):
            continue
        out.append({
            "id": r["id"],
            "date": parse_date(r["date"]),
            "description": r["description"],
            "amount": float(r["amount_gbp"]),
            "account": "main",
            "source": {"file": r["source"]["file"], "locator": f"row {r['source'].get('row')}",
                       "excerpt": f"{r['date']}  {r['description']}  {r['amount_gbp']:.2f}"},
        })
    return out


def load_bank_format_a(pack: Path, path: Path, prefix: str, tag: str) -> list[dict]:
    """Bank Format A CSV (Thameside/Lloyds layout). Used for files that arrive later, e.g. this-week/."""
    rel = path.relative_to(pack).as_posix()
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    rows = list(csv.DictReader(text.splitlines()))
    out = []
    for i, r in enumerate(rows, start=2):  # row 1 is the header
        debit = (r.get("Debit Amount") or "").strip()
        credit = (r.get("Credit Amount") or "").strip()
        amt = money(credit) if credit else -money(debit) if debit else 0.0
        acct = f"{r.get('Sort Code', '')} {r.get('Account Number', '')}".strip()
        out.append({
            "id": f"{prefix}-{tag}-{i:04d}",
            "date": parse_date(r["Transaction Date"]),
            "description": r["Transaction Description"],
            "amount": amt,
            "account": acct or tag,
            "source": {"file": rel, "locator": f"row {i}",
                       "excerpt": f"{r['Transaction Date']}  {r['Transaction Description']}  {amt:.2f}"},
        })
    return out


# ---------------------------------------------------------------- sales invoices
def load_sales_invoices(pack: Path, folder: Path) -> list[dict]:
    invs = []
    for p in sorted(folder.glob("*.pdf")):
        t = pdf_text(p)
        num = re.search(r"Number\s+([A-Z]{2}-\d{4})", t)
        dt = re.search(r"\bDate\s+(\d{2}/\d{2}/\d{4})", t)
        due = re.search(r"Payment Due\s+(\d{2}/\d{2}/\d{4})", t)
        terms = re.search(r"Payment Terms\s+(\d+)\s+days", t)
        bill = re.search(r"BILL TO.*?\n\s*(\S.*?)\s{3,}", t, re.S)
        total = (re.search(r"Total Due \(before CIS\)\s+" + MONEY, t)
                 or re.search(r"Total Due\s+" + MONEY, t)
                 or re.search(r"Total Payable\s+" + MONEY, t))
        cis = "CIS" in t
        inv_date = parse_date(dt.group(1)) if dt else None
        if due:
            due_date = parse_date(due.group(1))
        elif "23rd of the month" in t and inv_date:
            due_date = inv_date.replace(day=23)
        elif terms and inv_date:
            due_date = inv_date + timedelta(days=int(terms.group(1)))
        else:
            due_date = inv_date + timedelta(days=14) if inv_date else None
        desc = re.search(r"Amount \(£\)\s*\n+\s*(\S.*?)\s{3,}", t)
        invs.append({
            "number": num.group(1) if num else p.stem,
            "date": inv_date, "due": due_date,
            "customer": bill.group(1).strip() if bill else "?",
            "total": money(total.group(1)) if total else None,
            "cis": cis,
            "description": desc.group(1).strip() if desc else "",
            "source": {"file": p.relative_to(pack).as_posix(), "locator": "page 1",
                       "excerpt": f"{num.group(1) if num else p.stem} {dt.group(1) if dt else ''} "
                                  f"{bill.group(1).strip() if bill else ''} total £{money(total.group(1)) if total else '?'}"},
            "text": t,
        })
    return invs


# ---------------------------------------------------------------- CIS statements
def parse_cis(text: str, src: dict) -> dict | None:
    if "CIS" not in text or not re.search(r"deduct", text, re.I):
        return None
    m = re.search(r"Tax Month Ended:?\s*(\d{2}/\d{2}/\d{4})", text) or \
        re.search(r"TAX MONTH ENDED.*?\n\s*(\d{2}/\d{2}/\d{4})", text, re.S)
    first = text.strip().splitlines()[0].strip()
    contractor = re.split(r"\s{3,}", first)[0].strip()
    rates = sorted({int(r) for r in re.findall(r"\b(20|30)\s?%", text)})
    invoices = sorted(set(re.findall(r"HB-\d{4}", text)))
    month_end = parse_date(m.group(1)) if m else None
    tot = re.search(r"(?:Total CIS Tax Deducted|Amount of CIS tax deducted|CIS TAX DEDUCTED)[^\n£]*?" + MONEY, text, re.I)
    src = dict(src, excerpt=" · ".join(x for x in [
        f"{contractor.title()} CIS statement",
        f"month to {month_end:%d/%m/%Y}" if month_end else "",
        ", ".join(invoices),
        f"deducted at {'/'.join(str(r) + '%' for r in rates)}" if rates else "",
        f"CIS £{money(tot.group(1)):,.2f}" if tot else ""] if x))
    return {"contractor": contractor, "month_end": month_end,
            "rates": rates, "invoices": invoices, "source": src, "text": text}


# ---------------------------------------------------------------- receipts / documents
def parse_receipt(text: str, src: dict) -> dict:
    """Pull date, total and any job reference out of a receipt (PDF text or OCR)."""
    t = text.replace("—", "-")
    d = re.search(r"[DPp]ate:?\s*(\d{2}/\d{2}/\d{4})", t) or re.search(r"(\d{2}/\d{2}/\d{4})", t)
    totals = [money(x) for x in re.findall(r"TOTAL[^\n£]*?" + MONEY, t, re.I)]
    if not totals:  # OCR mangled the word TOTAL: use the card-payment line, else the largest amount
        totals = [money(x) for ln in t.splitlines() if "CARD" in ln.upper() for x in re.findall(MONEY, ln)]
        totals = totals or [money(x) for x in re.findall(r"£\s?(\d+\.\d{2})", t)]
    ref = re.search(r"(?:JOB REF|Ref):\s*(.+)", t)
    first = next((ln.strip(" {|") for ln in t.splitlines() if ln.strip()), "")
    fd = re.search(r"(\d{4}-\d{2}-\d{2})", src["file"].split("/")[-1])
    rdate = parse_date(d.group(1)) if d else (parse_date(fd.group(1)) if fd else None)
    issuer = next((ln.strip(" {|") for ln in t.splitlines() if ln.strip()), "")
    lines = [ln.strip() for ln in t.splitlines() if re.search(r"£\s?\d", ln)
             and not re.search(r"TOTAL|NET|VAT @|SUBTOTAL", ln, re.I)][:2]
    totals_ = [money(x) for x in re.findall(r"TOTAL[^\n£]*?" + MONEY, t, re.I)]
    src = dict(src, excerpt=" · ".join(x for x in [
        issuer.title(), f"{rdate:%d/%m/%Y}" if rdate else "", "; ".join(lines)[:90],
        f"total £{max(totals_):,.2f}" if totals_ else ""] if x))
    return {"date": rdate,
            "total": max(totals) if totals else None,
            "job_ref": ref.group(1).strip() if ref else None,
            "issuer": first,
            "refs": set(re.findall(r"\b[A-Z]{2,4}-\d{4}\b", t + " " + src["file"])),
            "on_account": "CHARGED TO ACCOUNT" in t.upper(),
            "source": src, "text": t}


def load_documents(pack: Path, folders: list[Path], ocr_cache: Path) -> list[dict]:
    """Every PDF/image in the given folders, as text."""
    docs = []
    for folder in folders:
        if not folder.exists():
            continue
        for p in sorted(folder.rglob("*")):
            if p.suffix.lower() == ".pdf":
                txt = pdf_text(p)
            elif p.suffix.lower() in (".jpg", ".jpeg", ".png"):
                txt = ocr_text(p, ocr_cache)
            else:
                continue
            rel = p.relative_to(pack).as_posix()
            first = next((ln.strip() for ln in txt.splitlines() if ln.strip()), "")
            docs.append({"file": rel, "text": txt,
                         "source": {"file": rel, "locator": "page 1" if p.suffix == ".pdf" else "image (OCR)",
                                    "excerpt": first[:120]}})
    return docs


def load_text_messages(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""
