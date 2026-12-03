// Node / Docker entry: built-in node:sqlite (Node 22.13+), static files from ./public.
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

// Run from the project folder so static paths and the default ./data folder resolve the same way everywhere.
const here = dirname(fileURLToPath(import.meta.url));
const startDir = process.cwd();
process.chdir(resolve(here, '..'));
const file = resolve(startDir, process.env.DB_PATH || resolve(here, '../data/family-tree.db'));
mkdirSync(dirname(file), { recursive: true });

const sqlite = new DatabaseSync(file);
sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

const adapter = {
  all: async (sql, p = []) => sqlite.prepare(sql).all(...p),
  first: async (sql, p = []) => sqlite.prepare(sql).get(...p) ?? null,
  run: async (sql, p = []) => { sqlite.prepare(sql).run(...p); },
  batch: async list => {
    sqlite.exec('BEGIN');
    try {
      for (const [s, p] of list) sqlite.prepare(s).run(...(p || []));
      sqlite.exec('COMMIT');
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  },
};

const app = createApp(() => adapter, () => process.env);
app.use('/*', serveStatic({ root: './public' }));
app.get('*', serveStatic({ path: './public/index.html' }));

const port = +(process.env.PORT || 8787);
serve({ fetch: app.fetch, port, hostname: process.env.HOST || '0.0.0.0' }, () => {
  console.log(`Family tree running on http://localhost:${port}  (database: ${file})`);
});
