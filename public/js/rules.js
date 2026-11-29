// Shared validation rules — imported by BOTH the browser (public/js/form.js)
// and the server (src/routes/feedback.js). One source of truth, so the
// instant feedback in the browser and the real check on the server never disagree.
// Must stay browser-safe: no Node imports here.

export const LIMITS = {
  name: { min: 1, max: 100 },
  message: { min: 10, max: 2000 },
  files: { max: 3, maxSize: 5 * 1024 * 1024 },
};

export const TOPICS = {
  question: 'Асуулт',
  suggestion: 'Санал',
  complaint: 'Гомдол',
};

// dial = country calling code, nsn = national number pattern (digits only, no trunk 0)
export const COUNTRIES = [
  { code: 'MN', name: 'Монгол',        flag: '🇲🇳', dial: '976', nsn: /^[1-9]\d{7}$/,            example: '99112233' },
  { code: 'CN', name: 'Хятад',         flag: '🇨🇳', dial: '86',  nsn: /^1\d{10}$/,               example: '13812345678' },
  { code: 'RU', name: 'Орос',          flag: '🇷🇺', dial: '7',   nsn: /^[3489]\d{9}$/,           example: '9123456789' },
  { code: 'KZ', name: 'Казахстан',     flag: '🇰🇿', dial: '7',   nsn: /^[67]\d{9}$/,             example: '7012345678' },
  { code: 'KR', name: 'Солонгос',      flag: '🇰🇷', dial: '82',  nsn: /^1\d{8,9}$/,              example: '1012345678' },
  { code: 'JP', name: 'Япон',          flag: '🇯🇵', dial: '81',  nsn: /^[1-9]\d{8,9}$/,          example: '9012345678' },
  { code: 'US', name: 'АНУ',           flag: '🇺🇸', dial: '1',   nsn: /^[2-9]\d{2}[2-9]\d{6}$/,  example: '2025550123' },
  { code: 'GB', name: 'Их Британи',    flag: '🇬🇧', dial: '44',  nsn: /^[1-9]\d{9}$/,            example: '7400123456' },
  { code: 'DE', name: 'Герман',        flag: '🇩🇪', dial: '49',  nsn: /^[1-9]\d{6,12}$/,         example: '15123456789' },
  { code: 'AE', name: 'АНЭУ',          flag: '🇦🇪', dial: '971', nsn: /^(5\d{8}|[2-9]\d{7})$/,   example: '501234567' },
];

export const FILE_TYPES = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};
export const ALLOWED_EXT = Object.values(FILE_TYPES).flat();

// ---------- helpers ----------

// Count characters the way a human does (emoji / combined letters = 1), not UTF-16 units
export const charLength = (s) => [...s].length;

// NFC: "ө" typed as o + combining mark becomes one character, so lengths and searches are consistent
const clean = (v) => (typeof v === 'string' ? v.normalize('NFC') : '');

// Browsers send textarea newlines as \r\n but count them as 1 char in the UI.
// Normalizing here keeps the 2000 limit identical on both sides.
export const normalizeMessage = (v) => clean(v).replace(/\r\n?/g, '\n').trim();

// Letters allowed in the message: Cyrillic only. Digits, spaces, punctuation,
// currency (₮) and math symbols are fine. Anything else (Latin, CJK, emoji) is rejected.
const MESSAGE_ALLOWED = /^[\p{Script=Cyrillic}\p{M}\p{Nd}\p{P}\p{Sc}\p{Sm}\s№]$/u;
export function invalidMessageChars(text) {
  const bad = new Set();
  for (const ch of text) if (!MESSAGE_ALLOWED.test(ch)) bad.add(ch);
  return [...bad];
}

// Magic bytes: what the file REALLY is, regardless of its name. Works on Node Buffer and browser Uint8Array.
export function detectFileType(bytes) {
  const b = bytes;
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (b.length >= 3 && starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 8 && starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 12 && starts(0x52, 0x49, 0x46, 0x46) &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'; // RIFF....WEBP
  if (b.length >= 5 && starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';     // %PDF-
  return null;
}

export const extOf = (filename) => {
  const m = /\.([a-z0-9]+)$/i.exec(filename || '');
  return m ? m[1].toLowerCase() : '';
};

// ---------- field validators: return an error message (Mongolian) or null ----------

export function parsePhone(countryCode, raw) {
  const value = clean(raw).trim();
  if (!value) return { ok: true, phone: null, country: null }; // phone is optional
  const country = COUNTRIES.find((c) => c.code === countryCode);
  if (!country) return { ok: false, error: 'Улсаа сонгоно уу' };
  if (/[^\d\s()+\-.]/.test(value)) return { ok: false, error: 'Зөвхөн цифр оруулна уу' };
  let digits = value.replace(/\D/g, '');
  // User may paste "+976 9911 2233" or "00976...": strip the country code they already typed
  if (value.startsWith('+') || value.startsWith('00')) {
    digits = digits.replace(/^00/, '');
    if (!digits.startsWith(country.dial)) return { ok: false, error: `Сонгосон улсын код +${country.dial} биш байна` };
    digits = digits.slice(country.dial.length);
  }
  digits = digits.replace(/^0/, ''); // trunk prefix: 010-... (KR), 07... (UK)
  if (!country.nsn.test(digits)) return { ok: false, error: `Дугаар буруу байна. Жишээ: ${country.example}` };
  return { ok: true, phone: `+${country.dial}${digits}`, country: country.code };
}

export const validators = {
  name(v) {
    const s = clean(v).trim().replace(/\s+/g, ' ');
    if (!s) return 'Нэрээ оруулна уу';
    if (charLength(s) > LIMITS.name.max) return `Нэр ${LIMITS.name.max} тэмдэгтээс ихгүй байна`;
    if (!/^[\p{L}\p{M}][\p{L}\p{M} .'\-]*$/u.test(s)) return 'Нэрэнд зөвхөн үсэг, зай, цэг, зураас ашиглана';
    return null;
  },
  email(v) {
    const s = clean(v).trim().toLowerCase();
    if (!s) return 'Имэйлээ оруулна уу';
    if (s.length > 254) return 'Имэйл хэт урт байна';
    const [local, domain] = s.split('@');
    const ok = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s)
      && local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !s.includes('..')
      && !domain.split('.').some((p) => p.startsWith('-') || p.endsWith('-'));
    return ok ? null : 'Имэйлийн формат буруу байна (жишээ: name@example.com)';
  },
  topic(v) {
    return Object.hasOwn(TOPICS, v) ? null : 'Сэдвээ сонгоно уу';
  },
  message(v) {
    const s = normalizeMessage(v);
    const len = charLength(s);
    if (len < LIMITS.message.min) return `Дор хаяж ${LIMITS.message.min} тэмдэгт бичнэ үү (одоо ${len})`;
    if (len > LIMITS.message.max) return `${LIMITS.message.max} тэмдэгтээс ихгүй байна (одоо ${len})`;
    const bad = invalidMessageChars(s);
    if (bad.length) return `Зөвхөн кирил үсгээр бичнэ үү. Зөвшөөрөгдөөгүй: ${bad.slice(0, 5).join(' ')}`;
    if (!/\p{Script=Cyrillic}/u.test(s)) return 'Зурвас кирил үсэг агуулсан байх ёстой';
    return null;
  },
  consent(v) {
    return v === true || v === 'true' || v === 'on' || v === '1' ? null : 'Нууцлалын бодлогыг зөвшөөрнө үү';
  },
};

// Validate the whole form. Returns { ok, data (cleaned), errors {field: msg} }
export function validateSubmission(input) {
  const errors = {};
  for (const [field, fn] of Object.entries(validators)) {
    const err = fn(input[field]);
    if (err) errors[field] = err;
  }
  const phone = parsePhone(input.phoneCountry, input.phone);
  if (!phone.ok) errors.phone = phone.error;

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    errors: {},
    data: {
      name: clean(input.name).trim().replace(/\s+/g, ' '),
      email: clean(input.email).trim().toLowerCase(),
      phone_country: phone.country,
      phone: phone.phone,
      topic: input.topic,
      message: normalizeMessage(input.message),
    },
  };
}

// Cheap checks on file metadata (count, size, extension) — run before upload in the browser
// and again on the server. The real type check is detectFileType on the bytes.
export function checkFileMeta(files) {
  if (files.length > LIMITS.files.max) return `Хамгийн ихдээ ${LIMITS.files.max} файл хавсаргана`;
  for (const f of files) {
    if (f.size > LIMITS.files.maxSize) return `"${f.name}" 5 MB-аас их байна`;
    if (f.size === 0) return `"${f.name}" хоосон файл байна`;
    if (!ALLOWED_EXT.includes(extOf(f.name))) return `"${f.name}": зөвхөн JPG, PNG, WEBP, PDF`;
  }
  return null;
}
