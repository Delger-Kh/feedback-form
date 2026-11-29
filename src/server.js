import fs from 'node:fs';
import { config } from './config.js';
import { createDb } from './db.js';
import { createApp } from './app.js';

fs.mkdirSync(config.uploadDir, { recursive: true });
const db = createDb(config.dbPath);
const app = createApp(db);

const server = app.listen(config.port, () => {
  console.log(`Feedback form running on http://localhost:${config.port} (${config.isProd ? 'production' : 'development'})`);
});

// Graceful shutdown: finish in-flight requests, then close the DB cleanly
const shutdown = (signal) => {
  console.log(`${signal} received, shutting down...`);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
