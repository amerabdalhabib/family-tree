// Cloudflare Workers entry: D1 for storage, static assets from ./public.
import { createApp } from './app.js';
import { exportGedcom } from './gedcom.js';

function d1(D) {
  const prep = (sql, params) => D.prepare(sql).bind(...params);
  return {
    all: async (sql, params = []) => (await prep(sql, params).all()).results || [],
    first: async (sql, params = []) => (await prep(sql, params).first()) ?? null,
    run: async (sql, params = []) => { await prep(sql, params).run(); },
    batch: async list => { if (list.length) await D.batch(list.map(([s, p]) => prep(s, p || []))); },
  };
}

const app = createApp(c => d1(c.env.DB), c => c.env);
app.all('*', c => c.env.ASSETS.fetch(c.req.raw));

// Daily GEDCOM backup of every tree into R2 (only when the BACKUPS bucket binding exists; see wrangler.toml).
async function backup(env) {
  if (!env.BACKUPS) return;
  const d = d1(env.DB), day = new Date().toISOString().slice(0, 10), keep = 14;
  for (const t of await d.all('SELECT id, title FROM trees')) {
    const rows = await d.all('SELECT id, data FROM people WHERE tree_id = ? AND deleted = 0', [t.id]);
    if (!rows.length) continue;
    await env.BACKUPS.put(`${t.id}/${day}.ged`, exportGedcom(rows.map(r => ({ id: r.id, ...JSON.parse(r.data) }))), { customMetadata: { title: t.title } });
    const old = (await env.BACKUPS.list({ prefix: t.id + '/' })).objects.map(o => o.key).sort().slice(0, -keep);
    if (old.length) await env.BACKUPS.delete(old);
  }
}

export default { fetch: app.fetch, scheduled: (_e, env, ctx) => ctx.waitUntil(backup(env)) };
