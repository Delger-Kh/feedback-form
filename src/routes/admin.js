// Read-only admin API: search submissions and download attachments.
// Protected by a bearer token from .env; disabled entirely when ADMIN_TOKEN is empty.
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { config } from '../config.js';

function requireAdmin(req, res, next) {
  const given = Buffer.from((req.get('authorization') || '').replace(/^Bearer /, ''));
  const expected = Buffer.from(config.adminToken);
  if (!config.adminToken || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED' });
  }
  next();
}

export function adminRouter(db) {
  const router = express.Router();
  router.use(requireAdmin);
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }); // personal data: never cache

  // GET /api/admin/feedback?q=төлбөр&topic=complaint&status=new&email=a@b.mn&from=2026-11-01&limit=50&offset=0
  router.get('/feedback', (req, res) => {
    const { q, topic, status, email, from, to, limit, offset } = req.query;
    const { total, items } = db.search({ q, topic, status, email, from, to, limit, offset });
    const withFiles = items.map((s) => ({ ...s, files: db.filesOf(s.id) }));
    res.json({ ok: true, total, count: withFiles.length, items: withFiles });
  });

  // PATCH /api/admin/feedback/FB-20261129-XXXXXX  { "status": "in_progress" }
  router.patch('/feedback/:publicId', express.json({ limit: '1kb' }), (req, res) => {
    const status = req.body?.status;
    if (!['new', 'in_progress', 'closed'].includes(status)) {
      return res.status(400).json({ ok: false, code: 'BAD_STATUS' });
    }
    if (!db.setStatus(req.params.publicId, status)) return res.status(404).json({ ok: false, code: 'NOT_FOUND' });
    res.json({ ok: true, status });
  });

  // GET /api/admin/files/:id  — always downloaded, never rendered inline
  router.get('/files/:id', (req, res) => {
    const file = db.raw.prepare('SELECT * FROM files WHERE id = ?').get(Number(req.params.id));
    if (!file) return res.status(404).json({ ok: false, code: 'NOT_FOUND' });
    const full = path.join(config.uploadDir, file.stored_name);
    if (!full.startsWith(config.uploadDir + path.sep)) return res.status(400).end(); // path traversal guard
    res.set('Content-Type', file.mime);
    res.attachment(file.original_name);
    res.sendFile(full);
  });

  return router;
}
