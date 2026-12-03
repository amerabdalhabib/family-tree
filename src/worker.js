// Cloudflare Workers entry: D1 for storage, static assets from ./public.
import { createApp } from './app.js';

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

export default app;
