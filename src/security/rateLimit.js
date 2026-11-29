// Case 4: too many requests from one source.
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';

const handler = (req, res) => {
  const retryAfter = Math.max(1, Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000));
  res.set('Retry-After', String(retryAfter));
  res.status(429).json({
    ok: false,
    code: 'RATE_LIMITED',
    message: `Хэт олон хүсэлт илгээлээ. ${retryAfter} секундын дараа дахин оролдоно уу.`,
    retryAfter,
  });
};

// POST /api/feedback: e.g. 5 per minute per IP. Counts ALL attempts, valid or not,
// so a spammer can't probe validation endlessly either.
export const submitLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
  standardHeaders: 'draft-7', // RateLimit header tells well-behaved clients how much is left
  legacyHeaders: false,
  handler,
});

// GET /api/form-token: looser, but stops token farming
export const tokenLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler,
});
