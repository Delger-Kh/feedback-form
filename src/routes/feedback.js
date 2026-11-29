import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { validateSubmission, checkFileMeta, detectFileType, FILE_TYPES, LIMITS } from '../../public/js/rules.js';
import { checkBot, HONEYPOT_FIELD } from '../security/botCheck.js';
import { issueToken, newSessionId, SID_COOKIE } from '../security/formToken.js';
import { submitLimiter, tokenLimiter } from '../security/rateLimit.js';
import { hashIp } from '../security/ipHash.js';

// Files are kept in memory (max 3 × 5 MB) so we can inspect the bytes BEFORE anything
// touches the disk. multer enforces the limits while streaming: an 8 MB file is cut off
// at 5 MB, a 4th file aborts the request — the server never buffers more than it allows.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LIMITS.files.maxSize,
    files: LIMITS.files.max,
    fields: 20,
    fieldSize: 16 * 1024, // no text field needs more than 16 KB
    parts: 30,
  },
}).array('files', LIMITS.files.max);

const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: 'Файл бүр 5 MB-аас ихгүй байх ёстой',
  LIMIT_FILE_COUNT: `Хамгийн ихдээ ${LIMITS.files.max} файл хавсаргана`,
  LIMIT_UNEXPECTED_FILE: `Хамгийн ихдээ ${LIMITS.files.max} файл хавсаргана`,
};

function parseUpload(req, res, next) {
  upload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        ok: false, code: 'INVALID_INPUT',
        errors: { files: MULTER_MESSAGES[err.code] || 'Хүсэлтийн хэмжээ хэтэрсэн байна' },
      });
    }
    next(err);
  });
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Readable, unguessable reference: FB-20261129-7K3QXM (no 0/O/1/I to avoid confusion)
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newPublicId() {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = [...crypto.randomBytes(6)].map((b) => ALPHABET[b % 32]).join('');
  return `FB-${d}-${rand}`;
}

// multer/busboy decode non-ASCII filenames as latin1 -> "Ð¡Ð°Ð½Ð°Ð».pdf".
// Re-decode as UTF-8 so Cyrillic filenames survive, then strip anything dangerous.
function cleanFilename(name) {
  let n = String(name || 'file');
  const utf8 = Buffer.from(n, 'latin1').toString('utf8');
  if (!utf8.includes('�')) n = utf8;
  n = path.basename(n.replace(/\\/g, '/'))                 // no "../../etc/passwd"
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')       // control + reserved chars
    .slice(-150);
  return n || 'file';
}

const verificationFailed = (res, reason) => {
  const expired = reason === 'EXPIRED';
  return res.status(expired ? 401 : 403).json({
    ok: false,
    code: expired ? 'TOKEN_EXPIRED' : 'VERIFICATION_FAILED',
    message: expired
      ? 'Хуудас удаан нээлттэй байсан тул хугацаа дууссан. Дахин илгээнэ үү.'
      : 'Хамгаалалтын шалгалт амжилтгүй боллоо. Хуудсаа шинэчлээд дахин оролдоно уу.',
  });
};

const alreadySaved = (res, sub) =>
  res.status(200).json({
    ok: true, duplicate: true, id: sub.public_id,
    message: `Таны хүсэлт өмнө нь бүртгэгдсэн байна. Дугаар: ${sub.public_id}`,
  });

// Structured security log (one JSON line per event) — easy to grep or ship to a log service
const log = (event, req, extra = {}) =>
  process.env.NODE_ENV !== 'test' && console.warn(JSON.stringify({ t: new Date().toISOString(), event, ip: hashIp(req.ip), ...extra }));

export function feedbackRouter(db) {
  const router = express.Router();

  // ---- 1. Form token: called when the page loads ----
  router.get('/form-token', tokenLimiter, (req, res) => {
    let sid = req.cookies[SID_COOKIE];
    if (!sid || !/^[a-f0-9]{32}$/.test(sid)) {
      sid = newSessionId();
      res.cookie(SID_COOKIE, sid, {
        httpOnly: true,          // page JS can't read it -> XSS can't steal it
        sameSite: 'strict',      // never sent on cross-site requests -> CSRF protection
        secure: config.isProd,   // HTTPS only in production
        maxAge: 24 * 60 * 60 * 1000,
        path: '/api',
      });
    }
    const { token, nonce } = issueToken(sid);
    res.set('Cache-Control', 'no-store');
    res.json({ token, nonce, powBits: config.powBits, minFillMs: config.minFillMs });
  });

  // ---- 2. Submit ----
  // Order matters: cheap checks first, so spam is rejected before we spend CPU or disk on it.
  router.post('/feedback', submitLimiter, parseUpload, async (req, res, next) => {
    const written = [];
    try {
      const body = req.body || {};
      const files = req.files || [];

      // (a) Bot checks: header, honeypot, signed token, min fill time, proof-of-work
      const bot = checkBot(req, body);
      if (!bot.ok) {
        log('blocked', req, { reason: bot.reason });
        return verificationFailed(res, bot.reason);
      }

      // (b) Idempotency key: same key => return the first result, never save twice
      const key = req.get('idempotency-key') || '';
      if (!/^[A-Za-z0-9-]{16,64}$/.test(key)) {
        return res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: 'Idempotency-Key header шаардлагатай' });
      }

      // (c) Validate fields (same rules as the browser)
      const v = validateSubmission(body);
      const errors = { ...v.errors };
      const metaErr = checkFileMeta(files.map((f) => ({ name: cleanFilename(f.originalname), size: f.size })));
      if (metaErr) errors.files = metaErr;

      // (d) Real file type from magic bytes — the name and the browser's MIME are ignored
      const fileInfos = [];
      if (!errors.files) {
        for (const f of files) {
          const mime = detectFileType(f.buffer.subarray(0, 16));
          if (!mime) { errors.files = `"${cleanFilename(f.originalname)}" файлын агуулга JPG, PNG, WEBP, PDF биш байна`; break; }
          fileInfos.push({ f, mime, sha: sha256(f.buffer) });
        }
      }
      if (Object.keys(errors).length) {
        return res.status(422).json({ ok: false, code: 'INVALID_INPUT', errors });
      }

      const data = v.data;
      const contentHash = sha256(JSON.stringify([
        data.email, data.topic, data.name, data.message, fileInfos.map((x) => x.sha).sort(),
      ]));

      const existing = db.findByIdempotencyKey(key);
      if (existing) {
        if (existing.content_hash !== contentHash) {
          return res.status(409).json({ ok: false, code: 'KEY_REUSED', message: 'Энэ түлхүүрээр өөр агуулга илгээсэн байна' });
        }
        return alreadySaved(res, existing);
      }

      // (e) Same content re-sent recently with a new key (page refresh, back button)
      const since = (ms) => new Date(Date.now() - ms).toISOString();
      const dup = db.findRecentByHash(contentHash, since(config.duplicateWindowMs));
      if (dup) return alreadySaved(res, dup);

      // (f) One token = one submission
      if (db.isNonceUsed(bot.nonce)) return verificationFailed(res, 'TOKEN_USED');

      // (g) Per-email limit: works even when a spammer rotates IP addresses
      if (db.countByEmailSince(data.email, since(60 * 60 * 1000)) >= config.emailLimitPerHour) {
        log('email_limited', req);
        return res.status(429).json({
          ok: false, code: 'RATE_LIMITED', retryAfter: 3600,
          message: 'Энэ имэйлээс нэг цагт хэт олон хүсэлт ирлээ. Дараа дахин оролдоно уу.',
        });
      }

      // (h) Write files: random names, sharded by month, never executable, never overwrite
      const month = new Date().toISOString().slice(0, 7); // 2026-11
      const dir = path.join(config.uploadDir, month);
      await fs.mkdir(dir, { recursive: true });
      const fileRows = [];
      for (const { f, mime, sha } of fileInfos) {
        const storedName = `${month}/${crypto.randomUUID()}.${FILE_TYPES[mime][0]}`;
        const full = path.join(config.uploadDir, storedName);
        await fs.writeFile(full, f.buffer, { flag: 'wx', mode: 0o640 });
        written.push(full);
        fileRows.push({ stored_name: storedName, original_name: cleanFilename(f.originalname), mime, size: f.size, sha256: sha });
      }

      // (i) Save submission + files in one transaction
      const sub = {
        public_id: newPublicId(),
        idempotency_key: key,
        token_nonce: bot.nonce,
        content_hash: contentHash,
        ...data,
        consent_at: new Date().toISOString(),
        ip_hash: hashIp(req.ip),
        user_agent: (req.get('user-agent') || '').slice(0, 300),
      };
      try {
        db.insertSubmission(sub, fileRows);
      } catch (e) {
        // Two identical requests raced past the checks above: the UNIQUE index stopped
        // the second one. Clean up its files and answer with the first one's result.
        if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          await Promise.all(written.map((p) => fs.rm(p, { force: true })));
          const first = db.findByIdempotencyKey(key);
          if (first) return alreadySaved(res, first);
          return verificationFailed(res, 'TOKEN_USED');
        }
        throw e;
      }

      return res.status(201).json({
        ok: true, id: sub.public_id,
        message: `Таны хүсэлтийг хүлээн авлаа. Лавлах дугаар: ${sub.public_id}`,
      });
    } catch (err) {
      await Promise.all(written.map((p) => fs.rm(p, { force: true })));
      next(err);
    }
  });

  return router;
}

// Honeypot field name is exported for the frontend/tests
export { HONEYPOT_FIELD };
