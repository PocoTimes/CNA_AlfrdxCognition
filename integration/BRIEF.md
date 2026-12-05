# Integration brief: Chase agent for Hughes Build & Renovate

> **How to use this file:** give it to a Claude coding agent as its task. It is written as instructions to that agent. You are building the **integration layer** only. Two teammates build the other parts (see "Team and boundaries").

---

## 1. Context

We are entering the **Alfrd x Cognition "Agents in the Middle"** track (ALFRD Hackathon, Saturday 5 December 2026, submission deadline **15:00**). This repository is the organisers' synthetic data pack for **Keane & Keith**, a fictional UK accounting practice. Everything in it is synthetic. Read `README.md`, `HANDBOOK.md`, `DATA_DICTIONARY.md` and `DATA_MAP.md` first if you need background. Do not edit or "tidy" any file in the pack. The judges check that raw files go in untouched.

Our route is **Chase**: the firm's agent works out what is missing from a client's records, asks the client once, reads the reply (text, voice note or file), updates its list of open items, and hands anything doubtful to Fiona (the accountant).

Our client is **Hughes Build & Renovate** (Sam Hughes, a sole-trader builder, CIS subcontractor, VAT-registered, Making Tax Digital for Income Tax). Profile: `clients/hughes/PROFILE.md`.

### The real chase in the pack (this is our demo spine)

- **28 Nov 2026**, Fiona sends Sam three questions on WhatsApp (also in `firm/query-lists/Query lists Nov 2026.xlsx`):
  1. Brixmoor's payments stop after 18 September: have they paid you?
  2. £212.40 at Trademill on 14 October: what was it for?
  3. Could you get Calloway & Pike's CIS statement for the month to 5 November?
- **2 Dec 2026, 21:47**: Sam replies with a voice note:
  - Audio: `this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/00000026-AUDIO-2026-12-02-21-47-10.opus`
  - Organiser transcript: `this-week/hughes/transcripts/00000026-AUDIO-2026-12-02-21-47-10.txt`
  - He answers Q1 (Brixmoor pays into his other account since October) and Q2 (tiles and adhesive for the Norbury bathroom). **He ignores Q3.**
- **2 Dec 2026, 21:49**: Sam sends a bank file: `this-week/hughes/bank/Statement_2026-09-01_2026-11-30.csv` (identical copy in the WhatsApp folder). It is a Lloyds-style CSV from a Thameside account (sort code 12-34-59, account 45678123) that is **not** in his profile. His main Foundry account is Open Banking JSON (`clients/hughes/bank/transactions-2026-*.json`). The CSV contains five Brixmoor credits (HB-0420 to HB-0440, 2 Oct to 27 Nov), which lets the agent **verify** Sam's answer to Q1 rather than trust it.
- Full chat export: `this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/_chat.txt` (iPhone format, `[DD/MM/YYYY, HH:MM:SS] Sender: text`, attachment lines start with U+200E and contain `<attached: filename>`; it repeats the full history from June).

---

## 2. Team and boundaries

| Role | Owns | Not your job |
|---|---|---|
| **Agent person** | Parsing Sam's records, finding open items with evidence, deciding status changes from replies | ✗ |
| **Integration person (you build this)** | Getting messages **out** to a real phone/inbox and replies **back in** (text, voice, files), transcription, the open-items store, notifications to Fiona, replaying the pack's real replies | Accounting logic |
| **Front-end/demo person** | Fiona's review queue UI, video script | ✗ |

The agent's logic may not exist yet when you start. **Build against a stub** (section 5) that implements the same contract, so integration works end to end on its own and the real agent drops in by changing one URL.

---

## 3. What to build

```
integration/
  README.md                  this file
  contract.md                the API contract, with JSON examples (section 4)
  stub_agent/server.py       stub of the agent API, Python stdlib only
  replay/replay_pack.py      turns this-week/hughes/* into message records and sends them through the pipeline
  transcribe/stt.py          ElevenLabs speech-to-text for a local .opus file (CLI + importable)
  n8n/
    A_send_chase.json        exported n8n workflow: compose and send
    B_receive_reply.json     exported n8n workflow: live reply intake
    C_replay_pack.json       exported n8n workflow (optional if replay_pack.py posts to B's webhook)
  store/open_items.json      schema + seed, OR instructions for the Google Sheet used as the store
  .env.example               every secret/config name, no values
  RUNBOOK.md                 step-by-step: set up, run, and the exact demo sequence
```

### Pipeline

```
          ┌──────────── A. SEND ────────────┐
 trigger ─► POST /compose ─► Telegram send to our test phone ─► store: items = open
          └─────────────────────────────────┘

          ┌──────────── B. RECEIVE (live) ───────────────────────────────────────────┐
 Telegram ─► switch on type ─┬─ text ─────────────────────────────┐                    │
 trigger                     ├─ voice ─► download ─► ElevenLabs STT ┼─► POST /reply ─► store update
                             └─ document ─► download ─► save ─────┘        │
                                                                           ├─► send followup_text to client
                                                                           └─► if escalations: notify Fiona
          └──────────────────────────────────────────────────────────────────────────┘

          ┌──────────── C. REPLAY (the pack's real replies) ─────────────┐
 replay_pack.py reads this-week/hughes/* ─► same path as B, from "POST /reply" onwards
          └──────────────────────────────────────────────────────────────┘
```

C is not optional in spirit: judges score "the pack's raw files in, end to end, no hand edits". A and B show it working for real on a phone.

---

## 4. The contract with the agent person

Write this into `integration/contract.md` and keep it stable. Base incoming messages on the pack's own `schema/message.schema.json` (fields `id, client, channel, source{file,line,message_id}, timestamp, sender, recipients, subject, body, attachments, transcript_file`; `channel` is one of `email | whatsapp | voice_note`). Live Telegram messages map to `channel: "whatsapp"` with `source.file` set to a path under `integration/inbox/` where you saved the raw update/media.

**`POST /compose`**
```json
// request
{"client": "hughes"}
// response
{
  "message_text": "Hi Sam, it's Keane & Keith. Three things and your quarter is done: ...",
  "items": [
    {"id": "hug-q1", "question": "Brixmoor's payments stop after 18 September: have they paid you?",
     "evidence": [{"file": "clients/hughes/bank/transactions-2026-09.json", "row": null, "note": "last BRIXMOOR credit 18/09"}],
     "status": "open"}
  ]
}
```

**`POST /reply`**
```json
// request: one message record (schema/message.schema.json), plus
{ "...message record fields...": "...",
  "transcript": "text from ElevenLabs, or null",
  "transcript_source": "elevenlabs | organiser_file | none",
  "attachment_paths": ["this-week/hughes/bank/Statement_2026-09-01_2026-11-30.csv"] }
// response
{
  "items": [
    {"id": "hug-q1", "status": "verified", "answer": "Paid into Thameside account since October",
     "answered_by": {"channel": "voice_note", "file": "...opus", "timestamp": "2026-12-02T21:47:10"},
     "evidence": [{"file": "this-week/hughes/bank/Statement_2026-09-01_2026-11-30.csv", "row": 6}]},
    {"id": "hug-q3", "status": "open", "answer": null}
  ],
  "escalations": [{"item_id": "...", "to": "fiona", "reason": "..."}],
  "followup_text": "Thanks Sam, that clears the Brixmoor and Trademill ones. Just the Calloway & Pike CIS statement to go..."
}
```
Item `status` is one of `open | answered | verified | escalated`. Every item keeps its `evidence` as file + row/line. Never drop the source path anywhere in the pipeline.

---

## 5. Component specs

### 5.1 Stub agent (`stub_agent/server.py`)
- Python 3.10+, **standard library only** (`http.server`, `json`), same as the pack's `starter/`.
- Implements `/compose`, `/reply`, `GET /items?client=hughes`, `GET /health`.
- `/compose` returns the three real questions above as items with real evidence paths.
- `/reply` uses simple keyword rules so the plumbing can be tested: "brixmoor" + "other account" → hug-q1 answered; "tiles" or "adhesive" → hug-q2 answered; an attached CSV containing `BRIXMOOR` credits → hug-q1 verified with the row numbers; anything mentioning "bank details" / "new account" from an unknown sender → escalation. It must be clearly labelled as a stub in code and logs. The real agent replaces it.
- Persists state to `integration/store/open_items.json` so a restart doesn't lose the demo.

### 5.2 Transcription (`transcribe/stt.py`)
- ElevenLabs Speech-to-Text API. **Check the current docs** (https://elevenlabs.io/docs/capabilities/speech-to-text) for the endpoint, model id and response shape. Do not rely on memory.
- Input: path to an Ogg Opus file (pack voice notes and Telegram voice notes are both Ogg Opus). Output: plain text plus the raw JSON saved next to it.
- Include a check: transcribe `00000026-AUDIO-2026-12-02-21-47-10.opus` and print a word-level similarity against the organiser transcript. This proves STT works on real audio; it is a good demo line.
- If the API key is missing, fall back to the organiser transcript **and set `transcript_source: "organiser_file"`** so it is never presented as our own transcription.

### 5.3 Replay (`replay/replay_pack.py`)
- Reads, without modifying: `this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/_chat.txt`, the `.opus`, the CSV, the transcript.
- Parses the iPhone WhatsApp format (handle the U+200E mark, multi-line messages, `<This message was edited>`). Only replays messages **after** Fiona's 28/11/2026 10:15:00 question, each with `source.file` and `source.line`.
- For the voice note: call `stt.py`; for the CSV: pass its path in `attachment_paths`.
- Sends each record to either the agent directly (`--target agent`) or to n8n workflow B's webhook (`--target n8n`), so the replay goes through the same path as live messages.
- `--dry-run` prints the records as JSON lines and validates them against `schema/message.schema.json` (implement minimal required-field checks with the stdlib).

### 5.4 n8n workflows (`n8n/*.json`)
- We use **n8n Cloud** (team has Cloud Pro). Export each workflow as JSON so it is in git; strip credentials.
- **Channel: Telegram bot** (create with BotFather). Reason: WhatsApp Business Cloud API needs Meta app setup and recipient verification, which is too slow for today. Telegram voice notes are Ogg Opus like WhatsApp's. In the README and video we state: *"WhatsApp in production, Telegram for today's demo."*
- Only accept updates from our own test chat id (store it in config). Messages from any other chat go to the escalation path, never into item updates.
- Workflow B: Telegram Trigger → Switch (`message.voice`, `message.document`, `message.text`) → Telegram "get file" with download → for voice, HTTP Request to ElevenLabs STT (or call a small endpoint wrapping `stt.py`) → build the message record → HTTP Request `POST {AGENT_URL}/reply` → update store → Telegram send `followup_text` → IF escalations non-empty → notify Fiona (Gmail or a second Telegram chat labelled "Fiona").
- Also expose a **Webhook** node in B that accepts a ready-made message record, so `replay_pack.py --target n8n` enters B at the `/reply` step.
- n8n Cloud must reach the agent: if the agent runs on a laptop, expose it with a tunnel (e.g. `cloudflared tunnel --url http://localhost:8000`) and put the URL in an n8n variable `AGENT_URL`. Document this in RUNBOOK.md.
- Optional (ElevenLabs side challenge): ElevenLabs text-to-speech turns `followup_text` into a voice note sent back on Telegram. Only after everything above works.

### 5.5 Store
- Default: `integration/store/open_items.json` owned by the agent API. If the front-end person wants Google Sheets, mirror items to a sheet with columns `id, question, status, answer, answered_by_channel, answered_by_file, evidence, updated_at`. One writer only (the agent API or n8n, decide and document), to avoid races.

---

## 6. Rules (from the handbook's judging; treat as hard requirements)

1. **Never edit pack files.** Read them as they come. Write only inside `integration/`.
2. **Every item update carries its source**: file and line/row, or the saved Telegram media path.
3. **Never invent a figure or an answer.** If the reply is ambiguous, the item stays `open` or becomes `escalated`, with a reason.
4. **Nothing faked silently.** Anything staged for the demo (see section 7) is labelled `staged: true` in its record and said out loud in the video.
5. **Secrets** only in `.env` (git-ignored) and n8n credentials. Commit `.env.example` with names only: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CLIENT_CHAT_ID`, `TELEGRAM_FIONA_CHAT_ID`, `ELEVENLABS_API_KEY`, `AGENT_URL`.
6. Keep it simple: one loop you understand (see the handbook's links to *Building effective agents* and *Don't Build Multi-Agents*). No extra frameworks unless they save real time.

---

## 7. Demo sequence to support (about 75 seconds of the 2-minute video)

1. Show the open-items list for Sam: the 3 real questions, plus any extra items the agent finds (e.g. the unknown Thameside account, Sam's own unanswered 3 Nov question "Why did one contractor pay me less in October?", the missing Calloway & Pike CIS statement).
2. Workflow A sends **one** clear message to the test phone.
3. Replay Sam's **real** voice note and CSV from `this-week/` (workflow C): STT text appears, Q1 → `verified` (CSV rows shown), Q2 → `answered`, Q3 stays `open` and the follow-up re-asks only Q3.
4. **Staged, labelled:** from the test phone, a message claiming "Brixmoor here, our bank details have changed, please update" (plausible because Brixmoor's 12 Oct email says they are moving to a new accounts system). The pipeline does **not** update anything and notifies Fiona. The real phish in the pack is in Larkhall's files (`clients/larkhall/email/2026-11-20_1018_bluebell_bank_update.eml`, lookalike domain `bluebell-coffee.test`); mention it as the pattern we defend against.

---

## 8. Milestones

| Time | Done when |
|---|---|
| 10:45 | `contract.md` agreed with the agent person |
| 11:15 | Stub agent running; Telegram bot sends and receives text through n8n |
| 12:00 | Voice note → ElevenLabs → `/reply` works; `replay_pack.py` runs the real Hughes replies end to end against the stub |
| 13:00 | Switch `AGENT_URL` to the real agent; fix contract mismatches |
| 14:00 | Feature freeze. Escalation to Fiona works; staged phish rehearsed; RUNBOOK.md complete |
| 14:30 | Record video |

## 9. Acceptance checks (run these before saying it's done)

- `python integration/stub_agent/server.py` starts; `curl localhost:8000/health` returns ok.
- `python integration/replay/replay_pack.py --dry-run` prints valid message records, each with `source.file` and `source.line`, starting after 28/11/2026 10:15.
- `python integration/replay/replay_pack.py --target agent` leaves the store with hug-q1 `verified` (with CSV rows), hug-q2 `answered`, hug-q3 `open`.
- `python integration/transcribe/stt.py "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/00000026-AUDIO-2026-12-02-21-47-10.opus"` prints a transcript and a similarity score vs the organiser transcript (or clearly says it fell back).
- A text, a voice note and a file sent from the test phone each reach `/reply` with the right `channel` and a saved source path.
- A message from an unknown chat id never changes an item and does notify Fiona.
- `git status` shows no changes outside `integration/`.

Report what passed, what failed (with output), and anything you stubbed or skipped.
