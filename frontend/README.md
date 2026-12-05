# Chase · frontend

Review UI for the chase agent (`../chase/`). Next.js 16, no database: state lives in `.agent-state/` (gitignored).

```bash
npm install
npm run dev          # http://localhost:3000
```

Needs `python3` on PATH (or set `PYTHON`). The app runs `../chase/run.py` itself.

For the Ask tab, also start the answer backend and point the app at it:

```bash
echo 'ASK_AGENT_URL=http://localhost:8787/ask' >> .env.local     # gitignored; dev server picks it up
echo 'GEMINI_API_KEY=…' >> .env.local                            # optional: real answers instead of keyword rules
(set -a; . ./.env.local; set +a; python3 ../chase/ask_server.py) # http://localhost:8787/ask, same key
```

## Demo path
1. **Run chase agent**: runs `run.py detect` and then the email fraud scan (`run.py phish`). Items fill the list, and every step lands in the Activity trace one by one, marked code, model or human, with file and row links.
2. **Review draft**: the message to Sam is editable (⌘S saves, Esc discards, "revert" restores the agent's text). **Approve and send**: nothing goes out without it. Mocked unless `N8N_WEBHOOK_URL` is set (then it POSTs `{client, channel, to, text, items}`).
3. **Read Sam's reply**: runs `run.py reply` on `this-week/hughes` (voice note + bank CSV). Transcript lines are tagged with the item they changed, and a follow-up draft (open items only) waits for approval.
4. **Email fraud check** (last row in the item list): how many emails were scanned and from where, the six checks run on every email (look-alike sender, fake official sender, money action, bank details mismatch, link to another domain, pressure wording) with how many each caught, and every held email with the agent's reasons and links to the email and the genuine invoice on file.
5. **Re-run on same files** (link in the reply banner): the agent reads the same files again and shows `0 new items, 0 duplicates`.
6. **Hand to Fiona** (Decisions): payment requests held as possible fraud come first (look-alike domains, fake HMRC refund); releasing one calls `run.py verify`. Then items only she can settle (30% CIS rate, second bank account), logged to `.agent-state/decisions.jsonl`.
7. **Ask** tab: questions about Sam's records, answered from this run's items and holds, each answer linking its sources. It can't send or change anything.

The fraud scan checks all 337 emails in the pack (PDF text is cached in `chase/pdf_cache/`, so nothing to install). If it ever fails, detection still works and the trace says the scan was skipped and why.

Every amount and reference opens the cited file in a side drawer with the row highlighted (⌘-click for a full page at `/source`).
**Reset demo** (top right) wipes `.agent-state/`.

## Env
All settings live in the repo's single `.env` (template: `../.env.example`), loaded by `next.config.ts`. A `frontend/.env.local` still works too.

| Var | Effect |
|---|---|
| `N8N_WEBHOOK_URL` | Approved messages are POSTed here instead of mocked (`http://localhost:5678/webhook/chase`, see the root README's n8n section). n8n posts Sam's reply back to `POST /api/reply`, and "Read Sam's reply" then reads those replies instead of `this-week/hughes` |
| `INBOX_DIR` | Optional: where `/api/reply` saves replies, relative to the pack; must be inside `integration/inbox/` (default `integration/inbox/simulated/hughes`) |
| `ASK_AGENT_URL` | Ask tab forwards `{question, client, items, holds}` (the agent's own records for this run) here and expects `{answer, refs?}`. `chase/ask_server.py` today; Cognition can take the same slot |
| `GEMINI_API_KEY` | Passed to `run.py` (message polish, matching free-text replies; trace marks those steps "model") and, if you start `ask_server.py` as above, to Ask. Without it Ask matches keywords only. The newest Flash model is picked automatically; on 5 Dec it timed out, so pin a fast one: `GEMINI_MODEL=gemini-3.1-flash-lite` (Ask answers in 1–4 s) |
| `PACK_DIR` / `PYTHON` | Override the data pack root (default `..`) / Python binary |

## API
- `GET /api/state`: everything the UI renders
- `POST /api/action`: `{type: "detect" | "approve" | "edit_draft" | "reject" | "ingest_reply" | "decide" | "verify_hold" | "reset", ...}`. Refused actions return 409 `{error}` (e.g. approving a stale draft)
- `GET /api/source?file=`: raw pack file (only under `clients/`, `this-week/` and `firm/`)
- `POST /api/ask`: proxy to `ASK_AGENT_URL`
- `POST /api/reply`: a client reply from n8n, `{client, from?, text, attachments?: ["bank_statement"], staged?, via?}`. It's only saved, never acted on: Fiona reviews it and runs the agent with "Read Sam's reply"

Data: Keane & Keith synthetic data, Alfrd (CC BY 4.0).
