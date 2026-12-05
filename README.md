# Keane & Keith Synthetic Accounting Data Pack

Synthetic accounting files for five fictional clients of **Keane & Keith** (a fictional UK accounting practice in Clapham, south London), built for the **Alfrd x Cognition: Agents in the Middle** track at the ALFRD Hackathon on Saturday 5 December 2026.

**Everything in this repository is synthetic.** All people, businesses, banks, addresses, phone numbers, email domains (`.test`), VAT numbers, company numbers, tax references and transactions are fabricated. Nothing refers to any real person or live organisation.

## Our build: Chase route for Hughes Build & Renovate

An agent that works out what's missing in Sam Hughes's records, asks him for it in one short message, reads his
reply (a voice note and a bank file), and hands Fiona only what needs a person. Every figure links to the exact
file, row, page or image it came from, nothing is sent without the reviewer's approval, and re-reading the same
reply adds nothing twice. It also holds look-alike "new bank details" and fake HMRC emails found in the pack.

```bash
cd frontend && npm install && npm run dev      # http://localhost:3000 (runs the agent itself)
```

Needs Node 20+ and Python 3.10+. Nothing else to install. For the Ask tab and model polish, see [frontend/README.md](frontend/README.md).

| Folder | What |
|---|---|
| [chase/](chase/README.md) | The agent: `detect`, `reply`, `phish`, `verify`, plus `ask_server.py` for questions. Python standard library; Gemini optional |
| [frontend/](frontend/README.md) | Review UI: items with evidence, live activity trace, editable draft and approval, email fraud check, Fiona's decisions, Ask, source viewer |
| [n8n/](n8n/chase_workflow.json) | The chase loop in n8n: approved message in, an AI Agent on Gemini plays Sam, his reply goes back to the app |
| [integration/](integration/README.md) | ElevenLabs speech-to-text and where n8n replies are saved |

## n8n: chase loop with a simulated client

Fiona approves every message in the app. n8n delivers it to "Sam", who is played by an **AI Agent on Google Gemini**,
grounded only on facts from the data pack, and **voiced by ElevenLabs**. Like a real client he sometimes sends the
document, sometimes asks a question back, sometimes stalls. His voice note comes back into the app, which transcribes
it with **ElevenLabs speech-to-text** exactly as it would a real client's. Fiona reads it, and the real agent
(`chase/run.py reply`) processes it when she clicks **Read Sam's reply**. The follow-up then waits for her approval again.

```
App "Approve and send" ─► n8n webhook ─► pick reaction ─► AI Agent (Gemini) writes Sam's reply
   ─► ElevenLabs text-to-speech (voice note) ─► POST app /api/reply ─► 200 + reply
App /api/reply ─► ElevenLabs speech-to-text ─► transcripts/ ─► Fiona reviews ─► chase/run.py reply
```

**1. One env file.** `cp .env.example .env` at the repo root and fill in `GEMINI_API_KEY` and `ELEVENLABS_API_KEY`.
`.env` is git-ignored; the app, n8n and the scripts all read it. Without `ELEVENLABS_API_KEY`, Sam replies in text.
Without `N8N_WEBHOOK_URL`, sending stays mocked and the app reads the pack's real reply in `this-week/hughes`.

**2. Run locally** (two terminals, repo root). n8n needs **Node 24**: it doesn't install on Node 26 yet. If `node -v` shows
another version, use nvm / nvm-windows, or point `N8N_BIN` at an n8n installed under Node 24.
```bash
node n8n/start.mjs                  # imports + activates n8n/chase_workflow.json; n8n on http://localhost:5678
cd frontend && npm run dev          # the app on http://localhost:3000
```
`start.mjs` passes the keys to n8n's credentials via `CREDENTIALS_OVERWRITE_DATA`, so they are never stored in the
workflow or in n8n. Open http://localhost:5678 once to create the local owner account and watch executions.

**Import by hand instead** (any n8n): *Workflows → Import from file →* `n8n/chase_workflow.json`. Give **Google Gemini Chat
Model** a Gemini credential and **Voice Sam (ElevenLabs)** a *Header Auth* credential (name `xi-api-key`, value = your key),
then publish. Replies go to `http://localhost:3000/api/reply`; set `CHASE_APP_URL` if the app runs elsewhere.

**Steer Sam for a take:** append `?behaviour=answers`, `asks_question` or `stalls` to `N8N_WEBHOOK_URL` (default: random).

**3. The 2-minute demo**
1. *Reset demo* (top right) → **Run chase agent**: Sam's gaps appear with file and row evidence, plus one item only Fiona can settle.
2. **Review draft → Approve and send.** Show n8n's execution: webhook → reaction → AI Agent on Gemini → ElevenLabs voice → reply posted back.
   Say: *in production this is WhatsApp; here Gemini plays Sam, ElevenLabs gives him a voice, and every message is labelled simulated.*
3. The app shows **Sam replied**: play his voice note, read what speech-to-text heard. Then **Read Sam's reply**: the agent
   clears what the records now prove (e.g. Brixmoor via the bank file's rows) and sends doubts to Fiona.
4. The **follow-up** asks only what's still open and waits for approval. Approve it, and Sam replies again. If he stalls, the chase continues.
5. **Decisions**: Fiona's queue, including fraud holds found in the pack's emails.

## Five-minute start (data pack)

Requires Python 3.10 or later (standard library only, works on Windows, macOS and Linux):

```bash
python starter/hello_world.py larkhall
python starter/check.py
```

Available client slugs: `larkhall`, `hughes`, `carter`, `marram-moth`, `jordan-lee`.

## Read these first

- [HANDBOOK.md](HANDBOOK.md): Participant brief, routes (Close, Chase, Advise), side quests and judging guide.
- [GLOSSARY.md](GLOSSARY.md): Plain-English definitions of UK accounting and tax terms (VAT, CIS, MTD, PVA, C79, FRS 105).
- [DATA_DICTIONARY.md](DATA_DICTIONARY.md): Every file format in the pack, its real-world source, columns, encodings and quirks.
- [DATA_MAP.md](DATA_MAP.md): How entities, join keys, evidence chains and time windows connect across folders.
- [starter/README.md](starter/README.md): Common JSON transaction shape, ID scheme and how to add new readers.

## Folder map

```text
keane-keith-pack/
  README.md                 This file
  chase/                    Our chase agent (see above)
  frontend/                 Our review UI
  n8n/                      Our n8n chase workflow
  integration/              Our ElevenLabs layer and n8n reply inbox
  HANDBOOK.md               Participant brief
  GLOSSARY.md               UK accounting and tax glossary
  DATA_DICTIONARY.md        Format specifications, encodings and quirks
  DATA_MAP.md               Entities, join keys, chains and temporal rules
  LICENSE                   CC BY 4.0 license for the data pack
  reference/                HMRC monthly exchange rates, UK bank holidays, UK tax rates
  schema/                   JSON Schema (draft 2020-12) for transactions, documents and messages
  starter/                  MIT-licensed Python starter, pre-loaded bank lines and validator
  firm/                     Keane & Keith practice files, client list, deadlines, checklists,
                            engagement letters, VAT certificates, prior-year summaries,
                            quarterly updates, query lists, HMRC API & Companies House JSONs,
                            and Fiona's inbox (.eml)
  worked-examples/          Closed June to August 2026 quarter for Larkhall and Marram & Moth,
                            including Tom Harlow's working papers (.xlsx and .pdf)
  clients/                  September to November 2026 raw files for all five clients
                            (larkhall, hughes, carter, marram-moth, jordan-lee); each opens
                            with a one-page PROFILE.md
  this-week/                What arrived between 1 and 4 December 2026 (emails, updated chat
                            exports, five Ogg Opus voice notes with transcripts, late
                            statements and refreshed feeds)
```

## Credit and licences

- **Data pack:** Licensed under Creative Commons Attribution 4.0 International (**CC BY 4.0**). See [LICENSE](LICENSE). Please credit **"Keane & Keith synthetic data, Alfrd"** when reusing or sharing.
- **Starter code (`starter/`):** Licensed under the **MIT License**. See [starter/LICENSE](starter/LICENSE).
