// Admin search page. Talks only to /api/admin/* with a Bearer token.
// All user-supplied data is inserted with textContent — never innerHTML — so a
// malicious message or filename can't run script in the admin's browser.
import { TOPICS } from './rules.js';

const $ = (s, r = document) => r.querySelector(s);
const PAGE = 20;
const STATUS = { new: 'Шинэ', in_progress: 'Шийдэж байна', closed: 'Хаагдсан' };
const TOKEN_KEY = 'feedback-admin-token';

const store = {
  get: () => { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
  set: (v) => { try { sessionStorage.setItem(TOKEN_KEY, v); } catch { /* ignore */ } },
  clear: () => { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
};

let token = store.get();
let offset = 0;
let total = 0;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    cache: 'no-store',
  });
  if (res.status === 401) { logout('Токен буруу эсвэл хугацаа дууссан.'); throw new Error('unauthorized'); }
  return res;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c); // strings become text nodes (safe)
  return node;
}

const fmtDate = (iso) => new Date(iso).toLocaleString('mn-MN', { dateStyle: 'medium', timeStyle: 'short' });
const fmtSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

// ---------- auth ----------

function showPanel(on) {
  $('#login').hidden = on;
  $('#panel').hidden = !on;
}

function logout(msg) {
  token = '';
  store.clear();
  showPanel(false);
  $('#login-error').textContent = msg || '';
  $('#admin-token').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = $('#admin-token').value.trim();
  if (!token) { $('#login-error').textContent = 'Токеноо оруулна уу'; return; }
  try {
    await search(0);
    store.set(token);
    $('#login-error').textContent = '';
    $('#admin-token').value = '';
    showPanel(true);
  } catch { /* api() already showed the error */ }
});
$('#logout').addEventListener('click', () => logout());

// ---------- search ----------

function filterParams() {
  const f = new FormData($('#filters'));
  const p = new URLSearchParams();
  for (const [k, v] of f) {
    if (!v) continue;
    if (k === 'to') p.set(k, `${v}T23:59:59.999Z`);
    else p.set(k, v);
  }
  return p;
}

async function search(newOffset = offset) {
  offset = Math.max(0, newOffset);
  const p = filterParams();
  p.set('limit', PAGE);
  p.set('offset', offset);
  $('#result-info').textContent = 'Ачаалж байна…';
  const res = await api(`/api/admin/feedback?${p}`);
  const data = await res.json();
  total = data.total;
  render(data.items);
  const from = total ? offset + 1 : 0;
  $('#result-info').textContent = `Нийт ${total} · ${from}–${offset + data.items.length} харуулж байна`;
  $('#page-info').textContent = `${Math.floor(offset / PAGE) + 1} / ${Math.max(1, Math.ceil(total / PAGE))}`;
  $('#prev').disabled = offset === 0;
  $('#next').disabled = offset + PAGE >= total;
}

function render(items) {
  const list = $('#results');
  if (!items.length) {
    list.replaceChildren(el('li', { class: 'card empty' }, 'Илэрц олдсонгүй.'));
    return;
  }
  list.replaceChildren(...items.map((s) => {
    const statusSelect = el('select', { 'aria-label': `${s.public_id} төлөв` },
      ...Object.entries(STATUS).map(([v, label]) => {
        const o = el('option', { value: v }, label);
        if (v === s.status) o.selected = true;
        return o;
      }));
    statusSelect.addEventListener('change', async () => {
      statusSelect.disabled = true;
      const res = await api(`/api/admin/feedback/${encodeURIComponent(s.public_id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: statusSelect.value }),
      });
      statusSelect.disabled = false;
      item.dataset.status = statusSelect.value;
      if (!res.ok) alertRow(item, 'Төлөв хадгалагдсангүй');
    });

    const files = s.files.length
      ? el('div', { class: 'r-files' }, ...s.files.map((f) =>
        el('button', { type: 'button', class: 'file-chip', onclick: () => download(f) },
          `${f.mime === 'application/pdf' ? 'PDF' : 'IMG'} · ${f.original_name} · ${fmtSize(f.size)}`)))
      : null;

    const item = el('li', { class: 'card result', 'data-status': s.status },
      el('div', { class: 'r-head' },
        el('span', { class: `tag t-${s.topic}` }, TOPICS[s.topic] || s.topic),
        el('code', { class: 'r-ref' }, s.public_id),
        el('time', { datetime: s.created_at }, fmtDate(s.created_at)),
        el('span', { class: 'r-status' }, statusSelect)),
      el('div', { class: 'r-who' },
        el('strong', {}, s.name), ' · ',
        el('a', { href: `mailto:${s.email}` }, s.email),
        s.phone ? ` · ${s.phone}` : ''),
      el('p', { class: 'r-msg' }, s.message),
      files);
    return item;
  }));
}

function alertRow(row, msg) {
  const p = el('p', { class: 'error' }, msg);
  row.append(p);
  setTimeout(() => p.remove(), 3000);
}

// Downloads need the Authorization header, so fetch as a blob instead of a plain link
async function download(f) {
  const res = await api(`/api/admin/files/${f.id}`);
  if (!res.ok) return;
  const url = URL.createObjectURL(await res.blob());
  const a = el('a', { href: url, download: f.original_name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#filters').addEventListener('submit', (e) => { e.preventDefault(); search(0).catch(() => {}); });
$('#reset').addEventListener('click', () => { $('#filters').reset(); search(0).catch(() => {}); });
$('#prev').addEventListener('click', () => search(offset - PAGE).catch(() => {}));
$('#next').addEventListener('click', () => search(offset + PAGE).catch(() => {}));
// Topic/status dropdowns filter immediately
for (const id of ['#f-topic', '#f-status']) $(id).addEventListener('change', () => search(0).catch(() => {}));

// ---------- start ----------
if (token) {
  showPanel(true);
  search(0).catch(() => {});
} else {
  showPanel(false);
}
