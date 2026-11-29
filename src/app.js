import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { feedbackRouter } from './routes/feedback.js';
import { adminRouter } from './routes/admin.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  // Behind nginx/Cloudflare, req.ip must come from X-Forwarded-For or every user shares one IP
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'"],           // no inline scripts -> injected <script> can't run
        'img-src': ["'self'", 'blob:', 'data:'], // blob: for file previews
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],      // no clickjacking via iframes
      },
    },
  }));
  app.use(cookieParser());

  app.get('/api/health', (req, res) => res.json({ ok: true, submissions: db.count() }));
  app.use('/api', feedbackRouter(db));
  app.use('/api/admin', adminRouter(db));
  app.use('/api', (req, res) => res.status(404).json({ ok: false, code: 'NOT_FOUND' }));

  app.use(express.static(publicDir, { index: 'index.html', maxAge: config.isProd ? '1h' : 0 }));

  // Never leak stack traces to the client
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', message: 'Серверийн алдаа. Дахин оролдоно уу.' });
  });

  return app;
}
