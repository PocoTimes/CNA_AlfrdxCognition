# Integration layer

The chase loop with n8n is described in the root [README](../README.md#n8n-chase-loop-with-a-simulated-client):
the app's "Approve and send" posts to an n8n workflow ([n8n/chase_workflow.json](../n8n/chase_workflow.json)), an AI Agent
on Gemini plays Sam, and his reply comes back to the app's `POST /api/reply`, where Fiona reviews it before
`chase/run.py reply` reads it.

What lives here:

| Path | What |
|---|---|
| [transcribe/stt.py](transcribe/stt.py) | ElevenLabs speech-to-text for a voice note, with a similarity check against the organiser transcript |
| [kk_common.py](kk_common.py) | `.env` loading, HTTP, message-schema validation |
| `inbox/` (git-ignored) | Replies saved by the app's `/api/reply`, in the pack's own layout (`whatsapp/.../_chat.txt`, `bank/`) plus `_log.jsonl` (who sent what, via what, `staged`) |
| [BRIEF.md](BRIEF.md) | The original integration brief |

## Changes made outside `integration/` (for teammates)
- **chase/** (Windows): `detect` crashed on Windows. The causes: file reads without `encoding="utf-8"` (cp1252 misread "£"), the
  `%-d` date format (Linux/Mac only), printing "✓" to a cp1252 console, and `\` in output paths. All fixed. On Windows the
  output now matches the committed Mac output exactly (same items, statuses and evidence), and nothing changes on Mac.
- **frontend/**: `POST /api/reply` (replies from n8n), the inbox notice shows Sam's latest words and how they arrived,
  forward-slash paths (the notice was empty on Windows), and the source viewer also serves `integration/inbox/`.

## Legacy (from before the real agent existed; not used by the app)
`stub_agent/`, `contract.md`, `store/`, `replay/`, `simulate/`: a keyword-rule stand-in for the agent and its tools.
