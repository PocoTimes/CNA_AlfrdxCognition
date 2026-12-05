# Chase agent – Hughes Build & Renovate

Finds what's missing in a client's records, asks for it in one short message, then reads the reply and
updates every item, with evidence pointing back to the exact row, page or image.

Python 3.10+, standard library only. No installs needed for the pack: PDF text and receipt OCR ship in `pdf_cache/` and `ocr_cache/`. `pdftotext` (poppler) and `tesseract` are only needed for brand-new files.
- Mac: `brew install poppler tesseract`
- Windows: install poppler + Tesseract and add both to PATH

## Run

```bash
PACK=path/to/CNA_AlfrdxCognition-abdullah

# 1. Find the gaps and draft the WhatsApp message
python run.py detect --pack $PACK

# 2. Sam replies (voice note + bank file in this-week/) -> update items, draft follow-up
python run.py reply --pack $PACK --inbox $PACK/this-week/hughes
```

OCR results ship in `ocr_cache/` (keyed by file hash), so it runs even without tesseract. If a receipt is new and tesseract is missing, it stops with an error instead of silently flagging every receipt as missing.

Optional: `export GEMINI_API_KEY=...` (free from aistudio.google.com) lets an LLM map free-text replies to
items and polish the message. Without the key, rules do everything, so the demo can't break on a bad API call.

## What it finds (Hughes, Sep–Nov 2026)

| Item | How it's detected | Ask |
|---|---|---|
| Brixmoor payments stop after 18 Sep (5 invoices, £7,360) | Sales invoices with no bank credit; Brixmoor's own CIS statements say they *did* pay | Sam |
| Calloway & Pike CIS statement, month to 5 Nov, missing | Payment on 23 Oct falls in that CIS month, statement due by 19 Nov, none on file | Sam |
| £212.40 at Trademill on 14 Oct: which job? | 3.2× usual spend there, receipt (OCR) has no job ref | Sam |
| Brixmoor deducting CIS at **30%**, Sam is registered at 20% | Rate read off the statement photo; also explains Sam's 3 Nov "why did one contractor pay me less?" | **Fiona** |

These match the firm's own query list (`firm/query-lists/Query lists Nov 2026.xlsx`), and the agent also
finds the 30% issue, which isn't on that list.

After the reply:
- **Brixmoor → resolved.** All 5 invoices are matched in the new Thameside CSV. That evidence is new, not just Sam's word.
- **£212.40 → resolved.** Sam says "tiles and adhesive for the bathroom in Norbury". The receipt shows porcelain wall tiles and flex adhesive, and the Bennett Norbury bathroom job (HB-0423/0428) is on file.
- **Calloway CIS → still open.** Sam didn't mention it, so the follow-up message asks again.
- **New for Fiona:** a second business bank account that isn't in Sam's profile.

## Output contract: `out/open_items.json`  (for the review queue + n8n)

```jsonc
{
  "client": "hughes", "client_name": "...", "as_of": "2026-11-30",
  "stage": "chase" | "after_reply",
  "summary": {"open": 1, "needs_fiona": 2, "resolved": 2},
  "message": {"channel": "WhatsApp", "to": "...", "text": "Hi Sam, ..."},
  "items": [{
    "id": "purpose:hug-bank-202610-0034",          // stable across runs
    "kind": "unpaid_invoice | missing_cis_statement | unclear_purpose | missing_receipt | cis_rate | new_bank_account",
    "ask": "client | fiona",
    "status": "open | needs_fiona | resolved",
    "title": "...", "question": "...", "amount": 212.4, "date": "2026-10-14",
    "evidence": [{"file": "clients/hughes/...", "locator": "row 34", "excerpt": "...", "note": "why this matters"}],
    "answer": {"text": "client's words", "source": {...}} | null,
    "resolution": "what the agent checked" | null,
    "new": true                                     // only on items raised by the reply
  }]
}
```

`out/open_items_chase.json` and `out/open_items_after_reply.json` keep both stages, so the UI can show the before and after.
`out/message.txt` holds the message to send (n8n can post it to WhatsApp or email).

## Files
- `ingest.py`: readers (bank JSONL, Format A CSV, invoice PDFs, CIS statements, receipt OCR)
- `detect.py`: the rules that raise open items
- `reply.py`: reads replies (spoken amounts like "two hundred and twelve" included) and checks them against the records
- `llm.py`: optional Gemini layer
- `run.py`: CLI and JSON output

## Side quest: Phish-proof

```bash
python run.py phish  --pack ..        # scan every email, hold suspicious ones
python run.py verify --pack .. --id phish:20261124-1342-183-hmrc-tax-refund --note "confirmed fake, reported"
```

It learns which sender domains are normal from all the emails in the pack. Then it holds any email that comes from a
**look-alike domain** or **pretends to be HMRC/gov**, *and* asks for a money action (change bank details,
send card details, click to claim). Each hold says what to check and how, using the phone number from the
genuine invoice already on file, never a number from the suspicious email.

It finds 3 holds and 0 false alarms across all 337 emails:
- **Bluebell "updated bank details"** (Larkhall): sent from `bluebell-coffee.test`, a look-alike of `bluebellcoffee.test`. The new account
  12-39-99 / 99887766 doesn't match the genuine invoice (12-35-10 / 81002345). The fix: call 020 7946 0320.
- **Maya's forward of it** ("can you update this? 🙏"): held too, because the agent judges the original sender.
- **Fake HMRC tax refund**: sent from `hmrc-gov-uk.test`, with a link to a refund "portal".

Holds are written to `out/holds.json` and added to every `open_items*.json` as `"holds": [...]`,
each with `status: "on_hold" | "verified"`, `reasons`, `question` (what to do), `requested_change` and `evidence`.

## Ask backend (for the Ask tab)

```bash
python ask_server.py          # http://localhost:8787/ask   (PORT=... to change)
```
Set `ASK_AGENT_URL=http://localhost:8787/ask` in the front end.

`POST {question, client, items?}` returns `{answer, refs}`. If `items` is left out, it reads `out/open_items.json`, and holds
always come from there. Answers are built only from the agent's items and holds. Every ref is a real piece of evidence
(`file`, `locator`, `excerpt`, `note`). With `GEMINI_API_KEY` set, Gemini writes the answer, and any ref it makes up is
dropped. Without a key, rules answer: "what's outstanding" gives the pending list, and anything else gives the best-matching
items. CORS is open, so the Next.js app can call it directly.
