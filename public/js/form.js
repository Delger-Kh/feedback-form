// Feedback form client.
// Validation rules come from rules.js — the exact same file the server uses.
import {
  LIMITS, COUNTRIES, validators, parsePhone, checkFileMeta, detectFileType,
  charLength, normalizeMessage,
} from './rules.js';

const $ = (sel, root = document) => root.querySelector(sel);
const form = $('#feedback-form');
const submitBtn = $('#submit');
const submitLabel = $('.submit-label', submitBtn);
const DRAFT_KEY = 'feedback-draft-v1';
const FIELDS = ['topic', 'name', 'email', 'phone', 'message', 'files', 'consent'];

const state = {
  token: null,          // { token, nonce, powBits, minFillMs }
  tokenAt: 0,           // when we received it (performance.now)
  pow: null,            // Promise<number> — solved in a Web Worker in the background
  idemKey: newKey(),    // one key per "submission attempt"; kept across retries
  files: [],            // { id, file, type, url }
  touched: new Set(),
  sending: false,
};

// ---------- helpers ----------

// crypto.randomUUID needs HTTPS; getRandomValues works everywhere
function newKey() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const formatSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const storage = {
  get() { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; } },
  set(v) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(v)); } catch { /* private mode etc. */ } },
  clear() { try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ } },
};

// ---------- form token + proof-of-work ----------

function solvePow(nonce, bits) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/js/pow-worker.js');
    worker.onmessage = (e) => { resolve(e.data); worker.terminate(); };
    worker.onerror = (e) => { reject(e); worker.terminate(); };
    worker.postMessage({ nonce, bits });
  });
}

async function loadToken() {
  const res = await fetch('/api/form-token', {
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'feedback-form' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`token ${res.status}`);
  state.token = await res.json();
  state.tokenAt = performance.now();
  state.pow = solvePow(state.token.nonce, state.token.powBits); // starts now, user won't notice
  state.pow.catch(() => {});
}

// ---------- reading + validating fields ----------

function values() {
  return {
    topic: form.elements.topic.value,
    name: form.elements.name.value,
    email: form.elements.email.value,
    phoneCountry: form.elements.phoneCountry.value,
    phone: form.elements.phone.value,
    message: form.elements.message.value,
    consent: form.elements.consent.checked,
  };
}

function errorFor(field, v = values()) {
  switch (field) {
    case 'phone': { const p = parsePhone(v.phoneCountry, v.phone); return p.ok ? null : p.error; }
    case 'files': return null; // files are validated when added
    default: return validators[field](v[field]);
  }
}

function showError(field, msg) {
  const wrap = form.querySelector(`[data-field="${field}"]`);
  wrap.classList.toggle('invalid', !!msg);
  $(`#${field}-error`).textContent = msg || '';
  const input = field === 'topic' ? null : form.elements[field] || $('#files');
  if (input && input.setAttribute) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
}

function check(field) {
  const msg = errorFor(field);
  showError(field, msg);
  return !msg;
}

// Validate on leaving a field; after that, re-validate live as the user fixes it.
// (Showing errors while someone is still typing their first letters is annoying.)
form.addEventListener('focusout', (e) => {
  const field = e.target.closest('[data-field]')?.dataset.field;
  if (!field || field === 'files' || field === 'topic') return;
  if (e.target.value === '' && !state.touched.has(field)) return;
  state.touched.add(field);
  check(field);
});
form.addEventListener('input', (e) => {
  const field = e.target.closest('[data-field]')?.dataset.field;
  if (field === 'message') updateMessageUi();
  if (field && state.touched.has(field)) check(field);
  if (field === 'topic' || field === 'consent') { state.touched.add(field); check(field); }
  if (field === 'phone' && e.target.id === 'phoneCountry') {
    $('#phone-hint').textContent = countrySelect.value === 'OTHER'
      ? 'Улсын кодтой нь бичнэ, жишээ нь +39 ...'
      : 'Улсын кодгүйгээр бичнэ. Зай, зураас байж болно.';
    if (state.touched.has('phone')) check('phone');
  }
  saveDraft();
  hideSummary();
});

// ---------- phone ----------

const countrySelect = $('#phoneCountry');
for (const c of COUNTRIES) {
  const opt = document.createElement('option');
  opt.value = c.code;
  // Closed select shows the short "MN +976"; the name is in the tooltip
  opt.textContent = c.dial ? `${c.code} +${c.dial}` : c.name;
  opt.title = c.name;
  countrySelect.append(opt);
}

// ---------- message: counter + Latin -> Cyrillic helper ----------

const MULTI = [['sh', 'ш'], ['ch', 'ч'], ['ts', 'ц'], ['kh', 'х'], ['zh', 'ж'], ['ya', 'я'], ['yu', 'ю'], ['yo', 'ё'], ['ye', 'е']];
const SINGLE = { a: 'а', b: 'б', c: 'ц', d: 'д', e: 'э', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'ж', k: 'к', l: 'л', m: 'м', n: 'н',
  o: 'о', p: 'п', q: 'ө', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'х', y: 'й', z: 'з', 'ö': 'ө', 'ü': 'ү' };
function transliterate(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const two = text.slice(i, i + 2);
    const pair = MULTI.find(([lat]) => lat === two.toLowerCase());
    const [len, cyr] = pair ? [2, pair[1]] : [1, SINGLE[text[i].toLowerCase()]];
    if (!cyr) { out += text[i]; i += 1; continue; }
    const upper = text[i] !== text[i].toLowerCase();
    out += upper ? cyr.toUpperCase() : cyr;
    i += len;
  }
  return out;
}

function updateMessageUi() {
  const text = normalizeMessage(form.elements.message.value);
  const len = charLength(text);
  const counter = $('#message-counter');
  counter.textContent = `${len} / ${LIMITS.message.max}`;
  counter.classList.toggle('warn', len > LIMITS.message.max || (len > 0 && len < LIMITS.message.min));
  $('#translit').hidden = !/[A-Za-zÖÜöü]/.test(text);
}
$('#translit-btn').addEventListener('click', () => {
  const ta = form.elements.message;
  ta.value = transliterate(ta.value);
  ta.focus();
  updateMessageUi();
  state.touched.add('message');
  check('message');
  saveDraft();
});

// ---------- files ----------

const fileInput = $('#files');
const dropzone = $('#dropzone');
const fileList = $('#file-list');

async function addFiles(list) {
  const problems = [];
  for (const file of list) {
    if (state.files.length >= LIMITS.files.max) { problems.push(`Хамгийн ихдээ ${LIMITS.files.max} файл хавсаргана`); break; }
    if (state.files.some((f) => f.file.name === file.name && f.file.size === file.size)) continue; // same file twice
    const metaErr = checkFileMeta([{ name: file.name || 'clipboard.png', size: file.size }]);
    if (metaErr) { problems.push(metaErr); continue; }
    // Same magic-byte check as the server: a renamed .exe is caught before upload
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const type = detectFileType(head);
    if (!type) { problems.push(`"${file.name}" файлын агуулга JPG, PNG, WEBP, PDF биш байна`); continue; }
    state.files.push({ id: newKey(), file, type, url: type.startsWith('image/') ? URL.createObjectURL(file) : null });
  }
  renderFiles();
  showError('files', problems[0] || null);
}

function renderFiles() {
  fileList.replaceChildren(...state.files.map((f) => {
    const li = document.createElement('li');
    li.className = 'file';
    let thumb;
    if (f.url) { thumb = document.createElement('img'); thumb.src = f.url; thumb.alt = ''; }
    else { thumb = document.createElement('span'); thumb.className = 'badge'; thumb.textContent = 'PDF'; }
    const info = document.createElement('div');
    const name = document.createElement('div'); name.className = 'file-name'; name.textContent = f.file.name; // textContent: no XSS from filenames
    const size = document.createElement('div'); size.className = 'file-size'; size.textContent = formatSize(f.file.size);
    info.append(name, size);
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'remove'; rm.textContent = '×';
    rm.setAttribute('aria-label', `${f.file.name} устгах`);
    rm.addEventListener('click', () => removeFile(f.id));
    li.append(thumb, info, rm);
    return li;
  }));
  $('#files-counter').textContent = `${state.files.length} / ${LIMITS.files.max}`;
  dropzone.classList.toggle('full', state.files.length >= LIMITS.files.max);
}

function removeFile(id) {
  const f = state.files.find((x) => x.id === id);
  if (f?.url) URL.revokeObjectURL(f.url);
  state.files = state.files.filter((x) => x.id !== id);
  renderFiles();
  showError('files', null);
  (fileList.querySelector('.remove') || fileInput).focus();
}

fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
dropzone.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));
// Paste a screenshot straight into the form
document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length && !$('#form-card').hidden) { e.preventDefault(); addFiles(files); }
});

// ---------- draft autosave (text only, never files or consent) ----------

let draftTimer;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const { consent, ...rest } = values();
    if (Object.values(rest).some((v) => v && v !== 'MN')) storage.set(rest);
  }, 400);
}
function restoreDraft() {
  const d = storage.get();
  if (!d) return;
  for (const k of ['name', 'email', 'phoneCountry', 'phone', 'message']) if (typeof d[k] === 'string') form.elements[k].value = d[k];
  if (d.topic) { const r = form.querySelector(`input[name="topic"][value="${CSS.escape(d.topic)}"]`); if (r) r.checked = true; }
  $('#draft-banner').hidden = false;
}
$('#draft-clear').addEventListener('click', () => { storage.clear(); resetForm(); $('#draft-banner').hidden = true; });

// ---------- submit ----------

function setSending(on, label) {
  state.sending = on;
  submitBtn.disabled = on;
  submitBtn.classList.toggle('sending', on);
  submitLabel.textContent = label || (on ? 'Илгээж байна…' : 'Илгээх');
  if (!on) setProgress(0);
}
const setProgress = (p) => { $('#progress-bar').style.width = `${Math.round(p * 100)}%`; };
function showSummary(msg) { const s = $('#summary'); s.textContent = msg; s.hidden = false; }
function hideSummary() { $('#summary').hidden = true; }

function validateAll() {
  const v = values();
  let first = null;
  for (const field of FIELDS) {
    // Rejected files are never added to state.files, so the attached list is always valid
    if (field === 'files') continue;
    state.touched.add(field);
    const msg = errorFor(field, v);
    showError(field, msg);
    if (msg && !first) first = field;
  }
  return first;
}

function focusField(field) {
  const el = field === 'topic' ? form.querySelector('input[name="topic"]') : field === 'files' ? fileInput : form.elements[field];
  el?.focus();
  form.querySelector(`[data-field="${field}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function send() {
  const v = values();
  const fd = new FormData();
  for (const k of ['topic', 'name', 'email', 'phoneCountry', 'phone', 'message']) fd.append(k, v[k] ?? '');
  fd.append('consent', v.consent ? 'on' : '');
  fd.append('website', form.elements.website.value); // honeypot (empty for humans)
  fd.append('formToken', state.token.token);
  return state.pow.then((pow) => new Promise((resolve) => {
    fd.append('pow', String(pow));
    for (const f of state.files) fd.append('files', f.file, f.file.name || 'clipboard.png');
    // XHR instead of fetch: fetch can't report upload progress
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/feedback');
    xhr.setRequestHeader('X-Requested-With', 'feedback-form');
    xhr.setRequestHeader('Idempotency-Key', state.idemKey);
    xhr.responseType = 'json';
    xhr.timeout = 60_000;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(e.loaded / e.total); };
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.response || {} });
    xhr.onerror = xhr.ontimeout = () => resolve({ status: 0, body: {} });
    xhr.send(fd);
  }));
}

async function countdown(seconds) {
  for (let s = seconds; s > 0; s--) { setSending(true, `${s} секунд хүлээнэ үү…`); await sleep(1000); }
  setSending(false);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (state.sending) return; // double-click guard #1 (the server has its own, see Idempotency-Key)
  hideSummary();
  const firstInvalid = validateAll();
  if (firstInvalid) {
    showSummary('Улаанаар тэмдэглэсэн талбаруудыг засна уу.');
    focusField(firstInvalid);
    return;
  }

  setSending(true);
  try {
    if (!state.token) await loadToken();
    // Very fast fills (browser autofill) would hit the server's minimum-time check.
    // Instead of failing, quietly wait the remaining fraction of a second.
    const wait = state.token.minFillMs + 300 - (performance.now() - state.tokenAt);
    if (wait > 0) { submitLabel.textContent = 'Шалгаж байна…'; await sleep(wait); submitLabel.textContent = 'Илгээж байна…'; }

    for (let attempt = 1; attempt <= 2; attempt++) {
      const { status, body } = await send();

      if (status === 200 || status === 201) return showSuccess(body);

      if (status === 422 || status === 400 || status === 413) {
        const errs = body.errors || {};
        for (const [field, msg] of Object.entries(errs)) if (FIELDS.includes(field)) showError(field, msg);
        showSummary(body.message || 'Мэдээллээ шалгаад дахин илгээнэ үү.');
        const first = FIELDS.find((f) => errs[f]);
        if (first) focusField(first);
        break;
      }
      if (status === 429) {
        showSummary(body.message || 'Хэт олон хүсэлт илгээлээ. Түр хүлээнэ үү.');
        await countdown(Math.min(Number(body.retryAfter) || 30, 120));
        return;
      }
      if ((status === 401 || status === 403) && attempt === 1) {
        // Token expired or the session cookie was lost: get a fresh one and retry once, silently
        await loadToken();
        const wait2 = state.token.minFillMs + 300;
        submitLabel.textContent = 'Шалгаж байна…';
        await sleep(wait2);
        submitLabel.textContent = 'Илгээж байна…';
        continue;
      }
      if (status === 409 && body.code === 'KEY_REUSED' && attempt === 1) { state.idemKey = newKey(); continue; }
      if (status === 0) {
        // Network failure: we keep the SAME Idempotency-Key, so pressing again can never create a duplicate
        showSummary('Сүлжээний алдаа гарлаа. Дахин дарж болно — таны хүсэлт давхардахгүй.');
        break;
      }
      showSummary(body.message || 'Алдаа гарлаа. Хуудсаа шинэчлээд дахин оролдоно уу.');
      break;
    }
  } catch {
    showSummary('Холболтын алдаа гарлаа. Интернэтээ шалгаад дахин оролдоно уу.');
  } finally {
    if (!$('#form-card').hidden && !submitBtn.textContent.includes('секунд')) setSending(false);
  }
});

// ---------- success + reset ----------

function showSuccess(body) {
  storage.clear();
  $('#ref-id').textContent = body.id;
  $('#success-note').textContent = body.duplicate ? 'Энэ хүсэлт өмнө нь бүртгэгдсэн тул дахин хадгалаагүй.' : 'Бид таны имэйл хаягаар хариу өгнө.';
  $('#form-card').hidden = true;
  $('#success').hidden = false;
  $('#success').focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

$('#copy-ref').addEventListener('click', async () => {
  const text = $('#ref-id').textContent;
  try { await navigator.clipboard.writeText(text); }
  catch { const r = document.createRange(); r.selectNodeContents($('#ref-id')); getSelection().removeAllRanges(); getSelection().addRange(r); }
  $('#copy-ref').textContent = 'Хуулагдлаа';
  setTimeout(() => { $('#copy-ref').textContent = 'Хуулах'; }, 1500);
});

function resetForm() {
  form.reset();
  state.files.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  state.files = [];
  state.touched.clear();
  state.idemKey = newKey(); // a NEW submission gets a NEW key
  renderFiles();
  FIELDS.forEach((f) => showError(f, null));
  hideSummary();
  updateMessageUi();
  setSending(false);
}

$('#again').addEventListener('click', async () => {
  resetForm();
  $('#success').hidden = true;
  $('#form-card').hidden = false;
  form.elements.name.focus();
  loadToken().catch(() => {});
});

// ---------- start ----------
restoreDraft();
updateMessageUi();
renderFiles();
loadToken().catch(() => showSummary('Сервертэй холбогдож чадсангүй. Хуудсаа шинэчилнэ үү.'));
