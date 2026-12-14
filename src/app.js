// Shared API for Cloudflare Workers (D1) and Node (SQLite).
// createApp(getDb, getEnv): getDb(c) returns an adapter with
//   all(sql, params) -> rows, first(sql, params) -> row|null, run(sql, params), batch([[sql, params], ...]) (atomic)
// Errors are returned as { error: '<code>' }; the frontend translates the code.
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { hashPassword, verifyPassword, token, newId } from './auth.js';
import { importGedcom, exportGedcom } from './gedcom.js';
import { SCHEMA, INDEXES, ADDED_COLUMNS, legacyMigration } from './schema.js';
import { buildMail, sendMail } from './mail.js';

const RANK = { viewer: 1, editor: 2, owner: 3 };
const DAY = 86400000;
const SESSION_DAYS = 30;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const LANGS = ['en', 'bn', 'hi', 'ur', 'ar', 'zh', 'es', 'fr', 'pt', 'ru', 'id'];

const S = (v, n = 200) => String(v ?? '').slice(0, n);
const ids = (a, n) => (Array.isArray(a) ? [...new Set(a.filter(x => typeof x === 'string' && ID_RE.test(x)))] : []).slice(0, n);
const num = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);

function cleanPerson(p, id) {
  const m = {};
  if (p.m && typeof p.m === 'object') {
    for (const [k, v] of Object.entries(p.m).slice(0, 50)) {
      if (ID_RE.test(k) && v && typeof v === 'object') m[k] = { date: S(v.date, 60), place: S(v.place, 200) };
    }
  }
  return {
    given: S(p.given, 120), surname: S(p.surname, 120), nick: S(p.nick, 80),
    sex: ['M', 'F', 'U'].includes(p.sex) ? p.sex : 'U',
    birthDate: S(p.birthDate, 60), birthPlace: S(p.birthPlace, 200),
    deathDate: S(p.deathDate, 60), deathPlace: S(p.deathPlace, 200),
    notes: S(p.notes, 20000),
    parentIds: ids(p.parentIds, 2).filter(x => x !== id),
    spouseIds: ids(p.spouseIds, 50).filter(x => x !== id),
    m,
  };
}

// Activity entries are stored as { k: messageKey, p: { name, ... } } so every viewer sees them in their own language.
function cleanSummary(s) {
  if (!s || typeof s !== 'object' || typeof s.k !== 'string') return null;
  const p = {};
  if (s.p && typeof s.p === 'object') for (const [k, v] of Object.entries(s.p).slice(0, 6)) p[S(k, 20)] = S(v, 120);
  return JSON.stringify({ k: S(s.k, 40), p });
}

// Many people in few statements (json_each): keeps D1's per-request query count low on the free plan.
function upsertStatements(treeId, rows, now, userId) {
  const stmts = [];
  let chunk = [], size = 0;
  const flush = () => {
    if (!chunk.length) return;
    stmts.push([
      `INSERT INTO people (tree_id, id, data, updated_at, updated_by, deleted)
       SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.data'), ?, ?, 0 FROM json_each(?) WHERE true
       ON CONFLICT(tree_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at,
         updated_by = excluded.updated_by, deleted = 0`,
      [treeId, now, userId, JSON.stringify(chunk)],
    ]);
    chunk = []; size = 0;
  };
  for (const r of rows) {
    const item = { id: r.id, data: JSON.stringify(r.data) };
    const len = item.data.length + 60;
    if (size + len > 900000) flush();
    chunk.push(item); size += len;
  }
  flush();
  return stmts;
}

export function createApp(getDb, getEnv = () => ({})) {
  const app = new Hono();
  let ready = null;

  async function init(d) {
    await d.batch(SCHEMA.map(s => [s, []]));
    for (const [t, col, def] of ADDED_COLUMNS) {
      try { await d.run(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); } catch { /* already there */ }
    }
    let legacy = false;
    try { await d.first('SELECT tree_id FROM people LIMIT 1', []); } catch { legacy = true; }
    if (legacy) {
      const t = await d.first("SELECT value FROM settings WHERE key = 'title'", []).catch(() => null);
      await d.batch(legacyMigration(newId(), t?.value || 'Family tree', Date.now()));
    }
    await d.batch(INDEXES.map(s => [s, []]));
  }
  const db = async c => {
    const d = getDb(c);
    if (!ready) ready = init(d).catch(e => { ready = null; throw e; });
    await ready;
    return d;
  };

  const env = c => getEnv(c) || {};
  const conf = c => {
    const e = env(c);
    return {
      signup: String(e.ALLOW_SIGNUP ?? 'true').toLowerCase() !== 'false',
      maxTrees: num(e.MAX_TREES_PER_USER, 10),
      maxPeople: num(e.MAX_PEOPLE_PER_TREE, 50000),
      admins: String(e.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
      appUrl: String(e.APP_URL || '').replace(/\/$/, ''),
    };
  };
  const secure = c => c.req.url.startsWith('https:') || c.req.header('x-forwarded-proto') === 'https';
  const ip = c => c.req.header('cf-connecting-ip') || (c.req.header('x-forwarded-for') || '').split(',')[0].trim() || c.req.header('x-real-ip') || 'local';
  const origin = c => conf(c).appUrl || new URL(c.req.url).origin;
  const err = (c, code, status = 400) => c.json({ error: code }, status);
  const country = c => c.req.header('cf-ipcountry') || null;

  // Settings the admin panel can change live (D1 `settings` table); env vars are the defaults.
  async function setting(d, key) {
    const r = await d.first('SELECT value FROM settings WHERE key = ?', [key]).catch(() => null);
    return r ? r.value : null;
  }
  async function signupOpen(c) {
    const v = await setting(c.get('db'), 'signup_open');
    return v === null ? conf(c).signup : v === 'true';
  }
  const secretOf = async (c, envKey, settingKey) => env(c)[envKey] || (await setting(c.get('db'), settingKey)) || '';

  // Cloudflare Turnstile. Skipped (with a log line) until a secret is configured, so a fresh install still works.
  async function humanCheck(c, tokenValue) {
    const secret = await secretOf(c, 'TURNSTILE_SECRET', 'turnstile_secret');
    if (!secret) { console.warn('TURNSTILE_SECRET not set: skipping bot check'); return true; }
    if (!tokenValue) return false;
    try {
      const fd = new FormData();
      fd.append('secret', secret);
      fd.append('response', String(tokenValue).slice(0, 2048));
      const remote = c.req.header('cf-connecting-ip');
      if (remote) fd.append('remoteip', remote);
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: fd });
      const j = await r.json();
      return !!j.success;
    } catch (e) { console.error('turnstile', e); return false; }
  }

  async function mail(c, kind, to, vars) {
    const d = c.get('db');
    const msg = buildMail(kind, vars);
    const res = await sendMail(env(c), await secretOf(c, 'N8N_MAIL_SECRET', 'n8n_mail_secret'), to, msg, kind);
    await d.run('INSERT INTO mail_log (at, kind, to_email, ok, via, error) VALUES (?, ?, ?, ?, ?, ?)',
      [Date.now(), kind, to, res.ok ? 1 : 0, res.via || null, res.error ? S(res.error, 300) : null]).catch(() => {});
    return res.ok;
  }

  const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
  async function sendCode(c, u) {
    const d = c.get('db');
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    await d.run('INSERT OR REPLACE INTO email_codes (user_id, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)',
      [u.id, await sha(u.id + ':' + code), Date.now() + 15 * 60000, Date.now()]);
    return mail(c, 'code', u.email, { lang: u.lang || 'en', name: u.name, code });
  }

  async function tooMany(d, key, max, windowMs) {
    const now = Date.now();
    const r = await d.first('SELECT count, window_start FROM attempts WHERE key = ?', [key]);
    if (!r || now - r.window_start > windowMs) {
      await d.run('INSERT OR REPLACE INTO attempts (key, count, window_start) VALUES (?, 1, ?)', [key, now]);
      return false;
    }
    if (r.count >= max) return true;
    await d.run('UPDATE attempts SET count = count + 1 WHERE key = ?', [key]);
    return false;
  }

  async function startSession(c, d, userId) {
    const t = token(32);
    await d.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [t, userId, Date.now() + SESSION_DAYS * DAY]);
    setCookie(c, 'sid', t, { httpOnly: true, sameSite: 'Lax', secure: secure(c), path: '/', maxAge: SESSION_DAYS * 86400 });
  }

  const isAdmin = (c, u) => u && (u.role === 'admin' || conf(c).admins.includes(u.email));

  app.onError((e, c) => {
    console.error(e);
    return err(c, 'server', 500);
  });

  // JSON-only writes block cross-site form posts (CSRF); SameSite=Lax cookies cover the rest.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !(c.req.header('content-type') || '').includes('application/json')) return err(c, 'json_required', 415);
    const d = await db(c);
    c.set('db', d);
    const sid = getCookie(c, 'sid');
    if (sid) {
      const u = await d.first('SELECT u.id, u.name, u.email, u.role, u.lang, u.verified FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?', [sid, Date.now()]);
      if (u) c.set('user', u);
    }
    await next();
  });

  const signedInAny = async (c, next) => (c.get('user') ? next() : err(c, 'auth_required', 401));
  const signedIn = async (c, next) => {
    const u = c.get('user');
    if (!u) return err(c, 'auth_required', 401);
    if (!u.verified) return err(c, 'not_verified', 403);
    return next();
  };
  const body = async c => { try { return await c.req.json(); } catch { return {}; } };
  const activity = (treeId, userId, action, personId, summary) => [
    'INSERT INTO activity (tree_id, at, user_id, action, person_id, summary) VALUES (?, ?, ?, ?, ?, ?)',
    [treeId, Date.now(), userId, S(action, 20), personId && ID_RE.test(personId) ? personId : null, summary],
  ];

  // ---------- account ----------
  app.get('/api/me', async c => {
    const u = c.get('user');
    const open = await signupOpen(c);
    const turnstileKey = env(c).TURNSTILE_SITE_KEY || null;
    if (!u) {
      const n = await c.get('db').first('SELECT COUNT(*) AS n FROM users', []);
      return c.json({ user: null, signupOpen: open || !n?.n, trees: [], turnstileKey });
    }
    if (!u.verified) {
      return c.json({ user: { id: u.id, name: u.name, email: u.email, lang: u.lang || null, verified: false }, trees: [], signupOpen: open, turnstileKey });
    }
    const trees = await c.get('db').all(
      `SELECT t.id, t.title, m.role, (SELECT COUNT(*) FROM people p WHERE p.tree_id = t.id AND p.deleted = 0) AS people
       FROM tree_members m JOIN trees t ON t.id = m.tree_id WHERE m.user_id = ? ORDER BY t.created_at`, [u.id]);
    return c.json({ user: { id: u.id, name: u.name, email: u.email, lang: u.lang || null, verified: true, admin: !!isAdmin(c, u) }, trees, signupOpen: open, turnstileKey });
  });

  const validAccount = b => {
    const email = S(b.email, 200).trim().toLowerCase();
    const name = S(b.name, 80).trim();
    const password = String(b.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'bad_email' };
    if (!name) return { error: 'bad_name' };
    if (password.length < 8) return { error: 'short_password' };
    return { email, name, password, lang: LANGS.includes(b.lang) ? b.lang : null };
  };

  async function joinInvite(d, inviteToken, userId) {
    const i = await d.first('SELECT * FROM invites WHERE token = ?', [S(inviteToken, 100)]);
    if (!i || i.used_by || i.expires_at < Date.now() || !i.tree_id) return null;
    const cur = await d.first('SELECT role FROM tree_members WHERE tree_id = ? AND user_id = ?', [i.tree_id, userId]);
    const stmts = [['UPDATE invites SET used_by = ? WHERE token = ? AND used_by IS NULL', [userId, i.token]]];
    if (!cur) stmts.push(['INSERT INTO tree_members (tree_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [i.tree_id, userId, i.role, Date.now()]]);
    else if (RANK[i.role] > RANK[cur.role]) stmts.push(['UPDATE tree_members SET role = ? WHERE tree_id = ? AND user_id = ?', [i.role, i.tree_id, userId]]);
    stmts.push(activity(i.tree_id, userId, 'join', null, JSON.stringify({ k: 'act_joined', p: { role: i.role } })));
    await d.batch(stmts);
    return i.tree_id;
  }

  app.post('/api/signup', async c => {
    const d = c.get('db');
    const b = await body(c);
    const n = await d.first('SELECT COUNT(*) AS n FROM users', []);
    const first = !n?.n;
    const open = await signupOpen(c);
    // When public signup is off, people can still join with an invite link.
    if (!open && !first && !b.invite) return err(c, 'signup_closed', 403);
    if (await tooMany(d, 'signup:' + ip(c), 10, 3600000)) return err(c, 'too_many', 429);
    if (!(await humanCheck(c, b.turnstile))) return err(c, 'captcha', 403);
    const a = validAccount(b);
    if (a.error) return err(c, a.error);
    if (await d.first('SELECT id FROM users WHERE email = ?', [a.email])) return err(c, 'email_taken', 409);
    if (b.invite && !open && !first) {
      const i = await d.first('SELECT used_by, expires_at FROM invites WHERE token = ?', [S(b.invite, 100)]);
      if (!i || i.used_by || i.expires_at < Date.now()) return err(c, 'invite_invalid');
    }
    const id = newId();
    const now = Date.now();
    // The very first account (the site owner) skips the email code so a fresh install can't lock itself out.
    await d.run('INSERT INTO users (id, email, name, pass, role, lang, created_at, verified, ip, country, last_login_at, logins) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
      [id, a.email, a.name, await hashPassword(a.password), first ? 'admin' : 'user', a.lang, now, first ? 1 : 0, ip(c), country(c), now]);
    const joined = b.invite ? await joinInvite(d, b.invite, id) : null;
    await startSession(c, d, id);
    let mailed = true;
    if (!first) mailed = await sendCode(c, { id, email: a.email, name: a.name, lang: a.lang });
    return c.json({ ok: true, treeId: joined, verify: !first, mailed });
  });

  app.post('/api/login', async c => {
    const d = c.get('db');
    const b = await body(c);
    const email = S(b.email, 200).trim().toLowerCase();
    if (await tooMany(d, 'login:' + email, 10, 900000) || await tooMany(d, 'loginip:' + ip(c), 40, 900000)) return err(c, 'too_many', 429);
    if (!(await humanCheck(c, b.turnstile))) return err(c, 'captcha', 403);
    const u = await d.first('SELECT * FROM users WHERE email = ?', [email]);
    if (!u || !(await verifyPassword(String(b.password || ''), u.pass))) {
      await new Promise(r => setTimeout(r, 300));
      return err(c, 'bad_login', 401);
    }
    await d.run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
    await d.run('UPDATE users SET last_login_at = ?, logins = logins + 1, country = COALESCE(?, country) WHERE id = ?', [Date.now(), country(c), u.id]);
    await startSession(c, d, u.id);
    const joined = b.invite ? await joinInvite(d, b.invite, u.id) : null;
    return c.json({ ok: true, treeId: joined, verify: !u.verified });
  });

  // Email verification: a 6-digit code, 15 minutes, 5 tries.
  app.post('/api/verify', signedInAny, async c => {
    const d = c.get('db');
    const u = c.get('user');
    if (u.verified) return c.json({ ok: true });
    const code = String((await body(c)).code || '').replace(/\D/g, '').slice(0, 6);
    const r = await d.first('SELECT * FROM email_codes WHERE user_id = ?', [u.id]);
    if (!r || r.expires_at < Date.now()) return err(c, 'bad_code');
    if (r.attempts >= 5) return err(c, 'too_many', 429);
    if (code.length !== 6 || (await sha(u.id + ':' + code)) !== r.code_hash) {
      await d.run('UPDATE email_codes SET attempts = attempts + 1 WHERE user_id = ?', [u.id]);
      return err(c, 'bad_code');
    }
    await d.batch([
      ['UPDATE users SET verified = 1 WHERE id = ?', [u.id]],
      ['DELETE FROM email_codes WHERE user_id = ?', [u.id]],
    ]);
    return c.json({ ok: true });
  });

  app.post('/api/verify/resend', signedInAny, async c => {
    const d = c.get('db');
    const u = c.get('user');
    if (u.verified) return c.json({ ok: true });
    const r = await d.first('SELECT sent_at FROM email_codes WHERE user_id = ?', [u.id]);
    const wait = r ? Math.ceil((r.sent_at + 60000 - Date.now()) / 1000) : 0;
    if (wait > 0) return c.json({ error: 'wait', wait }, 429);
    if (await tooMany(d, 'resend:' + u.id, 8, 3600000)) return err(c, 'too_many', 429);
    return (await sendCode(c, u)) ? c.json({ ok: true }) : err(c, 'mail_failed', 502);
  });

  app.post('/api/logout', async c => {
    const sid = getCookie(c, 'sid');
    if (sid) await c.get('db').run('DELETE FROM sessions WHERE token = ?', [sid]);
    deleteCookie(c, 'sid', { path: '/' });
    return c.json({ ok: true });
  });

  app.patch('/api/me', signedInAny, async c => {
    const b = await body(c);
    const u = c.get('user');
    const name = b.name !== undefined ? S(b.name, 80).trim() : u.name;
    if (!name) return err(c, 'bad_name');
    const lang = b.lang !== undefined ? (LANGS.includes(b.lang) ? b.lang : null) : u.lang;
    await c.get('db').run('UPDATE users SET name = ?, lang = ? WHERE id = ?', [name, lang, u.id]);
    return c.json({ ok: true });
  });

  app.post('/api/password', signedIn, async c => {
    const d = c.get('db');
    const b = await body(c);
    const u = await d.first('SELECT * FROM users WHERE id = ?', [c.get('user').id]);
    if (!(await verifyPassword(String(b.current || ''), u.pass))) return err(c, 'wrong_password');
    if (String(b.next || '').length < 8) return err(c, 'short_password');
    await d.batch([
      ['UPDATE users SET pass = ? WHERE id = ?', [await hashPassword(String(b.next)), u.id]],
      ['DELETE FROM sessions WHERE user_id = ? AND token != ?', [u.id, getCookie(c, 'sid') || '']],
    ]);
    return c.json({ ok: true });
  });

  app.post('/api/forgot', async c => {
    const d = c.get('db');
    const b = await body(c);
    const email = S(b.email, 200).trim().toLowerCase();
    if (await tooMany(d, 'forgot:' + email, 3, 3600000) || await tooMany(d, 'forgotip:' + ip(c), 10, 3600000)) return err(c, 'too_many', 429);
    if (!(await humanCheck(c, b.turnstile))) return err(c, 'captcha', 403);
    const u = await d.first('SELECT id, email, lang FROM users WHERE email = ?', [email]);
    if (u) {
      const t = token(24);
      await d.run('INSERT INTO resets (token, user_id, expires_at) VALUES (?, ?, ?)', [t, u.id, Date.now() + 3600000]);
      await mail(c, 'reset', u.email, { lang: LANGS.includes(b.lang) ? b.lang : u.lang || 'en', link: `${origin(c)}/?reset=${t}` });
    }
    return c.json({ ok: true }); // same answer either way, so emails can't be probed
  });

  app.post('/api/reset', async c => {
    const d = c.get('db');
    const b = await body(c);
    const r = await d.first('SELECT * FROM resets WHERE token = ? AND expires_at > ?', [S(b.token, 100), Date.now()]);
    if (!r) return err(c, 'bad_token');
    if (String(b.password || '').length < 8) return err(c, 'short_password');
    await d.batch([
      ['UPDATE users SET pass = ?, verified = 1 WHERE id = ?', [await hashPassword(String(b.password)), r.user_id]],
      ['DELETE FROM sessions WHERE user_id = ?', [r.user_id]],
      ['DELETE FROM resets WHERE user_id = ? OR expires_at < ?', [r.user_id, Date.now()]],
    ]);
    await startSession(c, d, r.user_id);
    return c.json({ ok: true });
  });

  // ---------- invites (public lookup / accept) ----------
  app.get('/api/invite/:t', async c => {
    const i = await c.get('db').first('SELECT i.role, i.expires_at, i.used_by, t.title FROM invites i JOIN trees t ON t.id = i.tree_id WHERE i.token = ?', [c.req.param('t')]);
    if (!i || i.used_by || i.expires_at < Date.now()) return err(c, 'invite_invalid', 404);
    return c.json({ role: i.role, title: i.title });
  });

  app.post('/api/invite/:t/accept', signedIn, async c => {
    const treeId = await joinInvite(c.get('db'), c.req.param('t'), c.get('user').id);
    return treeId ? c.json({ ok: true, treeId }) : err(c, 'invite_invalid');
  });

  // ---------- trees ----------
  app.post('/api/trees', signedIn, async c => {
    const d = c.get('db');
    const b = await body(c);
    const title = S(b.title, 80).trim();
    if (!title) return err(c, 'bad_title');
    const u = c.get('user');
    const n = await d.first("SELECT COUNT(*) AS n FROM tree_members WHERE user_id = ? AND role = 'owner'", [u.id]);
    if (n.n >= conf(c).maxTrees && !isAdmin(c, u)) return err(c, 'tree_limit', 403);
    const id = newId();
    const now = Date.now();
    await d.batch([
      ['INSERT INTO trees (id, title, created_by, created_at) VALUES (?, ?, ?, ?)', [id, title, u.id, now]],
      ['INSERT INTO tree_members (tree_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [id, u.id, 'owner', now]],
    ]);
    return c.json({ id, title, role: 'owner' });
  });

  // Every /api/t/:tid... route requires membership of that tree.
  const treeAccess = async (c, next) => {
    if (!c.get('user')) return err(c, 'auth_required', 401);
    if (c.get('tree')) return next();
    const tid = c.req.param('tid');
    const m = await c.get('db').first('SELECT m.role, t.title FROM tree_members m JOIN trees t ON t.id = m.tree_id WHERE m.tree_id = ? AND m.user_id = ?', [tid, c.get('user').id]);
    if (!m) return err(c, 'not_member', 404);
    c.set('tree', { id: tid, role: m.role, title: m.title });
    await next();
  };
  app.use('/api/t/:tid', treeAccess);
  app.use('/api/t/:tid/*', treeAccess);

  const need = role => async (c, next) => (RANK[c.get('tree').role] >= RANK[role] ? next() : err(c, 'forbidden', 403));

  app.put('/api/t/:tid/settings', need('owner'), async c => {
    const title = S((await body(c)).title, 80).trim();
    if (!title) return err(c, 'bad_title');
    await c.get('db').run('UPDATE trees SET title = ? WHERE id = ?', [title, c.get('tree').id]);
    return c.json({ ok: true });
  });

  app.delete('/api/t/:tid', need('owner'), async c => {
    const tid = c.get('tree').id;
    await c.get('db').batch([
      ['DELETE FROM people WHERE tree_id = ?', [tid]],
      ['DELETE FROM activity WHERE tree_id = ?', [tid]],
      ['DELETE FROM invites WHERE tree_id = ?', [tid]],
      ['DELETE FROM tree_members WHERE tree_id = ?', [tid]],
      ['DELETE FROM trees WHERE id = ?', [tid]],
    ]);
    return c.json({ ok: true });
  });

  const ownersLeft = async (d, tid, excluding) =>
    (await d.first("SELECT COUNT(*) AS n FROM tree_members WHERE tree_id = ? AND role = 'owner' AND user_id != ?", [tid, excluding])).n;

  app.post('/api/t/:tid/leave', async c => {
    const d = c.get('db');
    const { id: tid, role } = c.get('tree');
    const uid = c.get('user').id;
    if (role === 'owner' && !(await ownersLeft(d, tid, uid))) return err(c, 'last_owner');
    await d.run('DELETE FROM tree_members WHERE tree_id = ? AND user_id = ?', [tid, uid]);
    return c.json({ ok: true });
  });

  // ---------- members & invites ----------
  app.get('/api/t/:tid/members', async c => {
    const owner = c.get('tree').role === 'owner';
    const me = c.get('user').id;
    const rows = await c.get('db').all('SELECT u.id, u.name, u.email, m.role FROM tree_members m JOIN users u ON u.id = m.user_id WHERE m.tree_id = ? ORDER BY m.joined_at', [c.get('tree').id]);
    return c.json({ members: rows.map(r => ({ ...r, email: owner || r.id === me ? r.email : undefined })) });
  });

  app.patch('/api/t/:tid/members/:uid', need('owner'), async c => {
    const d = c.get('db');
    const tid = c.get('tree').id;
    const uid = c.req.param('uid');
    const { role } = await body(c);
    if (!RANK[role]) return err(c, 'bad_role');
    if (uid === c.get('user').id && role !== 'owner' && !(await ownersLeft(d, tid, uid))) return err(c, 'last_owner');
    await d.run('UPDATE tree_members SET role = ? WHERE tree_id = ? AND user_id = ?', [role, tid, uid]);
    return c.json({ ok: true });
  });

  app.delete('/api/t/:tid/members/:uid', need('owner'), async c => {
    const uid = c.req.param('uid');
    if (uid === c.get('user').id) return err(c, 'self_remove');
    await c.get('db').run('DELETE FROM tree_members WHERE tree_id = ? AND user_id = ?', [c.get('tree').id, uid]);
    return c.json({ ok: true });
  });

  app.get('/api/t/:tid/invites', need('owner'), async c => {
    const rows = await c.get('db').all('SELECT token, role, created_at, expires_at FROM invites WHERE tree_id = ? AND used_by IS NULL AND expires_at > ? ORDER BY created_at DESC', [c.get('tree').id, Date.now()]);
    return c.json({ invites: rows });
  });

  app.post('/api/t/:tid/invites', need('owner'), async c => {
    const { role } = await body(c);
    if (!RANK[role]) return err(c, 'bad_role');
    const t = token(18);
    const now = Date.now();
    await c.get('db').run('INSERT INTO invites (token, tree_id, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [t, c.get('tree').id, role, c.get('user').id, now, now + 14 * DAY]);
    return c.json({ token: t, role });
  });

  app.delete('/api/t/:tid/invites/:t', need('owner'), async c => {
    await c.get('db').run('DELETE FROM invites WHERE token = ? AND tree_id = ?', [c.req.param('t'), c.get('tree').id]);
    return c.json({ ok: true });
  });

  // ---------- people ----------
  app.get('/api/t/:tid/people', async c => {
    const tid = c.get('tree').id;
    const since = Math.max(0, +c.req.query('since') || 0);
    const now = Date.now();
    const rows = since
      ? await c.get('db').all('SELECT id, data, updated_at, updated_by, deleted FROM people WHERE tree_id = ? AND updated_at >= ?', [tid, since])
      : await c.get('db').all('SELECT id, data, updated_at, updated_by, deleted FROM people WHERE tree_id = ? AND deleted = 0', [tid]);
    return c.json({
      now, title: c.get('tree').title, role: c.get('tree').role,
      people: rows.map(r => ({ id: r.id, updatedAt: r.updated_at, updatedBy: r.updated_by, deleted: !!r.deleted, ...(r.deleted ? {} : JSON.parse(r.data)) })),
    });
  });

  async function overLimit(c, tid, newIds) {
    const max = conf(c).maxPeople;
    const n = (await c.get('db').first('SELECT COUNT(*) AS n FROM people WHERE tree_id = ? AND deleted = 0', [tid])).n;
    if (n + newIds.length <= max) return false;
    const existing = (await c.get('db').first('SELECT COUNT(*) AS n FROM people WHERE tree_id = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))', [tid, JSON.stringify(newIds)])).n;
    return n + newIds.length - existing > max;
  }

  // One user action = one atomic batch (e.g. delete a person and unlink them everywhere).
  app.post('/api/t/:tid/batch', need('editor'), async c => {
    const tid = c.get('tree').id;
    const b = await body(c);
    const put = Array.isArray(b.put) ? b.put.slice(0, 2000) : [];
    const del = ids(b.del, 2000);
    const rows = [];
    for (const p of put) {
      if (!p || !ID_RE.test(p.id || '')) return err(c, 'bad_id');
      rows.push({ id: p.id, data: cleanPerson(p, p.id) });
    }
    if (rows.length && await overLimit(c, tid, rows.map(r => r.id))) return err(c, 'person_limit', 403);
    const now = Date.now();
    const uid = c.get('user').id;
    const stmts = upsertStatements(tid, rows, now, uid);
    if (del.length) stmts.push([`UPDATE people SET deleted = 1, data = '{}', updated_at = ?, updated_by = ? WHERE tree_id = ? AND id IN (SELECT value FROM json_each(?))`, [now, uid, tid, JSON.stringify(del)]]);
    const sum = cleanSummary(b.summary);
    if (sum) stmts.push(activity(tid, uid, b.action || 'edit', b.personId, sum));
    if (stmts.length) await c.get('db').batch(stmts);
    return c.json({ ok: true, now });
  });

  app.post('/api/t/:tid/import', need('editor'), async c => {
    const { id: tid, role } = c.get('tree');
    const b = await body(c);
    const mode = b.mode === 'replace' ? 'replace' : 'merge';
    if (mode === 'replace' && role !== 'owner') return err(c, 'replace_owner_only', 403);
    const text = String(b.gedcom || '');
    if (!/^\s*﻿?0\s+HEAD/m.test(text)) return err(c, 'not_gedcom');
    const { people } = importGedcom(text, newId);
    if (!people.length) return err(c, 'no_people');
    const max = conf(c).maxPeople;
    if (people.length > max) return err(c, 'person_limit', 403);
    if (mode === 'merge' && await overLimit(c, tid, people.map(p => p.id))) return err(c, 'person_limit', 403);
    const now = Date.now();
    const uid = c.get('user').id;
    const stmts = [];
    if (mode === 'replace') stmts.push([`UPDATE people SET deleted = 1, data = '{}', updated_at = ?, updated_by = ? WHERE tree_id = ? AND deleted = 0`, [now, uid, tid]]);
    stmts.push(...upsertStatements(tid, people.map(p => ({ id: p.id, data: cleanPerson(p, p.id) })), now, uid));
    stmts.push(activity(tid, uid, 'import', null, JSON.stringify({ k: mode === 'replace' ? 'act_replaced' : 'act_imported', p: { n: String(people.length) } })));
    await c.get('db').batch(stmts);
    return c.json({ ok: true, count: people.length, firstId: people[0].id });
  });

  app.get('/api/t/:tid/export.ged', async c => {
    const { id: tid, title } = c.get('tree');
    const rows = await c.get('db').all('SELECT id, data FROM people WHERE tree_id = ? AND deleted = 0', [tid]);
    const text = exportGedcom(rows.map(r => ({ id: r.id, ...JSON.parse(r.data) })));
    const ascii = (title || '').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'family-tree';
    return c.body(text, 200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${ascii}.ged"; filename*=UTF-8''${encodeURIComponent((title || 'family-tree').replace(/[\\/:*?"<>|]/g, ''))}.ged`,
      'cache-control': 'no-store',
    });
  });

  app.get('/api/t/:tid/activity', async c => {
    const rows = await c.get('db').all('SELECT at, user_id, action, person_id, summary FROM activity WHERE tree_id = ? ORDER BY id DESC LIMIT 60', [c.get('tree').id]);
    return c.json({ activity: rows });
  });

  // ---------- site admin ----------
  app.get('/api/admin/stats', signedIn, async c => {
    if (!isAdmin(c, c.get('user'))) return err(c, 'forbidden', 403);
    const d = c.get('db');
    const one = async sql => (await d.first(sql, [])).n;
    const week = Date.now() - 7 * DAY;
    return c.json({
      users: await one('SELECT COUNT(*) AS n FROM users'),
      newUsers7d: (await d.first('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', [week])).n,
      trees: await one('SELECT COUNT(*) AS n FROM trees'),
      people: await one('SELECT COUNT(*) AS n FROM people WHERE deleted = 0'),
      edits7d: (await d.first('SELECT COUNT(*) AS n FROM activity WHERE at > ?', [week])).n,
    });
  });

  app.all('/api/*', c => err(c, 'not_found', 404));
  return app;
}
