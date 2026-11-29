// Case 4: 20 requests from one source in 10 seconds.
// Separate file = separate process, so it uses the real default limit (5 per minute).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setupEnv, makeApp, getToken, validFields, submit } from './helpers.js';

setupEnv({ RATE_LIMIT_MAX: '5', RATE_LIMIT_WINDOW_MS: '60000' });

test('case 4: 20 requests in a burst -> only 5 processed, 15 get 429 with Retry-After', async () => {
  const { app, db } = await makeApp();
  const a = request.agent(app);
  const started = Date.now();
  const results = [];
  for (let i = 0; i < 20; i++) {
    results.push(await submit(a, { fields: validFields(), token: await getToken(a) }));
  }
  assert.ok(Date.now() - started < 10_000, 'burst finished within 10 seconds');
  const limited = results.filter((r) => r.status === 429);
  assert.equal(limited.length, 15);
  assert.equal(results.slice(0, 5).every((r) => r.status === 201), true);
  assert.equal(db.count(), 5);
  assert.ok(Number(limited[0].headers['retry-after']) > 0);
  assert.equal(limited[0].body.code, 'RATE_LIMITED');
});
