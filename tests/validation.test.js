// Unit tests for the shared rules (same file the browser uses)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSubmission, parsePhone, detectFileType, checkFileMeta } from '../public/js/rules.js';

const ok = {
  name: 'Хорлоо Дэлгэр', email: 'Degi@Example.MN', phoneCountry: 'MN', phone: '9911-2233',
  topic: 'question', message: 'Сайн байна уу, 2 асуулт байна!', consent: 'on',
};

test('valid input is accepted and normalized', () => {
  const r = validateSubmission(ok);
  assert.equal(r.ok, true);
  assert.equal(r.data.email, 'degi@example.mn');
  assert.equal(r.data.phone, '+97699112233');
});

test('name: required, max 100, letters only', () => {
  assert.ok(validateSubmission({ ...ok, name: '' }).errors.name);
  assert.ok(validateSubmission({ ...ok, name: 'а'.repeat(101) }).errors.name);
  assert.equal(validateSubmission({ ...ok, name: 'а'.repeat(100) }).ok, true);
  assert.ok(validateSubmission({ ...ok, name: '<script>' }).errors.name);
});

test('email format', () => {
  for (const bad of ['a@b', 'a..b@x.mn', '.a@x.mn', 'a@-x.mn', 'no-at.mn', 'a b@x.mn']) {
    assert.ok(validateSubmission({ ...ok, email: bad }).errors.email, bad);
  }
});

test('topic must be one of three', () => {
  assert.ok(validateSubmission({ ...ok, topic: 'other' }).errors.topic);
  assert.ok(validateSubmission({ ...ok, topic: '__proto__' }).errors.topic);
});

test('message: 10–2000 chars, Cyrillic letters only', () => {
  assert.ok(validateSubmission({ ...ok, message: 'Богино' }).errors.message);
  assert.ok(validateSubmission({ ...ok, message: 'Hello world text' }).errors.message);
  assert.ok(validateSubmission({ ...ok, message: 'Сайн уу 😀 найзаа' }).errors.message);
  assert.ok(validateSubmission({ ...ok, message: '1234567890!!' }).errors.message);
  assert.equal(validateSubmission({ ...ok, message: 'а'.repeat(2000) }).ok, true);
  assert.ok(validateSubmission({ ...ok, message: 'а'.repeat(2001) }).errors.message);
  // \r\n counts as one character, like in the browser
  assert.equal(validateSubmission({ ...ok, message: 'а'.repeat(1000) + '\r\n' + 'б'.repeat(999) }).ok, true);
});

test('consent is required', () => {
  assert.ok(validateSubmission({ ...ok, consent: '' }).errors.consent);
});

test('phone: optional, country rules, E.164 output', () => {
  assert.deepEqual(parsePhone('MN', ''), { ok: true, phone: null, country: null });
  assert.equal(parsePhone('MN', '+976 9911 2233').phone, '+97699112233');
  assert.equal(parsePhone('KR', '010-1234-5678').phone, '+821012345678');
  assert.equal(parsePhone('OTHER', '+39 06 1234 5678').phone, '+390612345678');
  assert.equal(parsePhone('MN', '123').ok, false);
  assert.equal(parsePhone('MN', '+86 13812345678').ok, false);
  assert.equal(parsePhone('OTHER', '0612345').ok, false);
  assert.equal(parsePhone('MN', '9911abcd').ok, false);
});

test('file type is detected from bytes, not name', () => {
  assert.equal(detectFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(detectFileType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(detectFileType(Buffer.from('RIFF\0\0\0\0WEBP')), 'image/webp');
  assert.equal(detectFileType(Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(detectFileType(Buffer.from('MZ\x90\x00')), null); // Windows .exe
  assert.equal(detectFileType(Buffer.from('<?php')), null);
});

test('file meta: count, size, extension', () => {
  assert.ok(checkFileMeta([1, 2, 3, 4].map((i) => ({ name: `${i}.png`, size: 10 }))));
  assert.ok(checkFileMeta([{ name: 'a.jpg', size: 8 * 1024 * 1024 }]));
  assert.ok(checkFileMeta([{ name: 'a.exe', size: 10 }]));
  assert.ok(checkFileMeta([{ name: 'a.png', size: 0 }]));
  assert.equal(checkFileMeta([{ name: 'a.PDF', size: 5 * 1024 * 1024 }]), null);
});
