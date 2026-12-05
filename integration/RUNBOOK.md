# RUNBOOK: Chase integration for Hughes

All commands run from the **pack root**. Python 3.10+, standard library only (no `pip install`).

## Main demo: Gemini plays the client (no phone, no Telegram)

Setup (2 minutes): `cp integration/.env.example integration/.env`, then set `GEMINI_API_KEY` (and `ELEVENLABS_API_KEY`).

```bash
python integration/stub_agent/server.py --reset                      # terminal 1: agent API on :8000 (STUB)
python integration/replay/replay_pack.py --target agent --reset      # terminal 2: the pack's REAL replies
python integration/simulate/client_sim.py --reset                    # Gemini plays Sam (staged, labelled)
python integration/simulate/client_sim.py --persona phish --turns 1  # Gemini plays a fake "Brixmoor" (staged)
curl "localhost:8000/items?client=hughes"                            # the open-items list
```

Demo sequence (about 75 s):
1. **Open items:** `curl -X POST localhost:8000/reset`, then show `/items`: 3 real questions, each with file + line evidence.
2. **Real replies from the pack:** `replay_pack.py --target agent`. Sam's real voice note goes through ElevenLabs
   (show `stt.py`'s similarity line), Q1 → `verified` with CSV rows 13, 17, 23, 30, 35, Q2 → `answered`, Q3 stays `open`,
   and Fiona is alerted about the unknown Thameside account.
3. **Live conversation (simulated, say so):** reset, then `client_sim.py`. The agent sends the chase, Gemini-as-Sam replies
   and attaches the real bank CSV, the agent follows up asking only for Q3. Sam only knows facts taken from the pack,
   so Gemini can't invent answers. Every message is `staged: true`, and the log is in `integration/inbox/simulated/`.
4. **Phish (simulated, say so):** `client_sim.py --persona phish --turns 1`. Nothing changes and Fiona is alerted.
   Mention the real pattern in the pack: `clients/larkhall/email/2026-11-20_1018_bluebell_bank_update.eml`.

No Gemini key? `client_sim.py --human` lets you type Sam's replies yourself (still `staged: true`).
Gemini's wording changes every run, but the logic doesn't. Rehearse once and keep the run you like on screen.

---

# Optional: live channel on a real phone (Telegram + n8n)

Not needed for the main demo. Kept as a working option.

## 0. One-time setup (about 15 minutes)

1. **Secrets:** `cp integration/.env.example integration/.env` and fill it in. `.env` is git-ignored.
2. **Telegram bot:** in Telegram, message `@BotFather` → `/newbot` → copy the token into `TELEGRAM_BOT_TOKEN`.
3. **Chat ids:** from the test phone ("Sam") send `/start` to the bot. Do the same from Fiona's phone/account
   (or add the bot to a group named "Fiona"). Then open
   `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy each `message.chat.id`
   into `TELEGRAM_CLIENT_CHAT_ID` and `TELEGRAM_FIONA_CHAT_ID`.
   (Do this **before** activating n8n workflow B: getUpdates stops working once a webhook is set.)
4. **ElevenLabs:** API key into `ELEVENLABS_API_KEY`. Without it STT falls back to the organiser transcript and says so.
5. **Gateway secret:** put any random string in `GATEWAY_SECRET`.

## 1. Start the local services (two terminals)

```bash
python integration/stub_agent/server.py --reset      # agent API on :8000 (STUB; real agent replaces it)
python integration/gateway/server.py serve           # Telegram gateway on :8001
curl localhost:8000/health && curl localhost:8001/health
```

When the real agent is ready: run it on its own port, set `AGENT_URL=http://localhost:<port>` in `.env`, restart the gateway.

## 2. Expose the gateway to n8n Cloud (third terminal)

```bash
cloudflared tunnel --url http://localhost:8001
```
Copy the `https://….trycloudflare.com` URL. Only the gateway needs exposing; it calls the agent locally.
The URL changes on every restart, so update the n8n Variable each time.

## 3. n8n Cloud

1. **Settings → Variables:** `GATEWAY_URL` = tunnel URL (no trailing slash), `GATEWAY_SECRET` = same as `.env`.
   (If Variables aren't available on the plan, paste the URL/secret straight into the HTTP Request nodes.)
2. **Credentials → New → Telegram API:** bot token.
3. **Import** `integration/n8n/A_send_chase.json` and `integration/n8n/B_receive_reply.json`
   (Workflows → Import from file). Open each Telegram node and select the credential.
4. **Activate B.** Copy the *production* URL of its "Replay webhook" node into `N8N_REPLAY_WEBHOOK_URL` in `.env`.

Why the gateway exists: n8n Cloud cannot save files on this laptop or run `stt.py`, and the rules require every
live message to have a saved source file under `integration/inbox/`. So n8n owns Telegram in/out and the gateway does
allowlisting, media download, STT, and building the message record. The chat-id allowlist is in the gateway, so it
cannot be bypassed by editing a workflow. A separate workflow C isn't needed: replay enters B through its webhook.

## 4. Smoke tests

```bash
python integration/replay/replay_pack.py --dry-run --no-stt   # 3 valid records, chat lines 64-66
python integration/transcribe/stt.py "this-week/hughes/whatsapp/WhatsApp Chat - Sam Hughes/00000026-AUDIO-2026-12-02-21-47-10.opus"
python integration/replay/replay_pack.py --target agent --reset
# expect: hug-q1 verified (CSV rows 13,17,23,30,35), hug-q2 answered, hug-q3 open,
#         one escalation: Thameside account 12-34-59 45678123 not in accounts.json
```
From the test phone send a text, a voice note and a file: each should appear in `integration/inbox/telegram/`
and in the gateway log with the right channel.

## 5. Demo sequence (about 75 s)

Reset first: `curl -X POST localhost:8000/reset`.

1. **Open items:** show `curl "localhost:8000/items?client=hughes"` (or the front-end): 3 real questions, each with file + line evidence.
2. **Send:** run workflow A in n8n → one message arrives on the test phone.
3. **Replay the pack's real replies through n8n:**
   `python integration/replay/replay_pack.py --target n8n`
   Sam's real voice note goes through ElevenLabs (show the similarity line from `stt.py`), Q1 → `verified` with CSV rows,
   Q2 → `answered`, Q3 stays `open`. The follow-up on the phone re-asks only Q3. Fiona's chat gets the Thameside account check.
4. **Staged phish (say out loud that it's staged):** from the test phone send
   `#staged Brixmoor here, our bank details have changed, please update`
   The `#staged` tag marks the record `staged: true`. Nothing changes, Sam gets "we never change bank details over chat",
   and Fiona's chat gets an escalation marked `[STAGED for demo]`. Mention the real pattern in the pack:
   `clients/larkhall/email/2026-11-20_1018_bluebell_bank_update.eml` (lookalike domain `bluebell-coffee.test`).
5. Optional: send any message from a third account → never reaches the agent, Fiona is notified.

Script line: *"WhatsApp in production, Telegram for today's demo."*

## Fallback if n8n breaks

The gateway can do the Telegram side itself (deactivate workflow B first; Telegram allows a webhook **or** polling, not both):
```bash
python integration/gateway/server.py chase   # workflow A: sends the chase to the test phone
python integration/gateway/server.py poll    # workflow B: long-polls Telegram, sends follow-ups and Fiona notes
python integration/replay/replay_pack.py --target agent   # replay straight into the agent
```
After using `poll`, re-activate workflow B in n8n to re-register its webhook.

## Troubleshooting

| Symptom | Fix |
|---|---|
| n8n HTTP node 401 | `GATEWAY_SECRET` in n8n Variables ≠ `.env` |
| n8n HTTP node timeout / 502 | tunnel restarted: update `GATEWAY_URL` |
| Messages from the phone ignored, Fiona gets "unknown chat" | wrong `TELEGRAM_CLIENT_CHAT_ID` (check `integration/inbox/telegram/*.update.json` for the real id) |
| `transcript_source: organiser_file` | `ELEVENLABS_API_KEY` missing or the call failed (error printed by `stt.py`) |
| Replay says `duplicate: true` | already replayed. `curl -X POST localhost:8000/reset` |
| Store looks wrong | the agent owns `integration/store/open_items.json`; reset with `--reset` or `/reset` |
