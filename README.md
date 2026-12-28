# Throughline

An enterprise AI brain. Ask a question in plain words and get one answer drawn from the CRM, ERP, email and documents, with a source for every fact. It also compares the systems with each other and lists problems that no single system shows.

The company in the demo, Kestrel Flow Systems, is made up, and so are all its people, records and figures.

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
| Answers | `core/compose.js` | Works out what kind of question it is, reads the facts from the records or quotes the sentences that answer it, and says so when nothing does |
| Optional Claude answers | `core/ask.js`, `server/model.js` | Gives Claude the evidence and three read-only tools, and removes any citation to a record it did not read |
| Database | `server/db.js` | Source rows, sign-ins, conversations, handled findings and the audit log |
| API | `server/app.js` | Sign-in, conversations, uploads, push ingestion, audit log, rate limits |

### Choices worth knowing

- **Answers need no AI model.** The built-in engine is plain code, so an answer costs nothing, is the same each time, and can only state what a record says. It handles business questions about this kind of data, not open conversation or long reasoning.
- **Permissions come before search.** Every query is filtered by the person's groups before ranking. A finding is shown only to someone who may read all the records it quotes.
- **Kind to a sleeping database.** The scheduled sync touches Postgres only when a source file changed, so Neon can pause between visits. The first page after a pause takes a moment longer.
- **Emails are treated as untrusted.** They are quoted, never followed as instructions. A fake supplier email in the demo shows why.
- **Keyword search instead of embeddings.** It is exact on order numbers and names and needs no extra service. For a large document set, add a vector index beside `Bm25` in `core/text.js`.

## API

All routes except the first two need the session cookie.

| Route | Use |
|---|---|
| `POST /api/login` | `{ user, password }` |
| `POST /api/ingest` | Push rows with `Authorization: Bearer $INGEST_TOKEN` and `{ system, kind, rows }` |
| `POST /api/ask` | `{ question, conversation? }`, streams one JSON event per line |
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

`data/quality.json` holds 44 questions with the facts each answer must state. The built-in engine gets 43 right, but it was improved after seeing them. On questions written after the engine, before any fix, it got 10 of 16 and then, after improvements, 9 of 12. Expect about that on new questions.

## Limits

- The connectors read export files. To connect a live system, replace one `pull` function and return the same rows.
- Mail bodies must be plain text. Uploads take text and Markdown, not PDF.
- One server process, with the search index in memory.
- `npm run build:demo` makes a server-free version in `dist/` for showing the interface. It holds all the demo data in the browser, so its permissions are for show only.
