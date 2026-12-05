# Chase · frontend

Review UI for the chase agent (`../chase/`). Next.js 16, no database: state lives in `.agent-state/` (gitignored).

```bash
npm install
npm run dev          # http://localhost:3000
```

Needs `python3` on PATH (or set `PYTHON`). The app runs `../chase/run.py` itself.

For the Ask tab, also start the answer backend and point the app at it:

```bash
python3 ../chase/ask_server.py                                   # http://localhost:8787/ask
echo 'ASK_AGENT_URL=http://localhost:8787/ask' > .env.local      # gitignored; dev server picks it up
```

## Demo path
1. **Run chase agent**: runs `run.py detect`, queue fills, every step shows in the Activity trace with file/row links.
2. **Approve and send**: nothing goes out without it. Mocked unless `N8N_WEBHOOK_URL` is set (then it POSTs `{client, channel, to, text, items}`).
3. **Ingest reply**: runs `run.py reply` on `this-week/hughes`. Transcript lines are tagged with the item they changed, and a follow-up draft (open items only) waits for approval.
4. Click **Ingest reply** again: the agent re-runs on the same files and the banner shows `0 new items, 0 duplicates`.
5. **Decisions**: Fiona's queue. Payment requests held as possible fraud come first (`run.py phish`: look-alike domains, fake HMRC), then items (30% CIS rate, second bank account). Releasing a hold calls `run.py verify`; item choices are logged to `.agent-state/decisions.jsonl`.

The fraud scan runs after detection and checks all 337 emails in the pack (PDF text is cached in `chase/pdf_cache/`, so nothing to install). If it ever fails, detection still works and the trace says the scan was skipped and why.

Every amount and reference links to `/source`, which opens the pack file with the cited row highlighted.
**Reset demo** (top right) wipes `.agent-state/`.

## Env
| Var | Effect |
|---|---|
| `N8N_WEBHOOK_URL` | Approved messages are POSTed here instead of mocked |
| `ASK_AGENT_URL` | Ask tab forwards `{question, client, items, holds}` (the agent's own records for this run) here and expects `{answer, refs?}`. `chase/ask_server.py` today; Cognition can take the same slot |
| `GEMINI_API_KEY` | Passed through to the agent's optional wording polish; trace marks those steps "model" |
| `PACK_DIR` / `PYTHON` | Override the data pack root (default `..`) / Python binary |

## API
- `GET /api/state`: everything the UI renders
- `POST /api/action`: `{type: "detect" | "approve" | "reject" | "ingest_reply" | "decide" | "reset", ...}`
- `GET /api/source?file=`: raw pack file (only `clients/` and `this-week/`)
- `POST /api/ask`: proxy to `ASK_AGENT_URL`

Data: Keane & Keith synthetic data, Alfrd (CC BY 4.0).
