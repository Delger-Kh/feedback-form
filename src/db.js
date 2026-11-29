import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS submissions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id        TEXT    NOT NULL UNIQUE,              -- shown to user, e.g. FB-20261129-7K3Q
  idempotency_key  TEXT    NOT NULL UNIQUE,              -- case 1: same key => same row
  token_nonce      TEXT    NOT NULL UNIQUE,              -- one form token = one submission (no token reuse)
  content_hash     TEXT    NOT NULL,                     -- case 1: same content => duplicate
  name             TEXT    NOT NULL,
  email            TEXT    NOT NULL,                     -- stored lowercase
  phone_country    TEXT,                                 -- ISO code, e.g. MN
  phone            TEXT,                                 -- E.164, e.g. +97699112233
  topic            TEXT    NOT NULL CHECK (topic IN ('question','suggestion','complaint')),
  message          TEXT    NOT NULL,
  consent_at       TEXT    NOT NULL,                     -- when privacy policy was accepted
  ip_hash          TEXT    NOT NULL,                     -- HMAC of IP, not the raw IP (privacy)
  user_agent       TEXT,
  status           TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','closed')),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS files (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id  INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  stored_name    TEXT    NOT NULL UNIQUE,   -- random name on disk, never the user's name
  original_name  TEXT    NOT NULL,          -- sanitized, for display only
  mime           TEXT    NOT NULL,          -- detected from magic bytes, not from the client
  size           INTEGER NOT NULL,
  sha256         TEXT    NOT NULL
);

-- Indexes for the queries we actually run
CREATE INDEX IF NOT EXISTS idx_sub_created      ON submissions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_email        ON submissions(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_topic        ON submissions(topic, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_hash         ON submissions(content_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_files_submission ON files(submission_id);

-- Full-text search over name + message (Cyrillic works with unicode61)
CREATE VIRTUAL TABLE IF NOT EXISTS submissions_fts USING fts5(
  name, message,
  content='submissions', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS sub_ai AFTER INSERT ON submissions BEGIN
  INSERT INTO submissions_fts(rowid, name, message) VALUES (new.id, new.name, new.message);
END;
CREATE TRIGGER IF NOT EXISTS sub_ad AFTER DELETE ON submissions BEGIN
  INSERT INTO submissions_fts(submissions_fts, rowid, name, message) VALUES ('delete', old.id, old.name, old.message);
END;
CREATE TRIGGER IF NOT EXISTS sub_au AFTER UPDATE ON submissions BEGIN
  INSERT INTO submissions_fts(submissions_fts, rowid, name, message) VALUES ('delete', old.id, old.name, old.message);
  INSERT INTO submissions_fts(rowid, name, message) VALUES (new.id, new.name, new.message);
END;
`;

export function createDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');   // readers don't block the writer
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');  // wait instead of failing under concurrent writes
  db.exec(SCHEMA);

  // Prepared once, reused: faster and immune to SQL injection
  const stmt = {
    insertSub: db.prepare(`
      INSERT INTO submissions (public_id, idempotency_key, token_nonce, content_hash, name, email,
        phone_country, phone, topic, message, consent_at, ip_hash, user_agent)
      VALUES (@public_id, @idempotency_key, @token_nonce, @content_hash, @name, @email,
        @phone_country, @phone, @topic, @message, @consent_at, @ip_hash, @user_agent)`),
    insertFile: db.prepare(`
      INSERT INTO files (submission_id, stored_name, original_name, mime, size, sha256)
      VALUES (@submission_id, @stored_name, @original_name, @mime, @size, @sha256)`),
    byKey: db.prepare(`SELECT * FROM submissions WHERE idempotency_key = ?`),
    recentByHash: db.prepare(`
      SELECT * FROM submissions WHERE content_hash = ? AND created_at >= ?
      ORDER BY created_at DESC LIMIT 1`),
    filesOf: db.prepare(`SELECT id, original_name, mime, size FROM files WHERE submission_id = ?`),
    count: db.prepare(`SELECT COUNT(*) AS n FROM submissions`),
    countByEmailSince: db.prepare(`SELECT COUNT(*) AS n FROM submissions WHERE email = ? AND created_at >= ?`),
    byNonce: db.prepare(`SELECT 1 FROM submissions WHERE token_nonce = ?`),
    setStatus: db.prepare(`UPDATE submissions SET status = ? WHERE public_id = ?`),
  };

  // Submission + its files are saved atomically: all or nothing
  const insertSubmission = db.transaction((sub, files) => {
    const { lastInsertRowid } = stmt.insertSub.run(sub);
    for (const f of files) stmt.insertFile.run({ ...f, submission_id: lastInsertRowid });
    return lastInsertRowid;
  });

  // Turn user text into a safe FTS query: each word quoted + prefix match.
  // Prevents FTS syntax errors/injection like `"` or `NEAR(`.
  const toFtsQuery = (q) =>
    q.trim().split(/\s+/).filter(Boolean).slice(0, 10)
      .map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');

  function search({ q, topic, status, email, from, to, limit = 50, offset = 0 } = {}) {
    const where = [];
    const params = {};
    const ref = typeof q === 'string' && /^FB-\d{8}-[A-Z0-9]{6}$/i.test(q.trim()) ? q.trim().toUpperCase() : null;
    if (ref)    { where.push('s.public_id = @ref'); params.ref = ref; }   // paste a reference id -> exact match
    else if (q && toFtsQuery(q)) { where.push('s.id IN (SELECT rowid FROM submissions_fts WHERE submissions_fts MATCH @q)'); params.q = toFtsQuery(q); }
    if (topic)  { where.push('s.topic = @topic');   params.topic = topic; }
    if (status) { where.push('s.status = @status'); params.status = status; }
    if (email)  { where.push('s.email = @email');   params.email = email.toLowerCase(); }
    if (from)   { where.push('s.created_at >= @from'); params.from = from; }
    if (to)     { where.push('s.created_at <= @to');   params.to = to; }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM submissions s ${whereSql}`).get(params).n;
    params.limit = Math.min(Number(limit) || 50, 200);
    params.offset = Math.max(Number(offset) || 0, 0);
    const sql = `
      SELECT s.id, s.public_id, s.name, s.email, s.phone, s.topic, s.message, s.status, s.created_at,
             (SELECT COUNT(*) FROM files f WHERE f.submission_id = s.id) AS file_count
      FROM submissions s
      ${whereSql}
      ORDER BY s.created_at DESC LIMIT @limit OFFSET @offset`;
    return { total, items: db.prepare(sql).all(params) };
  }

  return {
    raw: db,
    insertSubmission,
    findByIdempotencyKey: (key) => stmt.byKey.get(key),
    findRecentByHash: (hash, sinceIso) => stmt.recentByHash.get(hash, sinceIso),
    filesOf: (id) => stmt.filesOf.all(id),
    count: () => stmt.count.get().n,
    countByEmailSince: (email, sinceIso) => stmt.countByEmailSince.get(email, sinceIso).n,
    isNonceUsed: (nonce) => !!stmt.byNonce.get(nonce),
    setStatus: (publicId, status) => stmt.setStatus.run(status, publicId).changes === 1,
    search,
    close: () => db.close(),
  };
}
