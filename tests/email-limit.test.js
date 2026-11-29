// Case 4 (variant): spammer rotates IPs but reuses an email -> per-email limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setupEnv, makeApp, getToken, validFields, submit } from './helpers.js';

setupEnv({ EMAIL_LIMIT_PER_HOUR: '3' });

test('same email more than 3 times in an hour -> 429', async () => {
  const { app } = await makeApp();
  const statuses = [];
  for (let i = 0; i < 4; i++) {
    const a = request.agent(app);
    const msg = `Ижил имэйлээс ирсэн ${i + 1}-р зурвас байна.`;
    statuses.push((await submit(a, { fields: validFields({ email: 'spam@example.mn', message: msg }), token: await getToken(a) })).status);
  }
  assert.deepEqual(statuses, [201, 201, 201, 429]);
});
