# Integration layer: Chase agent for Hughes Build & Renovate

Gets the firm's chase **out** to the client and replies **back in** (text, voice note, file), transcribes
voice with ElevenLabs, keeps the open-items store, notifies Fiona about anything doubtful, and replays the pack's
real replies end to end. Accounting logic lives in the agent; until it exists, `stub_agent/` stands in for it.

The full brief is [BRIEF.md](BRIEF.md).

**Demo client: Gemini.** Instead of a real phone, `simulate/client_sim.py` has Gemini play Sam (or a fake
"Brixmoor" for the phish), grounded only on facts from the pack. Every simulated message is `staged: true`.
The Telegram + n8n path below is kept as an **optional** live channel and is not needed for the demo. The setup and demo steps are in [RUNBOOK.md](RUNBOOK.md), and the agent API is in [contract.md](contract.md).

```
           n8n Cloud (Telegram in/out)              laptop (via cloudflared)
 A  Manual ─► HTTP /chase ──────────────────────► gateway ─► agent POST /compose
            ◄─ replies[] ─► Telegram send ◄───────┘
 B  Telegram trigger ─► HTTP /telegram ─────────► gateway: chat-id allowlist ─► save update+media to inbox/
                                                   ─► voice: ElevenLabs STT ─► message record ─► agent POST /reply
            ◄─ replies[] (follow-up to client, escalations to Fiona) ─► Telegram send
 C  replay_pack.py ─► B's webhook ─► HTTP /record ─► gateway ─► agent POST /reply   (or --target agent directly)
```

| Path | What |
|---|---|
| `contract.md` | Agent API: `/compose`, `/reply`, `/items`, `/health`, with JSON examples |
| `stub_agent/server.py` | **Stub** agent with keyword rules. Owns `store/open_items.json` (the only writer) |
| `simulate/client_sim.py` | **Gemini plays the client** (`--persona sam` or `phish`; `--human` to type replies yourself). All messages `staged: true` |
| `gateway/server.py` | *(optional)* Telegram ⇄ agent bridge (`serve` for n8n; `poll` and `chase` as a no-n8n fallback) |
| `transcribe/stt.py` | ElevenLabs STT for a local `.opus`, with a similarity check against the organiser transcript |
| `replay/replay_pack.py` | Parses `this-week/hughes/` WhatsApp export → message records → agent or n8n |
| `n8n/A_send_chase.json`, `n8n/B_receive_reply.json` | *(optional)* n8n exports, credentials stripped |
| `store/open_items.seed.json` | Store schema + seed (3 real questions with file/line evidence) |
| `kk_common.py` | Shared helpers: `.env` loading, schema validation, HTTP |
| `.env.example` | Every config name, no values |

Rules we follow: pack files are read only, and we write only inside `integration/`. Every update carries its source
file + line/row. Answers are verbatim excerpts, never invented figures. Staged demo input is tagged `#staged` →
`staged: true`. Organiser transcripts are labelled `transcript_source: organiser_file`. Secrets go only in `.env` and n8n credentials.

*WhatsApp in production; for today's demo the client is simulated by Gemini, and says so.*
