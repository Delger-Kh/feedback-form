// Real-browser end-to-end test (optional, `npm run test:e2e`).
// Uses the Google Chrome already installed on the machine via playwright-core,
// so nothing big is downloaded. Skips itself if Chrome isn't found.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setupEnv, makeApp, FILES } from '../helpers.js';

const tmp = setupEnv({ MIN_FILL_MS: '1500', POW_BITS: '12' });

let chromium;
try { ({ chromium } = await import('playwright-core')); } catch { /* not installed */ }

// Set up before the tests are declared, so `skip` knows whether Chrome started
const { app, db } = await makeApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://localhost:${server.address().port}`;
let browser = null;
{
  if (chromium) {
    try {
      // --no-sandbox is only needed when running as root (Docker/CI)
      const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
      browser = await chromium.launch({ channel: 'chrome', headless: true, args });
    } catch (e) {
      console.log('Chrome launch failed:', e.message.split('\n')[0]);
    }
  }
}
after(async () => { await browser?.close(); server?.close(); });

const skip = () => (!browser ? 'Google Chrome not found — skipped' : false);

// Write real files to disk for the file input
const png = path.join(tmp, 'photo.png');
const fakeJpg = path.join(tmp, 'virus.jpg');
fs.writeFileSync(png, FILES.png);
fs.writeFileSync(fakeJpg, FILES.exe);

test('fills the form like a user, double-clicks submit -> exactly one submission', { skip: skip() }, async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);

  // Empty submit shows errors and does not send anything
  await page.click('#submit');
  assert.match(await page.textContent('#name-error'), /Нэрээ/);
  assert.equal(db.count(), 0);

  await page.check('input[value="complaint"]', { force: true });
  await page.fill('#name', 'Хорлоо Дэлгэр');
  await page.fill('#email', 'degi@example.mn');
  await page.fill('#phone', '9911 2233');

  // Latin text -> helper appears -> converts to Cyrillic
  await page.fill('#message', 'sain baina uu');
  assert.equal(await page.isVisible('#translit'), true);
  await page.click('#translit-btn');
  assert.match(await page.inputValue('#message'), /^[^A-Za-z]+$/);
  await page.fill('#message', 'Сайн байна уу, захиалга удаж байна. Зураг хавсаргав.');

  // Renamed .exe is rejected in the browser before any upload; the real PNG is accepted
  await page.setInputFiles('#files', [png, fakeJpg]);
  await page.waitForFunction(() => document.querySelector('#files-error').textContent !== ''); // bytes are read async
  assert.match(await page.textContent('#files-error'), /virus\.jpg/);
  assert.equal(await page.locator('#file-list li').count(), 1);

  await page.check('#consent');
  await page.dblclick('#submit');
  await page.waitForSelector('#success:not([hidden])', { timeout: 15_000 });

  assert.match(await page.textContent('#ref-id'), /^FB-\d{8}-[2-9A-Z]{6}$/);
  assert.equal(db.count(), 1, 'double-click saved exactly one row');
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM files').get().n, 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test('admin page: login, search, see the submission', { skip: skip() }, async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/admin.html`);
  await page.fill('#admin-token', 'wrong');
  await page.click('#login-form button');
  await page.waitForFunction(() => document.querySelector('#login-error').textContent !== '');
  await page.fill('#admin-token', 'admin-test-token');
  await page.click('#login-form button');
  await page.waitForSelector('#panel:not([hidden])');
  await page.waitForFunction(() => /Нийт/.test(document.querySelector('#result-info').textContent)); // initial list loaded
  await page.fill('#q', 'захиалга');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('q=')), // wait for THIS search, not the initial one
    page.click('#filters button[type=submit]'),
  ]);
  await page.waitForFunction(() => /Нийт/.test(document.querySelector('#result-info').textContent));
  assert.match(await page.textContent('.result .r-msg'), /захиалга/);
  assert.match(await page.textContent('#result-info'), /Нийт 1/);
  await page.close();
});
