// Signed, short-lived form token (cases 2 & 3).
//
// Flow: the page calls GET /api/form-token -> server sets an HttpOnly session cookie
// and returns a token = "<issuedAt>.<nonce>.<HMAC(sid.issuedAt.nonce)>".
// On submit the server checks: signature valid, bound to THIS cookie, not too old,
// and not too young (a human needs a few seconds to fill the form).
import crypto from 'node:crypto';
import { config } from '../config.js';

export const SID_COOKIE = 'ff_sid';

const sign = (data) =>
  crypto.createHmac('sha256', config.tokenSecret).update(data).digest('base64url');

export const newSessionId = () => crypto.randomBytes(16).toString('hex');

export function issueToken(sid, now = Date.now()) {
  const nonce = crypto.randomBytes(12).toString('base64url'); // base64url has no '.', safe separator
  return { token: `${now}.${nonce}.${sign(`${sid}.${now}.${nonce}`)}`, nonce, issuedAt: now };
}

export function verifyToken(token, sid, now = Date.now()) {
  if (typeof token !== 'string' || !sid) return { ok: false, reason: 'NO_TOKEN' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'BAD_TOKEN' };
  const [iatStr, nonce, sig] = parts;
  const iat = Number(iatStr);
  if (!Number.isSafeInteger(iat)) return { ok: false, reason: 'BAD_TOKEN' };

  // Constant-time compare so an attacker can't guess the signature byte by byte via timing
  const expected = Buffer.from(sign(`${sid}.${iat}.${nonce}`));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'BAD_TOKEN' };
  }
  const age = now - iat;
  if (age < 0 || age > config.tokenTtlMs) return { ok: false, reason: 'EXPIRED' };
  if (age < config.minFillMs) return { ok: false, reason: 'TOO_FAST' };
  return { ok: true, nonce, age };
}

// Proof-of-work: client must find a number n such that sha256(`${nonce}:${n}`)
// starts with `bits` zero bits. Costs a browser a fraction of a second (done in the
// background while the user types), but multiplies the cost of mass-spamming.
export function leadingZeroBits(buf) {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) { bits += 8; continue; }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

export function verifyPow(nonce, solution, bits = config.powBits) {
  if (bits <= 0) return true;
  if (!/^\d{1,12}$/.test(String(solution ?? ''))) return false;
  const hash = crypto.createHash('sha256').update(`${nonce}:${solution}`).digest();
  return leadingZeroBits(hash) >= bits;
}
