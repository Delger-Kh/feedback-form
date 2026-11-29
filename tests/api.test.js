// End-to-end API tests for the 5 cases in the assignment.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { setupEnv, makeApp, getToken, validFields, submit, FILES } from './helpers.js';

setupEnv();
let app, db;
before(async () => ({ app, db } = await makeApp()));

const agent = () => request.agent(app);

test('happy path: valid submission is saved with a reference id', async () => {
  const a = agent();
  const res = await submit(a, { fields: validFields(), token: await getToken(a) });
  assert.equal(res.status, 201);
  assert.match(res.body.id, /^FB-\d{8}-[2-9A-Z]{6}$/);
});

// ---------- Case 1: double click / repeated request ----------

test('case 1: two identical requests at the same time -> one row', async () => {
  const a = agent();
  const token = await getToken(a);
  const fields = validFields();
  const key = crypto.randomUUID();
  const before = db.count();
  const [r1, r2] = await Promise.all([
    submit(a, { fields, token, key, files: [{ buffer: FILES.png, name: 'a.png' }] }),
    submit(a, { fields, token, key, files: [{ buffer: FILES.png, name: 'a.png' }] }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 201]);
  assert.equal(r1.body.id, r2.body.id);
  assert.equal(db.count(), before + 1);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM files f JOIN submissions s ON s.id = f.submission_id WHERE s.public_id = ?').get(r1.body.id).n, 1);
});

test('case 1: replay with the same key later -> same result, not saved again', async () => {
  const a = agent();
  const token = await getToken(a);
  const fields = validFields();
  const key = crypto.randomUUID();
  const r1 = await submit(a, { fields, token, key });
  const count = db.count();
  const r2 = await submit(a, { fields, token, key });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.duplicate, true);
  assert.equal(r2.body.id, r1.body.id);
  assert.equal(db.count(), count);
});

test('case 1: same content re-sent with a new key and token (page refresh) -> duplicate', async () => {
  const a = agent();
  const fields = validFields();
  const r1 = await submit(a, { fields, token: await getToken(a) });
  const r2 = await submit(a, { fields, token: await getToken(a) });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.duplicate, true);
  assert.equal(r2.body.id, r1.body.id);
});

test('case 1: same key with different content -> 409', async () => {
  const a = agent();
  const token = await getToken(a);
  const key = crypto.randomUUID();
  await submit(a, { fields: validFields(), token, key });
  const r = await submit(a, { fields: validFields(), token, key });
  assert.equal(r.status, 409);
});

test('case 1: missing Idempotency-Key -> 400', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), headers: { 'Idempotency-Key': null } });
  assert.equal(r.status, 400);
});

// ---------- Case 2: script without a browser ----------

test('case 2: direct POST with no token and no cookie -> 403', async () => {
  const before = db.count();
  const r = await request(app).post('/api/feedback')
    .set('X-Requested-With', 'feedback-form').set('Idempotency-Key', crypto.randomUUID())
    .field(validFields());
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'VERIFICATION_FAILED');
  assert.equal(db.count(), before);
});

test('case 2: plain JSON body -> 403', async () => {
  const r = await request(app).post('/api/feedback').send(validFields());
  assert.equal(r.status, 403);
});

test('case 2: valid token used without its session cookie -> 403', async () => {
  const a = agent();
  const token = await getToken(a);
  const r = await submit(request(app), { fields: validFields(), token });
  assert.equal(r.status, 403);
});

test('case 2: missing client header -> 403', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), headers: { 'X-Requested-With': null } });
  assert.equal(r.status, 403);
});

test('case 2: cross-site request (Sec-Fetch-Site) -> 403', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(r.status, 403);
});

test('case 2: forged token signature -> 403', async () => {
  const a = agent();
  const token = await getToken(a);
  token.token = token.token.slice(0, -4) + 'AAAA';
  const r = await submit(a, { fields: validFields(), token });
  assert.equal(r.status, 403);
});

test('case 2: wrong proof-of-work -> 403', async () => {
  const a = agent();
  const token = await getToken(a);
  token.pow = 'abc';
  const r = await submit(a, { fields: validFields(), token });
  assert.equal(r.status, 403);
});

test('case 2: one token cannot be reused for a second, different submission', async () => {
  const a = agent();
  const token = await getToken(a);
  assert.equal((await submit(a, { fields: validFields(), token })).status, 201);
  const r = await submit(a, { fields: validFields(), token });
  assert.equal(r.status, 403);
});

// ---------- Case 3: script that fills every field ----------

test('case 3: honeypot filled -> 403, nothing saved', async () => {
  const a = agent();
  const before = db.count();
  const r = await submit(a, { fields: validFields({ website: 'https://spam.example' }), token: await getToken(a) });
  assert.equal(r.status, 403);
  assert.equal(db.count(), before);
});

test('case 3: submitted faster than a human could (100 ms) -> 403', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a, { ageMs: 100 }) });
  assert.equal(r.status, 403);
});

test('case 3: expired token -> 401 TOKEN_EXPIRED (client fetches a new one)', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a, { ageMs: 2 * 60 * 60 * 1000 }) });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'TOKEN_EXPIRED');
});

// ---------- Case 5: bad files ----------

test('case 5: .exe renamed to .jpg -> 422', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files: [{ buffer: FILES.exe, name: 'photo.jpg' }] });
  assert.equal(r.status, 422);
  assert.ok(r.body.errors.files);
});

test('case 5: 8 MB file -> 413', async () => {
  const a = agent();
  const big = Buffer.concat([FILES.jpg, Buffer.alloc(8 * 1024 * 1024)]);
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files: [{ buffer: big, name: 'big.jpg' }] });
  assert.equal(r.status, 413);
});

test('case 5: 4 files -> 400', async () => {
  const a = agent();
  const files = [1, 2, 3, 4].map((i) => ({ buffer: FILES.png, name: `${i}.png` }));
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files });
  assert.equal(r.status, 400);
});

test('case 5: disallowed extension (.txt) -> 422', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files: [{ buffer: Buffer.from('hello'), name: 'a.txt' }] });
  assert.equal(r.status, 422);
});

test('case 5: 3 valid files (jpg, png, pdf) are stored safely', async () => {
  const a = agent();
  const files = [
    { buffer: FILES.jpg, name: 'Зураг 1.jpg' },
    { buffer: FILES.png, name: '../../evil.png' },
    { buffer: FILES.pdf, name: 'баримт.pdf' },
  ];
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files });
  assert.equal(r.status, 201);
  const rows = db.raw.prepare('SELECT f.* FROM files f JOIN submissions s ON s.id = f.submission_id WHERE s.public_id = ?').all(r.body.id);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((x) => x.original_name), ['Зураг 1.jpg', 'evil.png', 'баримт.pdf']);
  for (const row of rows) {
    assert.match(row.stored_name, /^\d{4}-\d{2}\/[0-9a-f-]{36}\.(jpg|png|pdf)$/); // random name, no user input
    assert.ok(fs.existsSync(path.join(process.env.UPLOAD_DIR, row.stored_name)));
  }
});

// ---------- Field validation on the server ----------

test('server rejects invalid fields even if the browser is bypassed', async () => {
  const cases = [
    { message: 'Hello this is latin' }, { name: 'а'.repeat(101) }, { email: 'bad@' },
    { phone: '123' }, { topic: 'spam' }, { consent: '' },
  ];
  for (const over of cases) {
    const a = agent();
    const r = await submit(a, { fields: validFields(over), token: await getToken(a) });
    assert.equal(r.status, 422, JSON.stringify(over));
    assert.ok(Object.keys(r.body.errors).length >= 1);
  }
});

// ---------- Admin search + headers ----------

test('admin: search by reference id, update status, filter by status', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a) });
  const auth = ['Authorization', 'Bearer admin-test-token'];
  const byRef = await request(app).get('/api/admin/feedback').query({ q: r.body.id.toLowerCase() }).set(...auth);
  assert.equal(byRef.body.total, 1);
  assert.equal(byRef.body.items[0].public_id, r.body.id);

  const patch = await request(app).patch(`/api/admin/feedback/${r.body.id}`).set(...auth).send({ status: 'closed' });
  assert.equal(patch.status, 200);
  assert.equal((await request(app).patch(`/api/admin/feedback/${r.body.id}`).set(...auth).send({ status: 'hacked' })).status, 400);
  assert.equal((await request(app).patch('/api/admin/feedback/FB-00000000-XXXXXX').set(...auth).send({ status: 'closed' })).status, 404);
  assert.equal((await request(app).patch(`/api/admin/feedback/${r.body.id}`).send({ status: 'new' })).status, 401);

  const closed = await request(app).get('/api/admin/feedback').query({ status: 'closed' }).set(...auth);
  assert.ok(closed.body.items.some((x) => x.public_id === r.body.id));
});

test('admin: file download is forced as attachment', async () => {
  const a = agent();
  const r = await submit(a, { fields: validFields(), token: await getToken(a), files: [{ buffer: FILES.pdf, name: 'баримт.pdf' }] });
  const list = await request(app).get('/api/admin/feedback').query({ q: r.body.id }).set('Authorization', 'Bearer admin-test-token');
  const fileId = list.body.items[0].files[0].id;
  const dl = await request(app).get(`/api/admin/files/${fileId}`).set('Authorization', 'Bearer admin-test-token');
  assert.equal(dl.status, 200);
  assert.match(dl.headers['content-disposition'], /^attachment/);
  assert.equal(dl.headers['content-type'], 'application/pdf');
  assert.equal((await request(app).get(`/api/admin/files/${fileId}`)).status, 401);
});

test('admin search: requires token, finds by Cyrillic word prefix and filters', async () => {
  const a = agent();
  await submit(a, { fields: validFields({ topic: 'complaint', message: 'Төлбөрийн системд алдаа гарч байна.' }), token: await getToken(a) });
  assert.equal((await request(app).get('/api/admin/feedback')).status, 401);
  const r = await request(app).get('/api/admin/feedback').query({ q: 'төлбөр', topic: 'complaint' })
    .set('Authorization', 'Bearer admin-test-token');
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 1);
  assert.match(r.body.items[0].message, /Төлбөр/);
});

test('security headers are set', async () => {
  const r = await request(app).get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['x-powered-by'], undefined);
});
