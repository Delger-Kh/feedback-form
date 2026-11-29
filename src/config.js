import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

// Fail fast: never run production with a weak or default secret
if (isProd && (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 32)) {
  throw new Error('TOKEN_SECRET must be set (32+ chars) when NODE_ENV=production');
}

// Number('') === 0 and `0 || def` would silently drop an intentional 0,
// so only fall back to the default when the variable is really missing.
const num = (v, def) => (v === undefined || v === '' ? def : Number(v));

export const config = {
  isProd,
  port: num(env.PORT, 3000),
  trustProxy: env.TRUST_PROXY === 'true',
  // Dev fallback: random secret per start (old tokens die on restart — fine in dev)
  tokenSecret: env.TOKEN_SECRET || crypto.randomBytes(32).toString('hex'),
  uploadDir: path.resolve(env.UPLOAD_DIR || './uploads'),
  dbPath: path.resolve(env.DB_PATH || './data/feedback.db'),
  minFillMs: num(env.MIN_FILL_MS, 3000),
  // Proof-of-work difficulty: leading zero bits of sha256 (14 ≈ 16k hashes, well under 1s in a browser)
  powBits: num(env.POW_BITS, 14),
  tokenTtlMs: num(env.TOKEN_TTL_MS, 60 * 60 * 1000),
  rateLimit: {
    windowMs: num(env.RATE_LIMIT_WINDOW_MS, 60_000),
    max: num(env.RATE_LIMIT_MAX, 5),
  },
  emailLimitPerHour: num(env.EMAIL_LIMIT_PER_HOUR, 5),
  // Same content resubmitted within this window is treated as a duplicate
  duplicateWindowMs: num(env.DUPLICATE_WINDOW_MS, 10 * 60 * 1000),
  // Bearer token for the admin search API. Empty = admin API disabled.
  adminToken: env.ADMIN_TOKEN || '',
  // Fixed by the assignment, so not configurable
  files: {
    maxCount: 3,
    maxSize: 5 * 1024 * 1024, // 5 MB
  },
};
