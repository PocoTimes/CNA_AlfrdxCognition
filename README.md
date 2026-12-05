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
| [integration/](integration/README.md) | Channel layer: Telegram in and out via n8n, ElevenLabs speech-to-text, replay of the pack's real replies |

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
  integration/              Our Telegram / n8n / ElevenLabs layer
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
