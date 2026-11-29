// Combines all "is this a real person using our page?" checks (cases 2 & 3).
// Returns null if OK, or a reason code. The client only ever sees a generic
// message — we never tell a bot WHICH check it failed.
import { verifyToken, verifyPow, SID_COOKIE } from './formToken.js';

export const HONEYPOT_FIELD = 'website';

export function checkBot(req, body) {
  // 1. Cross-site requests: browsers send Sec-Fetch-Site; reject anything not from our own page
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return { reason: 'CROSS_SITE' };

  // 2. Our page's JS always sends this header; a plain HTML form post or naive script won't
  if (req.get('x-requested-with') !== 'feedback-form') return { reason: 'NO_CLIENT_HEADER' };

  // 3. Honeypot: invisible field humans never fill; autofill bots fill every input
  if (typeof body[HONEYPOT_FIELD] === 'string' && body[HONEYPOT_FIELD].trim() !== '') {
    return { reason: 'HONEYPOT' };
  }

  // 4. Signed token bound to the session cookie + minimum fill time
  const t = verifyToken(body.formToken, req.cookies?.[SID_COOKIE]);
  if (!t.ok) return { reason: t.reason };

  // 5. Proof-of-work tied to this token's nonce
  if (!verifyPow(t.nonce, body.pow)) return { reason: 'BAD_POW' };

  return { ok: true, nonce: t.nonce };
}
