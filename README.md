# Throughline

An enterprise AI brain. Ask a question in plain words and get one answer drawn from the CRM, ERP, email and documents, with a source for every fact. It also compares the systems with each other and lists problems that no single system shows.

The company in the demo, Kestrel Flow Systems, is made up, and so are all its people, records and figures.

**[Try it live](https://throughline-brain.vercel.app)**: pick a person and walk in, no password. The data is wiped and made again each day.

![The Throughline dashboard: $819.8K of business needs a decision, with charts for deliveries and unpaid invoices](docs/overview.png)

| Ask, with a source for every fact | Issues found by comparing the systems |
|---|---|
| ![An answer and the records it came from](docs/answer.png) | ![Issues with their next step and evidence](docs/issues.png) |

## Run it

Needs Node 22.13 or later and a Postgres database. It is made for [Neon](https://neon.com), and works with any Postgres 14 or later. No AI account or API key is needed.

1. In the Neon console, press **Connect** and copy the connection string.
2. Copy `.env.example` to `.env` and paste the string after `DATABASE_URL=`.
3. Start it:

```bash
npm install
npm start
```

The first start creates its own tables, in a schema named `throughline`, and loads the demo data.

Open http://localhost:4310 and sign in as any of the four people. The demo password is `kestrel-demo`.

Things to try:

- As Maya, ask "Will Brightwater get their pumps on time, and what can we do about it?"
- Ask about the Castellan deal as Maya, then as Tom. Tom can't read invoices, so he never learns about the overdue balance.
- Open the Overview as Maya, then as Ines. The figures and charts change with what each person may read.
- Limit a question to one system with the chips under the question box.
- As Maya, save an answer and share it, then add a colleague under Team.
- Change the SK-90 stock in `data/erp/inventory.csv`, press **Sync now**, and watch the late order disappear.

## How it works

```
CRM JSON    ─┐
ERP CSV     ─┤  sync     Postgres    knowledge layer            ask
Email EML   ─┼────────▶  (rows,  ──▶ company matching     ──▶  permission filter
Documents   ─┤  every    hashes)     BM25 index                search and findings
Push API    ─┘  15 min               cross-system rules         answer engine
                                                                citation check
```

| Part | Where | What it does |
|---|---|---|
| Connectors | `server/connectors/` | Read each system's own export format |
| Sync | `server/sync.js` | Stores only changed rows by hash. One failing system doesn't stop the others |
| Company matching | `core/entities.js` | Knows that `BRIGHTWATER UTIL. LTD` in the ERP is Brightwater Utilities in the CRM |
| Search | `core/text.js`, `core/brain.js` | BM25 with stemming and business synonyms, boosted by company and record links |
| Findings | `core/signals.js` | Nine rules, such as supplier delays, credit holds, price errors and lookalike email domains. Limits are read from the policy documents |
| Answers | `core/compose.js` | Works out what kind of question it is, picks one of the two parts below, and says so when nothing answers it |
| Facts | `core/facts.js` | Answers who, when, how much, how many, which ones, the largest and the total straight from the records. It answers only when it can account for every meaningful word of the question |
| Quotes | `core/passages.js` | Finds the sentence that answers a question about rules, reasons or what someone wrote. An email flagged as possible fraud is never quoted |
| Dashboard | `core/overview.js`, `public/charts.js` | Counts deals, deliveries, unpaid invoices and stock from the records this person can read |
| Optional Claude answers | `core/ask.js`, `server/model.js` | Gives Claude the evidence and three read-only tools, and removes any citation to a record it did not read |
| Database | `server/db.js` | Source rows, sign-ins, conversations, handled findings and the audit log |
| API | `server/app.js` | Sign-in, conversations, uploads, push ingestion, audit log, rate limits |

### Choices worth knowing

- **Answers need no AI model.** The built-in engine is plain code, so an answer costs nothing, is the same each time, and can only state what a record says. It handles business questions about this kind of data, not open conversation or long reasoning.
- **Permissions come before search.** Every query is filtered by the person's groups before ranking. A finding is shown only to someone who may read all the records it quotes.
- **Sharing can't leak.** A shared answer is shown only to people who may read every record it rests on, checked each time the list opens.
- **Kind to a sleeping database.** The scheduled sync touches Postgres only when a source file changed, so Neon can pause between visits. The first page after a pause takes a moment longer.
- **Emails are treated as untrusted.** They are quoted, never followed as instructions. A fake supplier email in the demo shows why.
- **Keyword search instead of embeddings.** It is exact on order numbers and names and needs no extra service. For a large document set, add a vector index beside `Bm25` in `core/text.js`.

## API

All routes except the first two need the session cookie.

| Route | Use |
|---|---|
| `POST /api/login` | `{ user, password }` |
| `POST /api/ingest` | Push rows with `Authorization: Bearer $INGEST_TOKEN` and `{ system, kind, rows }` |
| `GET /api/overview` | Dashboard figures |
| `GET, POST /api/saved`, `POST, DELETE /api/saved/:id` | Save, share and remove answers |
| `GET, POST /api/team`, `POST /api/team/:id` | List and add people, turn access on or off (leadership only) |
| `POST /api/password` | Change your own password |
| `POST /api/ask` | `{ question, conversation?, sources? }`, streams one JSON event per line |
| `GET /api/findings`, `POST /api/findings` | List problems, mark one handled |
| `GET /api/companies`, `/api/companies/:id`, `/api/records/:id`, `/api/search?q=` | Browse |
| `POST /api/documents`, `POST /api/sync`, `GET /api/sources` | Add and refresh data |
| `GET /api/conversations`, `/api/quality`, `/api/activity` | History, retrieval test, audit log (leadership only) |

## Settings

`DATABASE_URL` is required. Optional: `DB_SCHEMA`, `PORT`, `HOST`, `DEMO_PASSWORD` (used when users are first created), `INGEST_TOKEN`, `SYNC_MINUTES`, `SECURE_COOKIE=1` behind HTTPS.

To let Claude write the answers instead, set `ANTHROPIC_API_KEY`, and `CLAUDE_MODEL` or `CLAUDE_EFFORT` if you want other than the defaults. The default model, Claude Opus 5.6, needs 30-day data retention. If Claude can't answer, the built-in engine does. This path has only been tested against a stand-in for the API.

## Tests

```bash
TEST_DATABASE_URL=postgresql://... npm test
```

The tests create their own schemas in that database and drop them afterwards. They cover the findings, permissions, sync, restarts, uploads, ingestion, the built-in answers and the Claude tool loop.

`data/quality.json` holds 52 questions with the facts each answer must state. The built-in engine gets all of them right, but it was improved after seeing them. A fairer figure comes from 45 questions written after the engine and scored once, before any fix: 37 right. The version before it got 24 of the same 45. Expect about four in five on new questions about this data, so check the sources.

## The public demo on Vercel

1. Import this repository at [vercel.com/new](https://vercel.com/new). `vercel.json` sets the build, so leave the settings as they are.
2. In the project, open Storage and create a new Neon database in Singapore. That adds `DATABASE_URL`.
3. Redeploy.

Visitors pick a person instead of signing in, and all share one company. The first visit of each day (UTC) **removes everything visitors added**, so never point this build at a database you want to keep. The scheduled sync, the ingest endpoint and Claude are off.

`npm run build:vercel` makes the build and [`server/vercel.js`](server/vercel.js) is the function. The normal server doesn't use either.

## Limits

- The connectors read export files. To connect a live system, replace one `pull` function and return the same rows.
- Mail bodies must be plain text. Uploads take text and Markdown, not PDF.
- One server process, with the search index in memory.
- `npm run build:demo` makes a server-free version in `dist/` for showing the interface. It holds all the demo data in the browser, so its permissions are for show only.
