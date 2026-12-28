# Throughline

An enterprise AI brain. Ask a question in plain words and get one answer drawn from the CRM, ERP, email and documents, with a source for every fact. It also compares the systems with each other and lists problems that no single system shows.

The company in the demo, Kestrel Flow Systems, is made up, and so are all its people, records and figures.

## Run it

Needs Node 22.13 or later.

```bash
npm install
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
USE_CLAUDE=1 npm start
```

Open http://localhost:4310 and sign in as any of the four people. The demo password is `kestrel-demo`.

It also runs with no Claude credentials: leave out the sign-in and `USE_CLAUDE=1`. The seven example questions then show prepared answers, and other questions show the matching records and computed findings.

Things to try:

- As Maya, ask "Will Brightwater get their pumps on time, and what can we do about it?"
- Ask about the Castellan deal as Maya, then as Tom. Tom can't read invoices, so he never learns about the overdue balance.
- Change the SK-90 stock in `data/erp/inventory.csv`, press **Sync now**, and watch the late order disappear.

## How it works

```
CRM JSON    ─┐
ERP CSV     ─┤  sync     SQLite      knowledge layer            ask
Email EML   ─┼────────▶  (rows,  ──▶ company matching     ──▶  permission filter
Documents   ─┤  every    hashes)     BM25 index                search and findings
Push API    ─┘  15 min               cross-system rules         Claude with 3 tools
                                                                citation check
```

| Part | Where | What it does |
|---|---|---|
| Connectors | `server/connectors/` | Read each system's own export format |
| Sync | `server/sync.js` | Stores only changed rows by hash. One failing system doesn't stop the others |
| Company matching | `core/entities.js` | Knows that `BRIGHTWATER UTIL. LTD` in the ERP is Brightwater Utilities in the CRM |
| Search | `core/text.js`, `core/brain.js` | BM25 with stemming and business synonyms, boosted by company and record links |
| Findings | `core/signals.js` | Nine rules, such as supplier delays, credit holds, price errors and lookalike email domains. Limits are read from the policy documents |
| Answers | `core/ask.js`, `server/model.js` | Gives Claude the evidence and three read-only tools, streams the reply, removes any citation to a record it did not read |
| API | `server/app.js` | Sign-in, conversations, uploads, push ingestion, audit log, rate limits |

### Choices worth knowing

- **Permissions come before search.** Every query is filtered by the person's groups before ranking, and the model's tools go through the same filter. A finding is shown only to someone who may read all the records it quotes.
- **Sums and dates are computed in code**, not by the model.
- **Emails are treated as untrusted.** Records are passed to the model as data, its tools only read, and a fake supplier email in the demo shows why.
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

`PORT`, `HOST`, `DB_FILE`, `DEMO_PASSWORD` (used when users are first created), `INGEST_TOKEN`, `SYNC_MINUTES`, `SECURE_COOKIE=1` behind HTTPS, `CLAUDE_MODEL`, `CLAUDE_EFFORT`.

The default model is Claude Opus 5.6, which needs 30-day data retention. Requests that Claude declines are retried on another model through the API's fallback setting.

## Tests

```bash
npm test
```

They cover the findings, permissions, sync, uploads, ingestion and the Claude tool loop, which runs against a stand-in for the API. The 16 retrieval questions were written alongside the search code, so treat a perfect score as a regression check, not as a measure of quality on new data.

## Limits

- The connectors read export files. To connect a live system, replace one `pull` function and return the same rows.
- Mail bodies must be plain text. Uploads take text and Markdown, not PDF.
- One server process, with the search index in memory.
- `npm run build:demo` makes a server-free version in `dist/` for showing the interface. It holds all the demo data in the browser, so its permissions are for show only.
