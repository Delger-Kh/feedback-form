// Test helpers: build an app on a temp DB/upload dir and make "real browser-like" submissions.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Must run before src/config.js is imported, so each test file calls setupEnv() first
export function setupEnv(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-test-'));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TOKEN_SECRET: 'test-secret-'.padEnd(40, 'x'),
    UPLOAD_DIR: path.join(tmp, 'uploads'),
    DB_PATH: ':memory:',
    MIN_FILL_MS: '3000',
    POW_BITS: '8',
    RATE_LIMIT_MAX: '1000',
    EMAIL_LIMIT_PER_HOUR: '1000',
    ADMIN_TOKEN: 'admin-test-token',
    ...overrides,
  });
  return tmp;
}

export async function makeApp() {
  const [{ createApp }, { createDb }] = await Promise.all([import('../src/app.js'), import('../src/db.js')]);
  const db = createDb(':memory:');
  return { app: createApp(db), db };
}

export function solvePow(nonce, bits) {
  const { leadingZeroBits } = globalThis.__ft;
  for (let n = 0; ; n++) {
    if (leadingZeroBits(crypto.createHash('sha256').update(`${nonce}:${n}`).digest()) >= bits) return n;
  }
}

// Gets a session cookie + a token that looks "issued 5 seconds ago" (a human-speed fill)
export async function getToken(agent, { ageMs = 5000 } = {}) {
  const ft = (globalThis.__ft ||= await import('../src/security/formToken.js'));
  const res = await agent.get('/api/form-token').expect(200);
  const sid = /ff_sid=([a-f0-9]+)/.exec(res.headers['set-cookie']?.join(';') || '')?.[1] || agent.__sid;
  agent.__sid = sid;
  const { token, nonce } = ft.issueToken(sid, Date.now() - ageMs);
  return { token, nonce, pow: solvePow(nonce, Number(process.env.POW_BITS)) };
}

export const validFields = (over = {}) => ({
  name: 'Хорлоо Дэлгэр',
  email: `user${crypto.randomInt(1e9)}@example.mn`,
  phoneCountry: 'MN',
  phone: '99112233',
  topic: 'question',
  message: 'Сайн байна уу, энэ бол туршилтын санал юм.',
  consent: 'on',
  website: '',
  ...over,
});

// Tiny valid file headers (magic bytes) + padding
export const FILES = {
  png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]),
  jpg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]),
  pdf: Buffer.from('%PDF-1.7\n' + 'x'.repeat(100)),
  exe: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]),
};

// Builds a multipart POST exactly like the browser would
export function submit(agent, { fields, files = [], token, key = crypto.randomUUID(), headers = {} }) {
  let req = agent.post('/api/feedback')
    .set('X-Requested-With', 'feedback-form')
    .set('Idempotency-Key', key);
  for (const [h, v] of Object.entries(headers)) req = v === null ? req.unset(h) : req.set(h, v);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  if (token) req = req.field('formToken', token.token).field('pow', String(token.pow));
  for (const f of files) req = req.attach('files', f.buffer, f.name);
  return req;
}
