# DB P2 Guide — board-history index: the journal is canonical, SQLite is a derived index

> **Tier**: P1 EG first-hand knowledge guide (contract + discipline + recommendations).
> **Not** a line spec for `server.cjs`. An implementation is free to choose its own code shape so long as the contracts in §2–§9 hold. The component contract is `constellation/history-store.eux`; the storage it indexes is specified in `Constellation.md` §13.16.2c; the declared-versus-running rule it obeys is `Constellation.md` §13.38.

---

## 1. Status & provenance

- **Version**: v0.2 — journal-canonical revision. Replaces v0.1 (2026-05-31), which specified a three-mode migration (JSONL → dual-write → database-primary).
- **Date**: 2026-12-12.
- **What changed in v0.2**: the mode chain, dual-write, the reconcile/consistency gate, automatic reversion, and the database-primary mode are removed entirely. The `better-sqlite3` fallback is removed (the EG runtime is dependency-free). The `--experimental-sqlite` flag probe and "refuse to start" are replaced by a feature probe whose failure turns the index off while the server keeps answering by scanning.
- **Transition note**: Other implementations that keep a mode chain from JSONL-only to dual-write (the earlier modes A→B) do so on their own path; it is not part of this contract.
- **What is normative**: every MUST / MUST NOT in this document is normative, and so is the component contract in `constellation/history-store.eux`; unmarked text is recommendation. The anchors a reviewer checks first:
  1. The journal is the only canonical record (§2).
  2. For the range it covers, the index returns a superset of what the scan would match, and it never answers alone — every candidate is re-read from the journal and re-judged by the engine's own per-line path, scope and redaction included (§5.1).
  3. Index lag is filled by scanning — slower, never wrong (§5.2).
  4. Short queries are never answered from the full-text layer (§5.3).
  5. Declared index state and the running path are published together (§5.4, `Constellation.md` §13.38.2).
  6. Index text is redacted text, versioned, and fully rebuilt when the redaction rules change (§8.3).
  7. Deletions reach the index, and deleted text survives neither in free pages, nor in full-text segments, nor in the WAL file (§9.1).
  8. One writer, and `busy_timeout` wherever a second writer is possible (§9.2); local disk only (§9.3); backups by API, never by file copy (§9.4).
- **What this document is NOT**: a reason to deploy an index now. At current journal sizes a scan answers within its budget (§6.1). This guide exists so that when an index is built, it is built in this shape.
- **Audience**: an implementer adding an index to a Constellation server, or a reviewer of one. Readable cold.

---

## 2. The model — one canonical record, one optional derived index

```
            event path (server)                       query path (HistoryQuery)
                    │                                            │
                    ▼                                            ▼
   ws-history/journal/<channel>/<YYYY-MM>.jsonl  ◄──re-read──  index lookup ──► candidate pointers
         (append-only · canonical)                    │            (optional)        (file·offset·length)
                    │                                  │                                   │
                    │ tail from watermark              │                                   ▼
                    ▼                                  │                 visibleTo + redactDeep (history-query.cjs)
   ws-history/index/history-index.db  ─────────────────┘                                   │
         (derived · delete-and-rebuild)                         + scan of every range the index does not cover
                                                                                           ▼
                                                                                        results
```

- **The journal** (`ws-history/journal/<channel>/<YYYY-MM>.jsonl`, `Constellation.md` §13.16.2c) is written by the reference server since Constellation v2.4.184. It is append-only, one line per stored event, one folder per channel, one file per UTC month. It is the only store of record.
- **The ring** (`ws-history/<channel>.jsonl`, `HIST_CAP`, default 1000) is a recent window that feeds the connect payload and the dashboard. It is rewritten from memory and is not a record. `archived/` holds closed channels' ring files.
- **The index** (`ws-history/index/history-index.db`) is optional and derived. It is never written in the event path: a single writer tails the journal and catches up (§4). It can be deleted at any moment with no loss of record; recovery from any doubt about it is "delete and rebuild" (§7).
- **There are no modes.** The journal is canonical whether the index is off, building, current, or broken. The only thing that varies is which path answers a query — index, scan, or both — and that is reported (§5.4).

---

## 3. Feature probe — `node:sqlite` only

### 3.1 Why one driver

The EG runtime is dependency-free. `node:sqlite` ships with Node, so it is the only driver this contract names. There is no npm fallback: a deployment where `node:sqlite` is unavailable runs without an index, which is a correct (scanning) deployment, not a broken one.

### 3.2 The probe (once per process start)

Availability depends on the Node release and build: `node:sqlite` is absent in early 22.x releases, exposed only behind a flag in some later 22.x releases, and available without a flag in current releases; FTS5 and the trigram tokenizer depend on the SQLite build compiled in. A version comparison cannot answer all three, so the probe tries each one. The runtime's minimum Node stays ≥22 — the probe decides whether the index can run, not whether the server can.

```js
// Sketch — implementations own their exact shape.
function probeHistoryIndex({ journalOn }) {
  if (!journalOn) return { ok: false, reason: 'no-journal' };      // nothing canonical to tail
  let sqlite;
  try { sqlite = require('node:sqlite'); }                          // (1) module present
  catch (e) { return { ok: false, reason: 'no-module', detail: e.code || e.message }; }
  let db;
  try {
    db = new sqlite.DatabaseSync(':memory:');
    const opts = db.prepare('PRAGMA compile_options').all().map((r) => Object.values(r)[0]);
    if (!opts.includes('ENABLE_FTS5')) return { ok: false, reason: 'no-fts5' };            // (2) FTS5 compiled in
    try { db.exec("CREATE VIRTUAL TABLE probe_fts USING fts5(x, tokenize='trigram')"); }    // (3) trigram works
    catch (e) { return { ok: false, reason: 'no-trigram', detail: e.message }; }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'open-failed', detail: e.message };
  } finally {
    try { if (db) db.close(); } catch (_) {}
  }
}
```

A deployment that wants only the metadata index (no full text) may stop after step (1) and record that FTS is off; the published state (§5.4) then names the narrower index.

### 3.3 Probe outcomes

| journal | `node:sqlite` | FTS5 | trigram | index | server |
|---|---|---|---|---|---|
| on | loads | yes | creates | available | runs |
| on | loads | yes | fails | off (`no-trigram`) | runs, scans |
| on | loads | no | — | off (`no-fts5`) | runs, scans |
| on | fails | — | — | off (`no-module`) | runs, scans |
| off (`WS_HISTORY_JOURNAL=0`) | — | — | — | off (`no-journal`) | runs, scans ring + `archived/` + memory |

There is no row in which the server refuses to start. An optional accelerator that can take the server down turns a performance feature into an outage.

### 3.4 Startup log

The outcome is logged at startup and on every later transition, with one fixed prefix so log tooling can match it:

```
[history-index] declared=on effective=index
[history-index] declared=on effective=scan reason=no-module
[history-index] declared=on effective=mixed reason=catching-up lagFiles=3 lagBytes=184320
[history-index] declared=off effective=scan
```

`effective` is measured, never copied from `declared`. The declared setting is never rewritten by the server — not on probe failure, not on rebuild.

---

## 4. Catch-up — tailing the journal

### 4.1 Watermarks

The index keeps one row per journal file in `index_files` (§8.1): path, size, `head_len`, `head_hash`, `indexed_offset`, `tail_hash`, `indexed_lines`, `redaction_version`. Catch-up reads each file from `indexed_offset` to its current size, parses each complete line, computes its columns and full-text body with the engine's own functions (§5.1, §8.3), inserts it with its pointer (file, byte offset, byte length), and advances the watermark **in the same transaction** as the rows. A crash therefore leaves only re-indexable work behind — never a gap, and never a duplicate (the `UNIQUE (file, offset)` constraint in §8.1 enforces one row per line). A trailing partial line (a write in progress) is left for the next pass. A line whose timestamp is missing or unparseable is indexed with `ts = 0`, exactly as the engine's `tsOf` reads it — never skipped and never `NULL`, or it would vanish from every index-narrowed answer.

### 4.2 File identity — size + boundary hashes, never mtime

Modification time is not used: it changes when files are copied or moved to another machine while the content does not, and it can stay the same across a rewrite. Identity is checked at the watermark instead. With `n = min(4096, indexed_offset)`:

- `head_len = n` and `head_hash` = SHA-256 of bytes `[0, n)` — re-hashed over the stored `head_len` on comparison, so a file smaller than 4 KiB that keeps growing keeps its identity;
- `tail_hash` = SHA-256 of bytes `[indexed_offset − n, indexed_offset)`.

On each pass:

- size ≥ `indexed_offset`, the byte at `indexed_offset − 1` is a newline, and both hashes match → tail from the watermark;
- anything else → the file was truncated, replaced, or rewritten in place; drop that file's rows and re-index it from offset 0;
- file gone → drop its rows and watermark (a purge happened outside the index's hooks; §9.1 still applies).

These checks catch truncation, replacement, edits near either end of the indexed range, and any length-changing edit before the watermark (it shifts the tail window). A same-length edit between the two windows is not detectable this way. Detection is therefore a safety net, not the contract: the journal is append-only (`Constellation.md` §13.16.2c), and **a tool that rewrites journal lines in place MUST invalidate the index for every file it rewrites** — remove that file's `index_files` row, or set the rebuild marker. A timestamp repair that adds fields to a line is the typical case: the file grows, the head is often unchanged, and without invalidation the stored `ts` values and pointers go stale while the head check still passes.

### 4.3 First build and rebuild

A first build is a catch-up from offset 0 over every file. Batch inserts in transactions (≈500 rows per transaction) — one transaction per row costs one sync per row. A build never blocks the event path: the journal keeps growing while the index catches up, and queries meanwhile are answered by index plus scan (§5.2).

### 4.4 Cadence

Catch-up runs on a timer and/or after journal appends (debounced). The cadence affects only how much a query has to scan; it never affects what a query returns.

---

## 5. Query path

### 5.1 The index narrows; the journal and the existing judgment decide

An index lookup returns candidate pointers, never results. Two rules keep it from changing an answer, and both are needed: re-judgment removes false positives, but nothing downstream can restore a line the index failed to return.

**(a) Candidates are a superset (MUST).** For the range the index covers, the candidate set MUST contain every line the scan engine would match for the same query. In practice:

- every narrowing column is computed by the engine's own function over the stored line — `ts` by `tsOf`, `channel` by `chanOf`, `name` by `nameOf`, `thread` by `threadOf` (which also reads `value.threadId` / `value.contextId`), `sender` as `agentId` else `source` (a superset of `senderMatches`);
- the full-text body is the engine's own haystack over the redacted record — `haystackOf(redactDeep(line))` — lowercased the way the engine lowercases it before its substring test, and a `text` query is passed to FTS as one quoted phrase (or `LIKE '%…%'`), never as raw FTS query syntax, whose operators would change the meaning;
- a filter the index cannot express exactly is **not narrowed by the index**. `msgId` matches reference fields (`re_msgId`, `for`, `ackFor`, `inReplyTo`, `replyTo`, `parentId`, also under `value.*`), so the event's own `id` column MUST NOT narrow a `msgId` query on its own — use the `index_refs` side table (§8.1) or do not narrow. A recipient filter (`to`, and the recipient half of `peer`) matches `targetAgentId` and every element of an `addressee` array, so it needs one row per recipient (`index_recipients`), never a joined string. `roomId` and `regex` are not narrowed by the index: a regex query uses only the other filters' narrowing, and the regex then runs on the candidates under its own budget.

**(b) Re-read and re-judge (MUST).** For each candidate the implementation re-reads the journal line at the pointer and passes it through the same per-line path a scanned line goes through in `reference/runtime/history-query.cjs`: line limits, parse, `visibleTo` (scope — own vs all), the query filters, the text/regex stage, and `redactDeep` (masking) on output. Consequences:

- the index cannot widen what a connection may see;
- the index cannot return text the redaction would hide;
- the index cannot return an event the journal no longer holds — a pointer whose bytes are no longer one complete line that parses is discarded, and its file is marked for re-index (§4.2);
- by (a), the index cannot drop an event the scan would return.

### 5.2 Lag is filled by scanning

For each journal file, the range past its watermark — and every file not yet indexed — is scanned by the ordinary engine. The index covers the journal only: the ring, `archived/` and the in-memory events not yet flushed to disk are scanned exactly as the engine scans them today. The result is the union of index-found and scan-found lines, de-duplicated by the engine's existing record key, ordered and paged by the engine's existing cursor. A lagging index makes a query slower; it never makes it wrong.

### 5.3 Short queries do not use full text

The optional full-text layer uses `fts5` with `tokenize='trigram'`, which works for Korean and other scripts without word boundaries. A trigram index **cannot match a query shorter than 3 characters** — it returns zero rows, without an error. Such a query MUST NOT be answered from FTS; it scans the candidate range the metadata columns have already narrowed (channel, time, name). Reporting 0 from FTS for a 2-character query would read as "never said".

### 5.4 Declared versus running — publish both

This is `Constellation.md` §13.38.2 applied to the index. A deployment declared "index on" may be scanning — probe failed, catching up, rebuilding, short query — and that state is normal operation, so it produces no error. It must therefore be published, not inferred from the setting:

- **startup log** — §3.4;
- **per query** — when the server supports an index, `HistoryQueryResult` carries:

```json
"index": {
  "declared": "on",
  "effective": "mixed",
  "indexUsed": true,
  "indexLag": { "files": 3, "bytes": 184320 },
  "reason": "catching-up"
}
```

`effective` ∈ `index` · `scan` · `mixed`; `reason` names why `effective` differs from what `declared` asks for, ∈ `no-journal` · `no-module` · `no-fts5` · `no-trigram` · `open-failed` · `catching-up` · `rebuilding` · `short-query`, or is `null` when they agree. `declared: "off"` always pairs with `effective: "scan"` and `reason: null` — that is not a divergence. A server with no index support omits the field; a client treats an absent field as "scan".

### 5.5 Budgets are unchanged

The engine's time, line and regex budgets (§13.16.2c) still apply to the scanned part. When an index is current, a query that would have exceeded the scan budget may now complete; when it is not, the query refuses with `scan-budget` exactly as it would without an index. The index never converts a refusal into a partial answer.

---

## 6. Turning the index on

### 6.1 Default and trigger

The default is **off**. Scanning the journal is the correct baseline and, at the sizes seen so far, answers well inside its budget. Turn the index on when a measurement says so — for example, journal size past a set threshold, or `text`/`regex` queries regularly using more than half of the scan time budget — not by default.

### 6.2 Checklist

- [ ] The feature probe (§3.2) succeeds on the target host and Node build.
- [ ] The index directory is on the writing host's local disk (§9.3).
- [ ] The index directory is excluded from backups (§9.4).
- [ ] One process is designated the writer (§9.2).
- [ ] The redaction rules the index will use are the current output rules, and their version is recorded (§8.3).

There is no traffic window, no backup of the journal required for enabling, and no promotion step: enabling the index adds a derived file and changes nothing about the record.

---

## 7. Failure modes + recovery

Every failure of the index has the same recovery: **delete `history-index.db` together with its `-wal` and `-shm` files, and rebuild from the journal.** There is no repair procedure and no forensic copy to keep — the index holds nothing the journal does not.

| failure | symptom | action |
|---|---|---|
| probe fails | log `effective=scan reason=…` | none required; server scans |
| database unreadable / malformed | open or query error | rebuild; repeated failure → `effective=scan reason=open-failed` |
| journal file rewritten in place | invalidated by the rewriting tool, or identity mismatch (§4.2) | re-index that file from 0 |
| purge checkpoint busy | `wal_checkpoint(TRUNCATE)` returns `busy = 1` (§9.1) | retry on the next pass; log the purge as pending until it clears |
| redaction rules changed | `redaction_version` mismatch | full rebuild (§8.3) |
| pointer no longer matches | candidate fails re-read | discard candidate; re-index that file |
| index behind | `indexLag` > 0 | none required; scan fills (§5.2) |

None of these is surfaced as a blocker on the board: the server is answering correctly in every row. They are surfaced as the declared/effective pair (§5.4).

---

## 8. Schema sketch

### 8.1 Tables

Aligned to the events the server actually stores: the channel key is content-derived (the same rule the journal is foldered by); many stored events carry no `msgId`/`id`; timestamps arrive as epoch numbers or ISO strings, and some are missing. Every column is computed by the query engine's own function (§5.1).

```sql
CREATE TABLE IF NOT EXISTS index_events (
  rowid             INTEGER PRIMARY KEY,
  channel           TEXT    NOT NULL,   -- chanOf(line): content-derived channel key (§13.16.2b)
  ts                INTEGER NOT NULL,   -- tsOf(line): epoch ms; 0 when missing or unparseable; the original value stays in the journal line
  id                TEXT,               -- the event's own msgId / messageId / toolCallId / id (nullable); never enough alone for a msgId query
  name              TEXT,               -- nameOf(line): frame name, else type
  sender            TEXT,               -- agentId, else source (a superset of senderMatches)
  thread            TEXT,               -- threadOf(line): threadId / contextId, also under value.*
  file              TEXT    NOT NULL,   -- journal file (relative to ws-history/journal/)
  offset            INTEGER NOT NULL,   -- byte offset of the line
  length            INTEGER NOT NULL,   -- byte length of the line
  redaction_version INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ie_ptr  ON index_events(file, offset);   -- one row per journal line
CREATE INDEX IF NOT EXISTS idx_ie_channel_ts  ON index_events(channel, ts);
CREATE INDEX IF NOT EXISTS idx_ie_ts          ON index_events(ts);
CREATE INDEX IF NOT EXISTS idx_ie_name_ts     ON index_events(name, ts);
CREATE INDEX IF NOT EXISTS idx_ie_id          ON index_events(id);

-- Optional side tables. Without them, recipient and msgId filters are not narrowed by the index (§5.1).
CREATE TABLE IF NOT EXISTS index_recipients (rowid INTEGER NOT NULL, who TEXT NOT NULL);  -- targetAgentId + each addressee[] element
CREATE INDEX IF NOT EXISTS idx_ir_who ON index_recipients(who);
CREATE TABLE IF NOT EXISTS index_refs (rowid INTEGER NOT NULL, ref TEXT NOT NULL);        -- every value matchesMsgId compares
CREATE INDEX IF NOT EXISTS idx_ix_ref ON index_refs(ref);

CREATE TABLE IF NOT EXISTS index_files (
  path              TEXT PRIMARY KEY,
  size              INTEGER NOT NULL,
  head_len          INTEGER NOT NULL,   -- min(4096, indexed_offset) at the last pass
  head_hash         TEXT    NOT NULL,   -- SHA-256 of bytes [0, head_len)
  indexed_offset    INTEGER NOT NULL,
  tail_hash         TEXT    NOT NULL,   -- SHA-256 of the min(4096, indexed_offset) bytes ending at indexed_offset
  indexed_lines     INTEGER NOT NULL,
  redaction_version INTEGER NOT NULL
);

-- Optional full-text layer (probe steps 2–3). Body = lowercased haystackOf(redactDeep(line)) (§5.1, §8.3).
CREATE VIRTUAL TABLE IF NOT EXISTS index_fts USING fts5(text, tokenize='trigram');  -- rowid = index_events.rowid
INSERT INTO index_fts(index_fts, rank) VALUES('secure-delete', 1);                   -- older SQLite builds reject this; then 'optimize' on every purge (§9.1)
```

### 8.2 Notes

- **`ts` is INTEGER epoch ms.** Storing timestamps as TEXT mixes epoch strings and ISO strings; `since`/`until` comparisons and ordering then go wrong without any error. Normalize at insert; never rewrite the journal to do it.
- **`id` is not a key.** Uniqueness comes from the pointer (`file`, `offset`), enforced by `idx_ie_ptr`, not from an event id.
- **Narrow only where the column is exact.** A column narrows a `HistoryQuery` filter only when it is computed by the engine's own function and the lookup returns a superset of the engine predicate (§5.1). `channel`, `since`/`until`, `names`, `from` and `threadId` qualify as defined above; `to`, the recipient half of `peer`, and `msgId` qualify only through the side tables; `roomId` and `regex` never do. A filter that does not qualify is applied during re-judgment and the index narrows by the others. Add indexes when a query path needs one.
- **Size.** The full-text layer is the expensive part: in one synthetic measurement the database was about 0.6× the journal's size without it and about 2× with it. It is optional for that reason.

### 8.3 Index text is redacted text

The journal stores raw lines; redaction happens when a query returns them. Text put into the index — the FTS content and any text column — MUST already be redacted under the current rules (the FTS body is the engine's own `haystackOf(redactDeep(line))`, which is also what keeps it a superset of the scan's text matches, §5.1), or the index becomes a second, searchable copy of every secret in the journal. Each row records `redaction_version`. When the redaction rules change, the version changes and the index is rebuilt in full; rows under an older version are never mixed with rows under a newer one.

### 8.4 What this index does not hold

Per-session user prompts are not board history. A deployment that records them keeps them in a separate ledger with its own table and its own retention, never in the board journal or this index. Whether prompts are captured at all, the capture mode (for example hash-only versus redacted text), and the retention period are chosen at bootstrap or migration; this standard does not default them.

---

## 9. Deletion, writers, location, backups

### 9.1 Deletion reaches the index

`CloseChannel`, `DeleteChannelHistory` (§13.16.3) and the journal's month retention purge (`WS_HISTORY_JOURNAL_MONTHS`, §13.16.2c) MUST purge the corresponding index rows and watermarks in the same operation. Deleting rows is not enough on its own: three layers can keep the deleted text, and each needs its own step (MUST):

- **free pages** — the index connection runs with `PRAGMA secure_delete=ON`, so freed pages are overwritten rather than left holding the deleted text;
- **full-text segments** — an ordinary `fts5` table keeps a deleted row's tokens in its segment data until segments merge; for the trigram tokenizer that means the 3-character fragments of the deleted text. When the full-text layer exists, the table is created with its `secure-delete` option on (§8.1), or — where the SQLite build rejects that option — every purge runs `INSERT INTO index_fts(index_fts) VALUES('optimize')` before the checkpoint;
- **the WAL file** — every purge ends with `PRAGMA wal_checkpoint(TRUNCATE)`, and its result row is checked: `busy = 0` and `log = checkpointed`. A reader holding a read transaction makes the checkpoint return `busy = 1` without raising an error, and the WAL stays in place with the deleted text in it. The purge is then retried on the next pass and logged as pending under the `[history-index]` prefix until a checkpoint succeeds.

A purge is verified by checking that the marker's trigrams — case-folded, since the tokenizer folds case — are absent from the database and WAL files. Searching for the whole marker string cannot see trigram fragments and passes even when they survive.

An explicit delete that the index silently keeps searchable is not a delete.

### 9.2 One writer

Exactly one process writes the index (MUST). Other readers open it read-only. If a deployment cannot rule out a second writer, a `busy_timeout` MUST be set on every connection: with a zero timeout, a write that meets another writer's lock fails at once with `SQLITE_BUSY`, and a writer that does not retry loses it (in one two-writer test, about one write in nine survived).

### 9.3 Local disk only

The index MUST live on the writing host's local disk — never on a network share or a mapped remote drive. WAL mode relies on shared memory among the processes of one host; across hosts that guarantee does not hold.

### 9.4 Backups

The index is excluded from backups; recovery is a rebuild (§7). Where any SQLite file is backed up at all, the copy MUST be taken with the backup API or `VACUUM INTO` — never a plain file copy, which silently loses rows that are still in the WAL.

---

## 10. Cross-links

- **`Constellation.md` §13.16.2c** — the journal (storage, seeding, deletion, retention) and `HistoryQuery` (filters, scope, redaction, budgets, result shape). The index serves this query; it does not change its contract.
- **`Constellation.md` §13.16.3** — `CloseChannel` / `DeleteChannelHistory`, whose deletes §9.1 extends to the index.
- **`Constellation.md` §13.38** — declared index state versus the running path; §5.4 is its application.
- **`Constellation.md` §13.39** — the general declared/effective pairing norm.
- **`constellation/history-store.eux`** — the component contract (state, ports, index path machine, hazards).
- **`reference/runtime/history-query.cjs`** — the scan engine and the final judgment (`visibleTo`, `redactDeep`) for every result.

---

## 11. Open questions

1. **Catch-up trigger** — timer, append-driven, or both; and the debounce. Affects scan share only (§4.4).
2. **Redaction coverage** — the index can only be as safe as the redaction rules it applies. Broadening those rules (more credential shapes) is a separate change; each broadening bumps `redaction_version` and rebuilds the index.
3. **Metadata-only deployments** — whether to standardize a `fts:false` marker in the published state, or leave it to `reason`.
4. **Enable threshold** — §6.1 names the shape of a trigger, not its numbers. Numbers should come from measured journal growth.

---

## Changelog

- **v0.2 (2026-12-12)**: journal-canonical revision. The journal (§13.16.2c) is the only canonical record; SQLite becomes an optional, derived, delete-and-rebuild index that tails the journal. Removed: the three-mode chain, dual-write, the reconcile gate and its auto-revert, the database-primary mode and its byte-identical export, the `better-sqlite3` fallback, the `--experimental-sqlite` flag probe, and refuse-to-start. Added: feature probe, catch-up watermarks with size + boundary-hash identity (head and tail window) and mandatory invalidation by in-place rewrite tools, the candidate-superset rule (columns and full-text body computed by the engine's own functions; inexact filters not narrowed), re-read and re-judge of every candidate, scan fill for lag, short-query fallback, declared/effective publication, schema aligned to stored events with one row per journal line enforced, deletion rules covering free pages, full-text segments and a checked WAL checkpoint, single-writer, local-disk and backup rules; every MUST in the document is normative. Section numbers kept by topic; see the section map in the release notes.
- **v0.1 (2026-05-31)**: initial publication — three-mode migration guide (superseded by v0.2).
