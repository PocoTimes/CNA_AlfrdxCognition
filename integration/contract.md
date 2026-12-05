# Agent API contract (Chase route, Hughes)

The integration layer talks to the agent over HTTP JSON at `AGENT_URL` (default `http://localhost:8000`).
`stub_agent/server.py` implements this contract with keyword rules. The real agent must implement the
same four endpoints; swapping is just changing `AGENT_URL`.

**Single writer:** the agent owns the open-items store. Nothing else writes it (n8n and the gateway only call the agent).

## Conventions

- Paths are relative to the pack root, POSIX style: `clients/hughes/bank/transactions-2026-09.json`.
- **Evidence** is `{"file", "line" | "row", "note"}`:
  - `line`: 1-based line in a text or JSON file (chat export, Open Banking JSON). `null` if the evidence is the whole file or an absence.
  - `row`: 1-based line in a CSV file, where **the header is row 1**, so you can open the file and go to that line.
- Item `status` is one of `open | answered | verified | escalated`. Status only moves forward.
- `answer` is a **verbatim excerpt** of what the client said, or `null`. Never a figure the agent made up.
- Never drop a source path. Every update carries `answered_by` with the message's `source.file` + `line` (or the saved Telegram media path).

## `POST /compose`

```json
// request
{"client": "hughes"}
// response
{
  "message_text": "Hi Sam, it's Keane & Keith. 3 quick things and your September to November quarter is done:\n1. Brixmoor's payments stop after 18 September: have they paid you?\n2. £212.40 at Trademill on 14 October: what was it for?\n3. Could you get Calloway & Pike's CIS statement for the month to 5 November?\nA text, a voice note or a photo/file is fine.",
  "items": [
    {"id": "hug-q1", "question": "Brixmoor's payments stop after 18 September: have they paid you?",
     "status": "open",
     "evidence": [{"file": "clients/hughes/bank/transactions-2026-09.json", "line": 1156,
                   "note": "last BRIXMOOR DEV LTD credit in the Foundry account: HB-0416, 18/09/2026, 1280.00"}]}
  ]
}
```
`items` lists the open items included in the message.

## `POST /reply`

The request is one message record following `schema/message.schema.json`
(`id, client, channel, source{file,line,message_id}, timestamp, sender, recipients, subject, body, attachments, transcript_file`)
**plus** these extra fields:

| field | type | meaning |
|---|---|---|
| `transcript` | string or null | text of a voice note |
| `transcript_source` | `elevenlabs` \| `organiser_file` \| `none` | where `transcript` came from. `organiser_file` means our STT was not used |
| `attachment_paths` | string[] | local paths (pack-relative) of attachments the agent can open |
| `staged` | bool, optional | `true` for anything staged for the demo. Must be carried into escalations |

Channel mapping: pack WhatsApp text and files → `whatsapp`; voice notes → `voice_note`; live Telegram → `whatsapp`
(or `voice_note` for voice), with `source.file` = the raw update saved under `integration/inbox/telegram/` and
`source.message_id` = the Telegram message id.

```json
// request (replay of the pack's voice note)
{
  "id": "hug-wa-L64", "client": "hughes", "channel": "voice_note",
  "source": {"file": "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/_chat.txt", "line": 64},
  "timestamp": "2026-12-02T21:47:10", "sender": "Sam Hughes", "recipients": ["Fiona Keane"],
  "subject": null, "body": "",
  "attachments": ["this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/00000026-AUDIO-2026-12-02-21-47-10.opus"],
  "transcript_file": "this-week/hughes/transcripts/00000026-AUDIO-2026-12-02-21-47-10.txt",
  "transcript": "Alright Fiona, it's Sam. Got your message. So, Brixmoor. ...",
  "transcript_source": "elevenlabs",
  "attachment_paths": ["this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/00000026-AUDIO-2026-12-02-21-47-10.opus"]
}
// response (after the voice note and then the CSV)
{
  "items": [
    {"id": "hug-q1", "status": "verified",
     "answer": "So, Brixmoor. They've not stopped paying me, they pay into my other account now, since October I think.",
     "answered_by": {"message_id": "hug-wa-L64", "channel": "voice_note",
                     "file": "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/_chat.txt", "line": 64,
                     "timestamp": "2026-12-02T21:47:10", "transcript_source": "elevenlabs"},
     "verification": "5 BRIXMOOR DEV LTD credits found in Statement_2026-09-01_2026-11-30.csv (rows 13, 17, 23, 30, 35), total 5346.00",
     "evidence": [{"file": "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/Statement_2026-09-01_2026-11-30.csv",
                   "row": 13, "note": "02/10/2026 BRIXMOOR DEV LTD HB-0420 credit 1120.00"}]},
    {"id": "hug-q3", "status": "open", "answer": null}
  ],
  "changed": ["hug-q1"],
  "escalations": [{"item_id": "hug-q1", "to": "fiona",
                   "reason": "Bank file is for account 12-34-59 45678123, which is not in clients/hughes/bank/accounts.json. Confirm it is a business account before booking.",
                   "source": {"file": "...", "line": 65, "message_id": "hug-wa-L65"}, "staged": false}],
  "followup_text": "Thanks Sam, the file you sent confirms the Brixmoor one. Just this to go:\n- Could you get Calloway & Pike's CIS statement for the month to 5 November?"
}
```

- `followup_text`: what to send the client next, or `null` to send nothing (e.g. nothing changed).
- `escalations`: new escalations from **this** message only. Non-empty means the integration notifies Fiona.
  `item_id` may be `null` (e.g. a bank-detail change request that matches no item).
- Invalid record → HTTP 400 `{"error", "details": [...]}`.
- Idempotent: re-sending a record with the same `id` returns `"duplicate": true` and changes nothing.

## `GET /items?client=hughes`

`{"client": "hughes", "items": [...], "escalations": [...all so far...], "updated_at": "..."}`. The front-end reads this.

## `GET /health`

`{"ok": true, "agent": "stub" | "real"}`

## Stub only: `POST /reset`

Restores the store from `store/open_items.seed.json`. The real agent may implement it for rehearsals.
