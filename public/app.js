// Open Family Tree — frontend (no build step, no framework).
import { LANGS, detectLang, setLang, getLang, t, tn, fmtNum, fmtYear, relTime, fmtDate, applyStatic } from './js/i18n.js';
import { W, H, makeRel, layoutFamily, layoutWhole, yearOf } from './js/layout.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RANK = { viewer: 1, editor: 2, owner: 3 };
const DEMO = !!window.__FT_DEMO;
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let ME = null, TREES = [], TREE = null, ROLE = 'viewer', canEdit = false, SIGNUP_OPEN = true;
const P = new Map();          // people by id (current tree)
let R = makeRel(P);           // relationship index, rebuilt on each render
const MEMBERS = new Map();    // user id -> { name, role }
let focusId = null, since = 0, pollTimer = null;
let VIEW = store.get('ft-view') === 'whole' ? 'whole' : 'family';
let T = { x: 0, y: 0, k: 1 }, LAYOUT = { nodes: [], paths: [], links: [] };

// ---------- helpers ----------
async function api(path, { method = 'GET', body } = {}) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body || {}); }
  let r;
  try { r = await fetch(path, opt); } catch { throw Object.assign(new Error(t('err_network')), { status: 0 }); }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(errText(j.error, j)), { status: r.status, code: j.error, wait: j.wait });
  return j;
}
const errText = (code, j = {}) => { const s = t('err_' + (code || 'server'), { s: fmtNum(j.wait || 60) }); return s.startsWith('err_') ? t('err_server') : s; };
const tapi = (path, opt) => api(`/api/t/${encodeURIComponent(TREE.id)}${path}`, opt);
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => el.classList.remove('on'), 3400);
}
const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : Math.random().toString(36).slice(2) + Date.now().toString(36));
const clone = o => JSON.parse(JSON.stringify(o));
const fullName = p => `${p?.given || ''} ${p?.surname || ''}`.trim() || t('unnamed');
const trunc = (s, n) => (s = String(s || ''), [...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
function years(p) {
  const b = fmtYear(yearOf(p.birthDate)), d = fmtYear(yearOf(p.deathDate));
  return b && d ? `${b} – ${d}` : b ? t('born_short', { y: b }) : d ? t('died_short', { y: d }) : '';
}
const who = id => (id === ME?.id ? t('you') : MEMBERS.get(id)?.name || t('someone'));
const roleName = r => t('role_' + r);
const marriage = (a, b) => (P.get(a)?.m || {})[b] || (P.get(b)?.m || {})[a] || null;
const sum = (k, p = {}) => ({ k, p });
const icon = id => `<svg class="ic"><use href="#i-${id}"/></svg>`;

// ---------- tree drawing ----------
function cardSvg(n) {
  const tx = `translate(${n.x - W / 2} ${n.y})`;
  if (n.ghost) {
    const label = t(n.ghost === 'father' ? 'add_father' : 'add_mother');
    return `<g class="card ghost" data-ghost="${n.ghost}" transform="${tx}" tabindex="0" role="button" aria-label="${esc(label)}">
      <rect class="bg" width="${W}" height="${H}" rx="12"/><text x="${W / 2}" y="${H / 2 + 5}" text-anchor="middle">+ ${esc(label)}</text></g>`;
  }
  const p = P.get(n.id);
  const tip = fullName(p) + (p.nick ? ` (${p.nick})` : '') + (years(p) ? ` · ${years(p)}` : '');
  return `<g class="card sex-${esc(p.sex || 'U')}${n.focus ? ' focus' : ''}" data-id="${esc(p.id)}" transform="${tx}" tabindex="0" role="button" aria-label="${esc(tip)}">
    <title>${esc(tip)}</title>
    <rect class="bg" width="${W}" height="${H}" rx="12"/>
    <circle class="dot" cx="17" cy="22" r="4.5"/>
    <text class="nm" x="30" y="27">${esc(trunc(p.given || (p.surname ? '' : t('unnamed')), 18))}</text>
    <text class="sn" x="30" y="46">${esc(trunc([p.surname, p.nick && !p.surname ? `“${p.nick}”` : ''].filter(Boolean).join(' '), 21))}</text>
    <text class="yr" x="30" y="65">${esc(years(p))}</text></g>`;
}

function applyT() { $('#view').setAttribute('transform', `translate(${T.x} ${T.y}) scale(${T.k})`); }
function bounds() {
  const ns = LAYOUT.nodes;
  return { x0: Math.min(...ns.map(n => n.x)) - W / 2, x1: Math.max(...ns.map(n => n.x)) + W / 2, y0: Math.min(...ns.map(n => n.y)), y1: Math.max(...ns.map(n => n.y)) + H };
}
function fit() {
  const svg = $('#svg'), cw = svg.clientWidth, ch = svg.clientHeight;
  if (!LAYOUT.nodes.length || !cw) return;
  const b = bounds();
  const k = Math.max(VIEW === 'whole' ? 0.08 : 0.3, Math.min(1, (cw - 48) / (b.x1 - b.x0), (ch - 80) / (b.y1 - b.y0)));
  T = { k, x: cw / 2 - k * (b.x0 + b.x1) / 2, y: (ch + 30) / 2 - k * (b.y0 + b.y1) / 2 };
  applyT();
}
function centerOn(id) {
  const n = LAYOUT.nodes.find(x => x.id === id);
  const svg = $('#svg');
  if (!n || !svg.clientWidth) return;
  T.k = Math.max(T.k, 0.6);
  T.x = svg.clientWidth / 2 - T.k * n.x;
  T.y = svg.clientHeight / 2 - T.k * (n.y + H / 2);
  applyT();
}
function zoomAt(f, px, py) {
  const k = Math.max(0.05, Math.min(2.5, T.k * f));
  T.x = px - (px - T.x) * (k / T.k);
  T.y = py - (py - T.y) * (k / T.k);
  T.k = k;
  applyT();
}

// ---------- rendering ----------
function render({ refit = false } = {}) {
  R = makeRel(P);
  $('#count').textContent = tn('people', P.size);
  if (focusId && !P.has(focusId)) { focusId = null; refit = true; }
  if (!focusId && P.size) { focusId = pickStart(); refit = true; }
  if (focusId && TREE) store.set('ft-focus-' + TREE.id, focusId);
  LAYOUT = VIEW === 'whole' ? layoutWhole(R, focusId) : layoutFamily(R, focusId, { ghosts: canEdit });
  $('#view').innerHTML = `<g class="lines">${LAYOUT.paths.map(d => `<path d="${d}"/>`).join('')}</g><g class="links">${LAYOUT.links.map(d => `<path d="${d}"/>`).join('')}</g>${LAYOUT.nodes.map(cardSvg).join('')}`;
  document.querySelectorAll('.viewsw button').forEach(b => b.classList.toggle('on', b.dataset.view === VIEW));
  renderEmpty();
  renderPanel();
  if (refit) requestAnimationFrame(fit);
}
function pickStart() {
  const saved = TREE && store.get('ft-focus-' + TREE.id);
  if (saved && P.has(saved)) return saved;
  let best = null, score = -1;
  for (const p of P.values()) {
    const s = R.parentsOf(p.id).length + R.childrenOf(p.id).length + R.spousesOf(p.id).length;
    if (s > score) { best = p.id; score = s; }
  }
  return best;
}
function setFocus(id, { center = true } = {}) {
  if (!P.has(id)) return;
  focusId = id;
  if (VIEW === 'whole') { render(); if (center) centerOn(id); }
  else render({ refit: true });
}
function setView(v) {
  VIEW = v;
  store.set('ft-view', v);
  render({ refit: true });
}

function renderEmpty() {
  const e = $('#empty');
  e.hidden = P.size > 0;
  if (P.size) return;
  e.innerHTML = canEdit
    ? `<div class="box"><svg class="logo big" viewBox="0 0 32 32"><circle cx="16" cy="12" r="10"/><rect x="14" y="18" width="4" height="12" rx="2"/></svg>
       <h2>${esc(t('empty_title'))}</h2><p class="muted">${esc(t('empty_lead'))}</p>
       <div class="row"><button class="pbtn main" data-e="add">${esc(t('add_first'))}</button><button class="pbtn" data-e="import">${esc(t('import_gedcom'))}</button><button class="pbtn" data-e="sample">${esc(t('try_sample'))}</button></div></div>`
    : `<div class="box"><h2>${esc(t('empty_viewer_title'))}</h2><p class="muted">${esc(t('empty_viewer_lead'))}</p></div>`;
}

function chip(id, rel, extra = '') {
  const p = P.get(id);
  const sub = [years(p), p.birthPlace].filter(Boolean).map(x => `<bdi>${esc(x)}</bdi>`).join(' · ');
  return `<div class="chip"><button class="go" data-go="${esc(id)}"><b><bdi>${esc(fullName(p))}</bdi></b>${sub ? `<small>${sub}</small>` : ''}</button>${extra}${canEdit && rel ? `<button class="x" data-unlink="${rel}:${esc(id)}" aria-label="${esc(t('remove_link'))}" title="${esc(t('remove_link'))}">×</button>` : ''}</div>`;
}
function section(title, items, rel, addBtns, raw = false) {
  const body = items.length ? `<div class="chips">${items.map(x => (raw ? x : chip(x, rel))).join('')}</div>` : `<p class="none">${esc(t('none_recorded'))}</p>`;
  return `<h3>${esc(title)}</h3>${body}${canEdit && addBtns ? `<div class="add-row">${addBtns}</div>` : ''}`;
}
function renderPanel() {
  const el = $('#panel');
  const p = P.get(focusId);
  if (!p) {
    el.innerHTML = `<h2>${esc(TREE?.title || '')}</h2><p class="muted">${esc(canEdit ? t('panel_empty_editor') : t('panel_empty_viewer'))}</p>`;
    return;
  }
  const ev = (label, d, pl) => (d || pl ? `<div>${esc(label)} <bdi>${esc([d, pl].filter(Boolean).join(', '))}</bdi></div>` : '');
  const sps = R.spousesOf(p.id);
  const spChips = sps.map(s => {
    const m = marriage(p.id, s);
    const mtxt = m && (m.date || m.place) ? t('married_short', { d: [m.date, m.place].filter(Boolean).join(', ') }) : canEdit ? t('add_marriage') : '';
    const mbtn = mtxt ? (canEdit ? `<button class="mar" data-mar="${esc(s)}">${esc(trunc(mtxt, 28))}</button>` : `<span class="mar">${esc(trunc(mtxt, 28))}</span>`) : '';
    return chip(s, 'spouse', mbtn);
  });
  const nPar = R.parentsOf(p.id).length;
  const btn = (k, label) => `<button data-new="${k}">+ ${esc(label)}</button>`;
  el.innerHTML = `
    <h2><bdi>${esc(fullName(p))}</bdi></h2>
    ${p.nick ? `<p class="nick">${esc(t('known_as', { nick: p.nick }))}</p>` : ''}
    <div class="life">${ev(t('born'), p.birthDate, p.birthPlace)}${ev(t('died'), p.deathDate, p.deathPlace)}${!p.birthDate && !p.birthPlace && !p.deathDate && !p.deathPlace ? `<div>${esc(t('no_dates'))}</div>` : ''}</div>
    ${canEdit ? `<div class="tools"><button class="pbtn main" data-a="edit">${esc(t('edit_details'))}</button><button class="pbtn" data-a="link">${esc(t('link_existing'))}</button><button class="pbtn danger" data-a="delete">${esc(t('delete'))}</button></div>` : ''}
    ${VIEW === 'whole' ? `<div class="tools"><button class="pbtn sm" data-a="family">${esc(t('show_family_view'))}</button></div>` : ''}
    ${section(t('parents'), R.parentsOf(p.id), 'parent', nPar < 2 ? btn('parent', t('add_parent')) : '')}
    ${section(t('partners'), spChips, null, btn('spouse', t('add_partner')), true)}
    ${section(t('children'), R.childrenOf(p.id), 'child', btn('child', t('add_child')))}
    ${section(t('siblings'), R.siblingsOf(p.id), null, nPar ? btn('sibling', t('add_sibling')) : '')}
    ${p.notes ? `<h3>${esc(t('notes'))}</h3><p class="notes">${esc(p.notes)}</p>` : ''}
    <p class="meta">${p.updatedAt ? esc(t('last_edited', { who: who(p.updatedBy), when: relTime(p.updatedAt) })) : ''}</p>`;
}

function setPanel(open) {
  $('#stage').classList.toggle('closed', !open);
  $('#panelBtn').classList.toggle('on', open);
  store.set('ft-panel', open ? 'open' : 'closed');
}

// ---------- saving ----------
async function commit({ put = [], del = [], summary, action = 'edit', personId }) {
  const backup = new Map([...put.map(p => [p.id, P.get(p.id)]), ...del.map(id => [id, P.get(id)])]);
  for (const p of put) P.set(p.id, { ...p, updatedAt: Date.now(), updatedBy: ME.id });
  for (const id of del) P.delete(id);
  render();
  try {
    await tapi('/batch', { method: 'POST', body: { put, del, summary, action, personId } });
  } catch (e) {
    for (const [id, old] of backup) old ? P.set(id, old) : P.delete(id);
    render();
    toast(e.message);
    if (e.status === 403 && e.code === 'forbidden') { canEdit = false; applyRole(); render(); }
    return false;
  }
  sync();
  return true;
}
const withField = (id, f) => { const p = clone(P.get(id)); f(p); return p; };

async function unlink(kind, other) {
  const p = P.get(focusId), o = P.get(other);
  const names = { name: fullName(o), of: fullName(p) };
  if (kind === 'parent') {
    await commit({ put: [withField(p.id, x => { x.parentIds = x.parentIds.filter(i => i !== other); })], summary: sum('act_unlinked_parent', names), personId: p.id });
  } else if (kind === 'child') {
    await commit({ put: [withField(other, x => { x.parentIds = x.parentIds.filter(i => i !== p.id); })], summary: sum('act_unlinked_child', names), personId: p.id });
  } else if (kind === 'spouse') {
    const strip = (a, b) => withField(a, x => { x.spouseIds = (x.spouseIds || []).filter(i => i !== b); if (x.m) delete x.m[b]; });
    await commit({ put: [strip(p.id, other), strip(other, p.id)], summary: sum('act_unlinked_partner', names), personId: p.id });
  }
}

function linkOps(rel, a, b) {
  const A = clone(P.get(a)), B = clone(P.get(b));
  if (a === b) return t('err_link_self');
  if (rel === 'parent') {
    if (R.parentsOf(a).includes(b)) return t('err_already_linked');
    if (R.parentsOf(a).length >= 2) return t('err_two_parents', { name: fullName(A) });
    if (R.isDescendant(b, a)) return t('err_own_ancestor');
    A.parentIds = [...R.parentsOf(a), b];
    return [A];
  }
  if (rel === 'child') {
    if (R.parentsOf(b).includes(a)) return t('err_already_linked');
    if (R.parentsOf(b).length >= 2) return t('err_two_parents', { name: fullName(B) });
    if (R.isDescendant(a, b)) return t('err_own_ancestor');
    B.parentIds = [...R.parentsOf(b), a];
    return [B];
  }
  if (rel === 'spouse') {
    if (R.spousesOf(a).includes(b)) return t('err_already_linked');
    A.spouseIds = [...new Set([...(A.spouseIds || []), b])];
    B.spouseIds = [...new Set([...(B.spouseIds || []), a])];
    return [A, B];
  }
  return t('err_server');
}

async function deletePerson(id) {
  const p = P.get(id);
  if (!(await confirmDlg(t('delete_q', { name: fullName(p) }), t('delete_lead', { name: fullName(p) }), t('delete')))) return;
  const put = [];
  for (const q of P.values()) {
    if (q.id === id) continue;
    if ((q.parentIds || []).includes(id) || (q.spouseIds || []).includes(id) || (q.m && q.m[id])) {
      put.push(withField(q.id, x => { x.parentIds = (x.parentIds || []).filter(i => i !== id); x.spouseIds = (x.spouseIds || []).filter(i => i !== id); if (x.m) delete x.m[id]; }));
    }
  }
  const next = R.parentsOf(id)[0] || R.spousesOf(id)[0] || R.childrenOf(id)[0] || null;
  if (await commit({ put, del: [id], summary: sum('act_deleted', { name: fullName(p) }), action: 'delete' })) {
    focusId = next;
    render({ refit: VIEW === 'family' });
  }
}

// ---------- dialogs ----------
const dlg = $('#dlg'), dform = $('#dlgForm');
function openDlg(html, onSubmit, onReady) {
  dform.innerHTML = html;
  dform.onclick = null;
  dform.onchange = null;
  dform.onsubmit = async e => {
    e.preventDefault();
    const btn = dform.querySelector('[type=submit]');
    if (btn) btn.disabled = true;
    try { if ((await onSubmit(new FormData(dform), e.submitter)) !== false) dlg.close(); }
    catch (err) { toast(err.message); }
    finally { if (btn) btn.disabled = false; }
  };
  dform.querySelectorAll('[data-close]').forEach(b => (b.onclick = () => dlg.close()));
  if (!dlg.open) dlg.showModal();
  onReady && onReady();
  const first = dform.querySelector('input:not([type=hidden]):not([type=radio]):not([readonly]),select,textarea');
  if (first) first.focus();
}
const footer = (ok, cancel = t('cancel')) => `<div class="foot"><button type="button" class="pbtn" data-close>${esc(cancel)}</button>${ok ? `<button type="submit" class="pbtn main">${esc(ok)}</button>` : ''}</div>`;
function confirmDlg(title, text, label) {
  return new Promise(res => {
    let done = false;
    openDlg(`<h2>${esc(title)}</h2><p>${esc(text)}</p>${footer(label)}`, () => { done = true; res(true); });
    dlg.addEventListener('close', () => { if (!done) res(false); }, { once: true });
  });
}
const v = (fd, k) => String(fd.get(k) || '').trim();

function personForm(p = {}, relIn = null) {
  const F = P.get(focusId);
  const rel = relIn === 'father' || relIn === 'mother' ? 'parent' : relIn;
  const titles = { parent: 'title_add_parent', spouse: 'title_add_partner', child: 'title_add_child', sibling: 'title_add_sibling' };
  const title = p.id ? t('title_edit', { name: fullName(p) }) : rel ? t(titles[rel], { name: fullName(F) }) : t('title_add_person');
  const sx = p.sex || (relIn === 'father' ? 'M' : relIn === 'mother' ? 'F' : 'U');
  let extra = '';
  if (rel === 'child') {
    const sps = R.spousesOf(F.id);
    extra = `<label class="f">${esc(t('other_parent'))}<select name="other"><option value="">${esc(t('not_known'))}</option>${sps.map((s, i) => `<option value="${esc(s)}" ${i === 0 ? 'selected' : ''}>${esc(fullName(P.get(s)))}</option>`).join('')}</select></label>`;
  }
  if (rel === 'parent') {
    const ex = R.parentsOf(F.id)[0];
    if (ex) extra = `<label class="chk"><input type="checkbox" name="partner" checked> ${esc(t('partner_of', { name: fullName(P.get(ex)) }))}</label>`;
  }
  if (rel === 'spouse') {
    extra = `<div class="grid2"><label class="f">${esc(t('marriage_date'))}<input name="mdate" placeholder="${esc(t('date_example'))}"></label><label class="f">${esc(t('marriage_place'))}<input name="mplace"></label></div>`;
  }
  const sur = p.surname ?? (rel === 'child' || rel === 'sibling' ? F?.surname : '');
  return `<h2>${esc(title)}</h2>
    <div class="grid2"><label class="f">${esc(t('given_names'))}<input name="given" value="${esc(p.given)}" autocomplete="off"></label>
    <label class="f">${esc(t('surname'))}<input name="surname" value="${esc(sur)}" autocomplete="off"></label></div>
    <div class="grid2"><label class="f">${esc(t('nickname'))}<input name="nick" value="${esc(p.nick)}" autocomplete="off" placeholder="${esc(t('nickname_ph'))}"></label>
    <label class="f">${esc(t('sex'))}<select name="sex"><option value="M" ${sx === 'M' ? 'selected' : ''}>${esc(t('male'))}</option><option value="F" ${sx === 'F' ? 'selected' : ''}>${esc(t('female'))}</option><option value="U" ${sx === 'U' ? 'selected' : ''}>${esc(t('unknown'))}</option></select></label></div>
    <div class="grid2"><label class="f">${esc(t('birth_date'))}<input name="birthDate" value="${esc(p.birthDate)}" placeholder="${esc(t('date_example'))}"></label>
    <label class="f">${esc(t('birth_place'))}<input name="birthPlace" value="${esc(p.birthPlace)}"></label>
    <label class="f">${esc(t('death_date'))}<input name="deathDate" value="${esc(p.deathDate)}"></label>
    <label class="f">${esc(t('death_place'))}<input name="deathPlace" value="${esc(p.deathPlace)}"></label></div>
    <p class="hint">${esc(t('date_hint'))}</p>
    ${extra}
    <label class="f">${esc(t('notes'))}<textarea name="notes">${esc(p.notes)}</textarea></label>
    ${footer(t('save'))}`;
}
const readPerson = fd => ({ given: v(fd, 'given'), surname: v(fd, 'surname'), nick: v(fd, 'nick'), sex: v(fd, 'sex') || 'U', birthDate: v(fd, 'birthDate'), birthPlace: v(fd, 'birthPlace'), deathDate: v(fd, 'deathDate'), deathPlace: v(fd, 'deathPlace'), notes: String(fd.get('notes') || '') });

function editPerson() {
  const p = P.get(focusId);
  openDlg(personForm(p), async fd => {
    const np = { ...clone(p), ...readPerson(fd) };
    await commit({ put: [np], summary: sum('act_edited', { name: fullName(np) }), personId: p.id });
  });
}

function newPerson(rel = null) {
  const F = P.get(focusId);
  const realRel = rel === 'father' || rel === 'mother' ? 'parent' : rel;
  openDlg(personForm({}, rel), async fd => {
    const np = { id: uid(), ...readPerson(fd), parentIds: [], spouseIds: [], m: {} };
    if (!np.given && !np.surname && !np.nick) { toast(t('err_need_name')); return false; }
    const put = [np];
    const names = { name: fullName(np), of: F ? fullName(F) : '' };
    let summary = sum('act_added', names);
    if (realRel === 'parent') {
      const f = clone(F);
      const ex = R.parentsOf(F.id)[0];
      f.parentIds = [...R.parentsOf(F.id), np.id].slice(0, 2);
      put.push(f);
      if (ex && fd.get('partner')) {
        np.spouseIds.push(ex);
        put.push(withField(ex, x => { x.spouseIds = [...new Set([...(x.spouseIds || []), np.id])]; }));
      }
      summary = sum('act_added_parent', names);
    } else if (realRel === 'spouse') {
      np.spouseIds.push(F.id);
      const md = v(fd, 'mdate'), mp = v(fd, 'mplace');
      if (md || mp) np.m[F.id] = { date: md, place: mp };
      put.push(withField(F.id, x => { x.spouseIds = [...new Set([...(x.spouseIds || []), np.id])]; }));
      summary = sum('act_added_partner', names);
    } else if (realRel === 'child') {
      np.parentIds = [F.id, v(fd, 'other')].filter(Boolean);
      summary = sum('act_added_child', names);
    } else if (realRel === 'sibling') {
      np.parentIds = R.parentsOf(F.id);
      summary = sum('act_added_sibling', names);
    }
    const ok = await commit({ put, summary, action: 'add', personId: np.id });
    if (ok && !realRel) setFocus(np.id);
  });
}

function editMarriage(other) {
  const m = marriage(focusId, other) || {};
  const a = P.get(focusId), b = P.get(other);
  openDlg(`<h2>${esc(t('marriage_of', { a: fullName(a), b: fullName(b) }))}</h2>
    <div class="grid2"><label class="f">${esc(t('date'))}<input name="date" value="${esc(m.date)}" placeholder="${esc(t('date_example'))}"></label><label class="f">${esc(t('place'))}<input name="place" value="${esc(m.place)}"></label></div>
    ${footer(t('save'))}`, async fd => {
    const date = v(fd, 'date'), place = v(fd, 'place');
    const A = withField(a.id, x => { x.m = x.m || {}; if (date || place) x.m[other] = { date, place }; else delete x.m[other]; });
    const B = withField(other, x => { if (x.m) delete x.m[a.id]; });
    await commit({ put: [A, B], summary: sum('act_marriage', { name: fullName(a), of: fullName(b) }), personId: a.id });
  });
}

function linkExisting() {
  const F = P.get(focusId);
  openDlg(`<h2>${esc(t('link_title', { name: fullName(F) }))}</h2>
    <label class="f">${esc(t('link_rel', { name: F.given || fullName(F) }))}<select name="rel" id="lrel"><option value="parent">${esc(t('rel_parent'))}</option><option value="spouse">${esc(t('rel_partner'))}</option><option value="child">${esc(t('rel_child'))}</option></select></label>
    <label class="f">${esc(t('find_person'))}<input id="lq" placeholder="${esc(t('type_name'))}" autocomplete="off"></label>
    <div id="llist" class="list"></div>
    ${footer(null, t('close'))}`, () => {}, () => {
    const draw = () => {
      const q = $('#lq').value.trim().toLowerCase();
      const list = [...P.values()].filter(p => p.id !== F.id && (!q || `${fullName(p)} ${p.nick || ''}`.toLowerCase().includes(q))).sort((a, b) => fullName(a).localeCompare(fullName(b), getLang())).slice(0, 40);
      $('#llist').innerHTML = list.length ? list.map(p => `<button type="button" class="pick" data-pick="${esc(p.id)}"><b>${esc(fullName(p))}</b> <small>${esc([years(p), p.birthPlace].filter(Boolean).join(' · '))}</small></button>`).join('') : `<p class="none">${esc(t('no_matches'))}</p>`;
    };
    $('#lq').oninput = draw;
    $('#llist').onclick = async e => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      const rel = $('#lrel').value, other = b.dataset.pick;
      const ops = linkOps(rel, F.id, other);
      if (typeof ops === 'string') return toast(ops);
      dlg.close();
      await commit({ put: ops, summary: sum({ parent: 'act_linked_parent', spouse: 'act_linked_partner', child: 'act_linked_child' }[rel], { name: fullName(P.get(other)), of: fullName(F) }), personId: F.id });
    };
    draw();
  });
}

function importDlg() {
  const owner = ROLE === 'owner';
  openDlg(`<h2>${esc(t('import_gedcom'))}</h2>
    <p class="muted">${esc(t('import_lead'))}</p>
    <label class="f">${esc(t('gedcom_file'))}<input type="file" name="file" accept=".ged,.gedcom,text/plain" required></label>
    <label class="chk"><input type="radio" name="mode" value="merge" checked> ${esc(t('import_merge'))}</label>
    ${owner ? `<label class="chk"><input type="radio" name="mode" value="replace"> ${esc(t('import_replace'))}</label>` : ''}
    ${footer(t('import'))}`, async fd => {
    const f = fd.get('file');
    if (!f || !f.size) { toast(t('err_choose_file')); return false; }
    const mode = fd.get('mode');
    const text = await f.text();
    if (mode === 'replace' && P.size && !(await confirmDlg(t('replace_q'), t('replace_lead', { n: fmtNum(P.size) }), t('replace_btn')))) return false;
    toast(t('importing'));
    const r = await tapi('/import', { method: 'POST', body: { gedcom: text, mode } });
    if (dlg.open) dlg.close();
    toast(tn('imported_n', r.count));
    await sync(true);
    setFocus(r.firstId);
  });
}

async function loadSample() {
  const r = await tapi('/import', { method: 'POST', body: { gedcom: SAMPLE, mode: 'merge' } });
  toast(t('sample_added', { n: fmtNum(r.count) }));
  await sync(true);
  focusId = null;
  render({ refit: true });
}

function exportTree() {
  location.href = `/api/t/${encodeURIComponent(TREE.id)}/export.ged`;
}

async function membersDlg() {
  const owner = ROLE === 'owner';
  const [{ members }, inv] = await Promise.all([tapi('/members'), owner ? tapi('/invites') : { invites: [] }]);
  MEMBERS.clear();
  for (const m of members) MEMBERS.set(m.id, m);
  const roleSel = m => `<select data-role="${esc(m.id)}" aria-label="${esc(t('role'))}">${['viewer', 'editor', 'owner'].map(r => `<option ${m.role === r ? 'selected' : ''} value="${r}">${esc(roleName(r))}</option>`).join('')}</select>`;
  openDlg(`<h2>${esc(t('members'))}</h2>
    <p class="muted">${esc(t('roles_lead'))}</p>
    <div class="list">${members.map(m => `<div class="item"><div class="grow"><b>${esc(m.name)}</b>${m.id === ME.id ? ` (${esc(t('you'))})` : ''}<small>${esc(m.email || '')}</small></div>
      ${owner && m.id !== ME.id ? `${roleSel(m)}<button type="button" class="pbtn danger sm" data-rm="${esc(m.id)}">${esc(t('remove'))}</button>` : `<small>${esc(roleName(m.role))}</small>`}</div>`).join('')}</div>
    ${owner ? `<h3>${esc(t('invite_someone'))}</h3><p class="hint">${esc(t('invite_lead'))}</p>
      <div class="tools"><button type="button" class="pbtn main" data-inv="editor">${esc(t('invite_editor'))}</button><button type="button" class="pbtn" data-inv="viewer">${esc(t('invite_viewer'))}</button></div>
      <div id="invOut"></div>
      ${inv.invites.length ? `<h3>${esc(t('open_invites'))}</h3><div class="list">${inv.invites.map(i => `<div class="item"><div class="grow">${esc(roleName(i.role))}<small>${esc(t('expires', { date: fmtDate(i.expires_at) }))}</small></div><button type="button" class="pbtn sm" data-copy="${esc(i.token)}">${esc(t('copy_link'))}</button><button type="button" class="pbtn danger sm" data-revoke="${esc(i.token)}">${esc(t('revoke'))}</button></div>`).join('')}</div>` : ''}` : ''}
    ${footer(null, t('done'))}`, () => {}, () => {
    const link = tok => `${location.origin}/?invite=${encodeURIComponent(tok)}`;
    const copy = async tok => { try { await navigator.clipboard.writeText(link(tok)); toast(t('link_copied')); } catch { toast(t('copy_manually')); } };
    dform.onclick = async e => {
      const b = e.target.closest('button');
      if (!b) return;
      try {
        if (b.dataset.inv) {
          const r = await tapi('/invites', { method: 'POST', body: { role: b.dataset.inv } });
          const msg = t('invite_message', { title: TREE.title, link: link(r.token) });
          $('#invOut').innerHTML = `<div class="link-out"><input readonly value="${esc(link(r.token))}" aria-label="${esc(t('invite_link'))}"><button type="button" class="pbtn main" data-copy="${esc(r.token)}">${esc(t('copy'))}</button></div>
            <p class="hint">${esc(t('share_via'))} <a href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a> · <a href="mailto:?subject=${encodeURIComponent(TREE.title)}&body=${encodeURIComponent(msg)}">${esc(t('email'))}</a></p>`;
          $('#invOut input').select();
        } else if (b.dataset.copy) copy(b.dataset.copy);
        else if (b.dataset.revoke) { await tapi('/invites/' + encodeURIComponent(b.dataset.revoke), { method: 'DELETE' }); membersDlg(); }
        else if (b.dataset.rm) {
          const name = MEMBERS.get(b.dataset.rm)?.name || '';
          if (await confirmDlg(t('remove_q', { name }), t('remove_lead'), t('remove'))) {
            await tapi('/members/' + encodeURIComponent(b.dataset.rm), { method: 'DELETE' });
            membersDlg();
          }
        }
      } catch (err) { toast(err.message); }
    };
    dform.onchange = async e => {
      const s = e.target.closest('[data-role]');
      if (!s) return;
      try { await tapi('/members/' + encodeURIComponent(s.dataset.role), { method: 'PATCH', body: { role: s.value } }); toast(t('role_updated')); }
      catch (err) { toast(err.message); }
    };
  });
}

function activityText(a) {
  let s;
  try { s = JSON.parse(a.summary); } catch { return a.summary || ''; }
  if (!s || !s.k) return a.summary || '';
  const p = { ...s.p };
  if (p.role) p.role = roleName(p.role);
  if (p.n) p.n = fmtNum(+p.n);
  return t(s.k, p);
}
async function activityDlg() {
  const { activity } = await tapi('/activity');
  if (activity.some(a => a.user_id && !MEMBERS.has(a.user_id))) await loadMembers();
  openDlg(`<h2>${esc(t('recent_changes'))}</h2>
    <div class="list">${activity.length ? activity.map(a => `<div class="act"><b>${esc(who(a.user_id))}</b> ${esc(activityText(a))}${a.person_id && P.has(a.person_id) ? ` <button type="button" class="pbtn sm" data-goto="${esc(a.person_id)}">${esc(t('view'))}</button>` : ''}<br><small>${esc(relTime(a.at))}</small></div>`).join('') : `<p class="none">${esc(t('no_changes'))}</p>`}</div>
    ${footer(null, t('close'))}`, () => {}, () => {
    dform.onclick = e => { const b = e.target.closest('[data-goto]'); if (b) { dlg.close(); setFocus(b.dataset.goto); } };
  });
}

function treeTitleDlg(rename) {
  openDlg(`<h2>${esc(rename ? t('rename_tree') : t('new_tree'))}</h2><label class="f">${esc(t('tree_name'))}<input name="title" value="${esc(rename ? TREE.title : '')}" maxlength="80" placeholder="${esc(t('tree_name_ph'))}"></label>
    ${footer(rename ? t('save') : t('create'))}`, async fd => {
    const title = v(fd, 'title');
    if (!title) { toast(t('err_bad_title')); return false; }
    if (rename) {
      await tapi('/settings', { method: 'PUT', body: { title } });
      TREE.title = title;
      setTitle();
    } else {
      const r = await api('/api/trees', { method: 'POST', body: { title } });
      TREES.push({ ...r, people: 0 });
      await openTree(r.id);
    }
  });
}
async function deleteOrLeave() {
  if (ROLE === 'owner') {
    if (!(await confirmDlg(t('delete_tree_q', { title: TREE.title }), t('delete_tree_lead', { n: fmtNum(P.size) }), t('delete_tree')))) return;
    await api(`/api/t/${encodeURIComponent(TREE.id)}`, { method: 'DELETE' });
  } else {
    if (!(await confirmDlg(t('leave_tree_q', { title: TREE.title }), t('leave_tree_lead'), t('leave_tree')))) return;
    await tapi('/leave', { method: 'POST' });
  }
  TREE = null;
  boot();
}
function profileDlg() {
  openDlg(`<h2>${esc(t('your_name'))}</h2><label class="f">${esc(t('name'))}<input name="name" value="${esc(ME.name)}" maxlength="80"></label>${footer(t('save'))}`, async fd => {
    await api('/api/me', { method: 'PATCH', body: { name: v(fd, 'name') } });
    ME.name = v(fd, 'name');
    setUser();
  });
}
function passwordDlg() {
  openDlg(`<h2>${esc(t('change_password'))}</h2>
    <label class="f">${esc(t('current_password'))}<input type="password" name="current" autocomplete="current-password" required></label>
    <label class="f">${esc(t('new_password'))}<input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
    ${footer(t('change_password'))}`, async fd => {
    await api('/api/password', { method: 'POST', body: { current: fd.get('current'), next: fd.get('next') } });
    toast(t('password_changed'));
  });
}
async function adminDlg() {
  const s = await api('/api/admin/stats');
  const cell = (n, k) => `<div><b>${esc(fmtNum(n))}</b><span>${esc(t(k))}</span></div>`;
  openDlg(`<h2>${esc(t('site_stats'))}</h2><div class="stats">${cell(s.users, 'stat_users')}${cell(s.newUsers7d, 'stat_new_users')}${cell(s.trees, 'stat_trees')}${cell(s.people, 'stat_people')}${cell(s.edits7d, 'stat_edits')}</div>${footer(null, t('close'))}`, () => {});
}

// ---------- theme (auto / light / dark) ----------
function getTheme() { return store.get('ft-theme') || 'auto'; }
function setTheme(v) {
  store.set('ft-theme', v);
  if (v === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = v;
  paintTheme();
}
function paintTheme() {
  const v = getTheme();
  document.querySelectorAll('[data-theme-set]').forEach(b => b.classList.toggle('on', b.dataset.themeSet === v));
  const ab = $('#authThemeBtn use');
  if (ab) ab.setAttribute('href', '#i-' + (v === 'light' ? 'sun' : v === 'dark' ? 'moon' : 'auto'));
}

// ---------- menus ----------
function closeMenus(except) { document.querySelectorAll('.menu').forEach(m => { if (m !== except) m.hidden = true; }); }
function toggleMenu(menu) { const open = menu.hidden; closeMenus(); menu.hidden = !open; }
function langMenuHtml() {
  return LANGS.map(l => `<button data-lang="${l.code}" class="${l.code === getLang() ? 'on' : ''}" lang="${l.code}"><span>${esc(l.name)}</span>${l.code === getLang() ? icon('check') : ''}</button>`).join('');
}
function treeMenuHtml() {
  const items = TREES.map(tr => `<button data-tree="${esc(tr.id)}" class="${tr.id === TREE?.id ? 'on' : ''}">${tr.id === TREE?.id ? icon('check') : '<span class="ic"></span>'}<span>${esc(tr.title)}</span><span class="sub">${esc(roleName(tr.role))}</span></button>`).join('');
  return `${items}<hr><button data-tm="new">${icon('plus')}<span>${esc(t('new_tree'))}</span></button>
    ${ROLE === 'owner' ? `<button data-tm="rename"><span class="ic"></span><span>${esc(t('rename_tree'))}</span></button><button data-tm="delete"><span class="ic"></span><span>${esc(t('delete_tree'))}</span></button>` : `<button data-tm="leave"><span class="ic"></span><span>${esc(t('leave_tree'))}</span></button>`}`;
}
async function changeLang(code) {
  await setLang(code);
  closeMenus();
  if (ME) { api('/api/me', { method: 'PATCH', body: { lang: code } }).catch(() => {}); setTitle(); setUser(); render(); }
  else if (showAuth.last) showAuth(...showAuth.last);
  $('#authLangName').textContent = LANGS.find(l => l.code === code).name;
}

// ---------- sync ----------
let syncing = false;
async function sync(full = false) {
  if (!TREE || (syncing && !full)) return;
  syncing = true;
  const tid = TREE.id;
  try {
    const r = await tapi(`/people?since=${full ? 0 : since}`);
    if (!TREE || TREE.id !== tid) return;
    if (full) P.clear();
    let changed = full, unknown = false;
    for (const p of r.people) {
      const cur = P.get(p.id);
      if (p.deleted) { if (cur) { P.delete(p.id); changed = true; } continue; }
      if (!cur || cur.updatedAt !== p.updatedAt || cur.updatedBy !== p.updatedBy) { P.set(p.id, p); changed = true; }
      if (p.updatedBy && !MEMBERS.has(p.updatedBy)) unknown = true;
    }
    if (r.title !== TREE.title || r.role !== ROLE) { TREE.title = r.title; ROLE = r.role; canEdit = RANK[ROLE] >= RANK.editor; applyRole(); setTitle(); changed = true; }
    since = r.now - 5000; // small overlap so concurrent writes are never missed
    if (unknown) await loadMembers();
    if (changed) render();
  } catch (e) {
    if (e.status === 401) location.reload();
    if (e.code === 'not_member') { TREE = null; boot(); }
  } finally { syncing = false; }
}
async function loadMembers() {
  try { const { members } = await tapi('/members'); MEMBERS.clear(); for (const m of members) MEMBERS.set(m.id, m); } catch {}
}

// ---------- search ----------
function searchResults() {
  const q = $('#q').value.trim().toLowerCase();
  const box = $('#results');
  if (!q) { box.hidden = true; return []; }
  const list = [...P.values()].filter(p => `${fullName(p)} ${p.nick || ''} ${p.birthPlace || ''} ${p.deathPlace || ''}`.toLowerCase().includes(q)).sort((a, b) => fullName(a).localeCompare(fullName(b), getLang())).slice(0, 12);
  box.innerHTML = list.length ? list.map(p => `<button data-go="${esc(p.id)}">${esc(fullName(p))}${p.nick ? ` (${esc(p.nick)})` : ''}<small>${esc([years(p), p.birthPlace].filter(Boolean).join(' · '))}</small></button>`).join('') : `<p class="none" style="padding:10px">${esc(t('no_matches'))}</p>`;
  box.hidden = false;
  return list;
}

// ---------- bot check (Cloudflare Turnstile) ----------
// Invisible unless Cloudflare is unsure; then it shows a small check box in the form.
let TS_KEY = null, tsReady = null;
function loadTurnstile() {
  if (!TS_KEY || DEMO) return Promise.resolve(false);
  if (!tsReady) tsReady = new Promise(res => {
    window.__tsLoaded = () => res(true);
    const j = document.createElement('script');
    j.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__tsLoaded';
    j.async = true; j.onerror = () => res(false);
    document.head.appendChild(j);
  });
  return tsReady;
}
function mountTurnstile(box) {
  const st = { token: '', id: null, waiters: [] };
  loadTurnstile().then(ok => {
    if (!ok || !window.turnstile || !box.isConnected) return;
    st.id = turnstile.render(box, {
      sitekey: TS_KEY, appearance: 'interaction-only', language: getLang(),
      theme: document.documentElement.dataset.theme || 'auto',
      callback: v => { st.token = v; st.waiters.splice(0).forEach(f => f(v)); },
      'expired-callback': () => { st.token = ''; },
      'error-callback': () => { st.token = ''; st.waiters.splice(0).forEach(f => f('')); },
    });
  });
  st.get = () => (!TS_KEY || DEMO) ? Promise.resolve('') : st.token ? Promise.resolve(st.token)
    : new Promise(res => { st.waiters.push(res); setTimeout(() => res(st.token), 12000); });
  st.reset = () => { st.token = ''; if (st.id !== null && window.turnstile) turnstile.reset(st.id); };
  return st;
}

// ---------- auth screens ----------
function showAuth(mode, info = {}) {
  showAuth.last = [mode, info];
  $('#app').hidden = true;
  $('#auth').hidden = false;
  const f = $('#authForm');
  $('#authErr').textContent = '';
  clearInterval(showAuth.timer);
  const field = (n, label, type = 'text', ac = '', val = '') => `<label class="f">${esc(label)}<input name="${n}" type="${type}" autocomplete="${ac}" value="${esc(val)}" required></label>`;
  const sw = (k, mode2) => `<button type="button" data-sw="${mode2}">${esc(t(k))}</button>`;
  const set = (title, lead, html) => { $('#authTitle').textContent = title; $('#authLead').textContent = lead; f.innerHTML = html; };
  const ts = '<div class="ts" id="tsBox"></div>';
  if (mode === 'signup') {
    set(info.title ? t('join_title', { title: info.title }) : t('signup_title'), info.title ? t('join_lead', { role: roleName(info.role) }) : t('signup_lead'),
      `${field('name', t('your_name'), 'text', 'name')}${field('email', t('email'), 'email', 'email')}${field('password', t('password_new_hint'), 'password', 'new-password')}
       ${ts}<button class="pbtn main">${esc(info.title ? t('join_btn') : t('create_account'))}</button><p class="switch">${esc(t('have_account'))} ${sw('sign_in', 'login')}</p>`);
  } else if (mode === 'forgot') {
    set(t('forgot_title'), t('forgot_lead'), `${field('email', t('email'), 'email', 'email')}${ts}<button class="pbtn main">${esc(t('send_link'))}</button><p class="switch">${sw('back_sign_in', 'login')}</p>`);
  } else if (mode === 'reset') {
    set(t('reset_title'), t('reset_lead'), `${field('password', t('password_new_hint'), 'password', 'new-password')}<button class="pbtn main">${esc(t('save_password'))}</button>`);
  } else if (mode === 'verify') {
    set(t('verify_title'), t('verify_lead', { email: info.email || ME?.email || '' }),
      `<label class="f">${esc(t('code'))}<input name="code" class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" required placeholder="••••••"></label>
       <button class="pbtn main">${esc(t('verify_btn'))}</button>
       <p class="switch"><button type="button" id="resendBtn" data-resend>${esc(t('resend'))}</button></p>
       <p class="switch">${sw('wrong_email', 'logout')}</p>`);
  } else if (mode === 'welcome') {
    set(t('welcome_title', { name: ME.name }), t('welcome_lead'), `${field('title', t('tree_name'), 'text', 'off', '')}<button class="pbtn main">${esc(t('create_tree'))}</button><p class="switch">${sw('sign_out', 'logout')}</p>`);
    f.querySelector('input').placeholder = t('tree_name_ph');
  } else {
    set(info.title ? t('join_title', { title: info.title }) : t('sign_in_title'), info.title ? t('join_signin_lead') : t('sign_in_lead'),
      `${field('email', t('email'), 'email', 'email')}${field('password', t('password'), 'password', 'current-password')}${ts}<button class="pbtn main">${esc(t('sign_in'))}</button>
       <p class="switch">${sw('forgot_link', 'forgot')}</p>${SIGNUP_OPEN || info.invite ? `<p class="switch">${esc(t('no_account'))} ${sw('create_account', 'signup')}</p>` : ''}`);
  }
  const human = f.querySelector('#tsBox') ? mountTurnstile(f.querySelector('#tsBox')) : null;
  f.querySelectorAll('[data-sw]').forEach(b => b.addEventListener('click', async () => {
    if (b.dataset.sw === 'logout') { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.href = '/'; return; }
    showAuth(b.dataset.sw, info);
  }));
  // Resend countdown on the verify screen.
  const rb = f.querySelector('[data-resend]');
  if (rb) {
    let left = info.wait ?? 60;
    const tick = () => {
      rb.disabled = left > 0;
      rb.textContent = left > 0 ? t('resend_in', { s: fmtNum(left) }) : t('resend');
      left--;
    };
    tick();
    showAuth.timer = setInterval(tick, 1000);
    rb.onclick = async () => {
      try { await api('/api/verify/resend', { method: 'POST' }); toast(t('code_sent')); left = 60; tick(); }
      catch (e) { if (e.code === 'wait') { left = e.wait || 60; tick(); } else $('#authErr').textContent = e.message; }
    };
  }
  f.onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(f));
    const btn = f.querySelector('.pbtn.main');
    btn.disabled = true;
    $('#authErr').textContent = '';
    try {
      let r = {};
      const turnstile = human ? await human.get() : '';
      if (mode === 'signup') r = await api('/api/signup', { method: 'POST', body: { ...fd, lang: getLang(), invite: info.invite, turnstile } });
      else if (mode === 'login') r = await api('/api/login', { method: 'POST', body: { ...fd, invite: info.invite, turnstile } });
      else if (mode === 'forgot') { await api('/api/forgot', { method: 'POST', body: { ...fd, lang: getLang(), turnstile } }); $('#authLead').textContent = t('forgot_sent'); f.innerHTML = ''; return; }
      else if (mode === 'reset') await api('/api/reset', { method: 'POST', body: { token: info.token, password: fd.password } });
      else if (mode === 'verify') await api('/api/verify', { method: 'POST', body: { code: fd.code } });
      else if (mode === 'welcome') { r = await api('/api/trees', { method: 'POST', body: { title: fd.title } }); r.treeId = r.id; }
      history.replaceState(null, '', r.treeId ? `/t/${r.treeId}` : '/');
      if (r.verify) {
        showAuth('verify', { email: fd.email, treeId: r.treeId });
        if (r.mailed === false) $('#authErr').textContent = t('err_mail_failed');
        return;
      }
      boot(r.treeId || info.treeId);
    } catch (err) { $('#authErr').textContent = err.message; human?.reset(); }
    finally { btn.disabled = false; }
  };
  f.querySelector('input')?.focus();
}

function setTitle() {
  $('#title').textContent = TREE?.title || '';
  document.title = TREE?.title ? `${TREE.title} · ${t('app_name')}` : t('app_name');
  const tr = TREES.find(x => x.id === TREE?.id);
  if (tr) tr.title = TREE.title;
}
function setUser() {
  $('#userBtn').textContent = ([...(ME.name || '?').trim()][0] || '?').toUpperCase();
  $('#menuWho').textContent = `${ME.name} · ${ME.email}`;
}
function applyRole() {
  document.querySelectorAll('.edit-only').forEach(e => (e.hidden = !canEdit));
  document.querySelectorAll('.admin-only').forEach(e => (e.hidden = !ME?.admin));
}

async function openTree(id) {
  const tr = TREES.find(x => x.id === id) || TREES[0];
  TREE = { id: tr.id, title: tr.title };
  ROLE = tr.role;
  canEdit = RANK[ROLE] >= RANK.editor;
  store.set('ft-tree', tr.id);
  if (DEMO) window.__FT_CURRENT = TREE;
  if (!DEMO && location.pathname !== `/t/${tr.id}`) history.replaceState(null, '', `/t/${tr.id}`);
  P.clear(); MEMBERS.clear(); focusId = null; since = 0;
  setTitle(); applyRole();
  $('#app').hidden = false; $('#auth').hidden = true;
  await loadMembers();
  await sync(true);
  render({ refit: true });
}

async function boot(preferTree) {
  let me;
  try { me = await api('/api/me'); }
  catch { document.body.innerHTML = `<p style="padding:24px">${esc(t('err_network'))}</p>`; return; }
  SIGNUP_OPEN = me.signupOpen;
  TS_KEY = me.turnstileKey || null;
  const qs = new URLSearchParams(location.search);
  const invite = qs.get('invite'), reset = qs.get('reset');
  if (reset) return showAuth('reset', { token: reset });
  if (!me.user) {
    if (invite) {
      try { const i = await api('/api/invite/' + encodeURIComponent(invite)); return showAuth('signup', { invite, role: i.role, title: i.title }); }
      catch (e) { showAuth('login'); $('#authErr').textContent = e.message; return; }
    }
    return showAuth(SIGNUP_OPEN && !store.get('ft-has-account') ? 'signup' : 'login');
  }
  store.set('ft-has-account', '1');
  ME = me.user;
  if (!me.user.verified) return showAuth('verify', { email: me.user.email, wait: 0 });
  TREES = me.trees;
  if (me.user.lang && me.user.lang !== getLang() && !store.get('ft-lang')) await setLang(me.user.lang);
  if (invite) {
    try { const r = await api(`/api/invite/${encodeURIComponent(invite)}/accept`, { method: 'POST' }); return boot(r.treeId); }
    catch (e) { toast(e.message); history.replaceState(null, '', '/'); }
  }
  setUser();
  if (!TREES.length) return showAuth('welcome');
  const fromPath = (location.pathname.match(/^\/t\/([A-Za-z0-9_-]+)/) || [])[1];
  const want = [preferTree, fromPath, store.get('ft-tree')].find(id => id && TREES.some(x => x.id === id));
  await openTree(want || TREES[0].id);
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) sync(); }, 8000);
}

// ---------- events ----------
{
  const svg = $('#svg');
  let drag = null, moved = false;
  svg.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, tx: T.x, ty: T.y, id: e.pointerId }; moved = false; });
  svg.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) > 5) { moved = true; svg.setPointerCapture(drag.id); svg.classList.add('dragging'); }
    if (moved) { T.x = drag.tx + dx; T.y = drag.ty + dy; applyT(); }
  });
  const end = () => { drag = null; svg.classList.remove('dragging'); };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  const activate = target => {
    const c = target.closest('.card');
    if (!c) return;
    if (c.dataset.ghost) newPerson(c.dataset.ghost);
    else if (c.dataset.id) setFocus(c.dataset.id, { center: false });
  };
  svg.addEventListener('click', e => { if (moved) { moved = false; return; } activate(e.target); });
  svg.addEventListener('dblclick', e => { const c = e.target.closest('.card[data-id]'); if (c && VIEW === 'whole') { focusId = c.dataset.id; setView('family'); } });
  svg.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(e.target); } });
  const mid = () => [svg.clientWidth / 2, svg.clientHeight / 2];
  $('#zoomIn').onclick = () => zoomAt(1.25, ...mid());
  $('#zoomOut').onclick = () => zoomAt(0.8, ...mid());
  $('#zoomFit').onclick = fit;
  let lastSize = '';
  new ResizeObserver(() => {
    const s = `${svg.clientWidth}x${svg.clientHeight}`;
    if (s !== lastSize) { lastSize = s; fit(); }
  }).observe($('#canvas'));
  document.querySelectorAll('.viewsw button').forEach(b => (b.onclick = () => setView(b.dataset.view)));
  $('#panelBtn').onclick = () => setPanel($('#stage').classList.contains('closed'));
  setPanel(store.get('ft-panel') !== 'closed');

  $('#panel').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.go) setFocus(b.dataset.go);
    else if (b.dataset.unlink) { const [k, id] = b.dataset.unlink.split(':'); unlink(k, id); }
    else if (b.dataset.new) newPerson(b.dataset.new);
    else if (b.dataset.mar) editMarriage(b.dataset.mar);
    else if (b.dataset.a === 'edit') editPerson();
    else if (b.dataset.a === 'link') linkExisting();
    else if (b.dataset.a === 'delete') deletePerson(focusId);
    else if (b.dataset.a === 'family') setView('family');
  });
  $('#empty').addEventListener('click', e => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    if (b.dataset.e === 'add') newPerson();
    if (b.dataset.e === 'import') importDlg();
    if (b.dataset.e === 'sample') { b.disabled = true; loadSample().catch(err => { toast(err.message); b.disabled = false; }); }
  });
  $('#addBtn').onclick = () => newPerson();

  const q = $('#q');
  const pick = id => { setFocus(id); q.value = ''; $('#results').hidden = true; };
  q.addEventListener('input', searchResults);
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const l = searchResults(); if (l[0]) pick(l[0].id); }
    if (e.key === 'Escape') { q.value = ''; $('#results').hidden = true; }
  });
  $('#results').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) pick(b.dataset.go); });

  $('#treeBtn').onclick = e => { e.stopPropagation(); $('#treeMenu').innerHTML = treeMenuHtml(); toggleMenu($('#treeMenu')); };
  $('#moreBtn').onclick = e => { e.stopPropagation(); toggleMenu($('#moreMenu')); };
  $('#userBtn').onclick = e => { e.stopPropagation(); toggleMenu($('#userMenu')); };
  $('#langBtn').onclick = e => { e.stopPropagation(); $('#langMenu').innerHTML = langMenuHtml(); toggleMenu($('#langMenu')); };
  $('#authLangBtn').onclick = e => { e.stopPropagation(); $('#authLangMenu').innerHTML = langMenuHtml(); toggleMenu($('#authLangMenu')); };
  document.addEventListener('click', e => {
    if (!e.target.closest('.menuwrap')) closeMenus();
    if (!e.target.closest('.search')) $('#results').hidden = true;
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
  document.addEventListener('click', async e => {
    const b = e.target.closest('.menu button');
    if (!b) return;
    closeMenus();
    try {
      if (b.dataset.lang) return changeLang(b.dataset.lang);
      if (b.dataset.tree) { if (b.dataset.tree !== TREE?.id) await openTree(b.dataset.tree); return; }
      const m = b.dataset.m || b.dataset.tm;
      if (m === 'import') importDlg();
      if (m === 'export') exportTree();
      if (m === 'members') await membersDlg();
      if (m === 'activity') await activityDlg();
      if (m === 'profile') profileDlg();
      if (m === 'password') passwordDlg();
      if (m === 'admin') await adminDlg();
      if (m === 'logout') { await api('/api/logout', { method: 'POST' }); location.href = '/'; }
      if (m === 'new') treeTitleDlg(false);
      if (m === 'rename') treeTitleDlg(true);
      if (m === 'delete' || m === 'leave') await deleteOrLeave();
    } catch (err) { toast(err.message); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ME) sync(); });
  document.querySelectorAll('[data-theme-set]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); setTheme(b.dataset.themeSet); }));
  $('#authThemeBtn').onclick = () => setTheme({ auto: 'light', light: 'dark', dark: 'auto' }[getTheme()]);
  paintTheme();
}

// Fictional sample family, loaded only when an editor asks for it.
const SAMPLE = `0 HEAD
1 SOUR OpenFamilyTree
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Moinuddin /Rahman/
1 SEX M
1 BIRT
2 DATE 1890
2 PLAC Comilla
1 DEAT
2 DATE 1960
0 @I2@ INDI
1 NAME Jahanara /Begum/
1 SEX F
1 BIRT
2 DATE ABT 1898
1 DEAT
2 DATE 1975
0 @I3@ INDI
1 NAME Abdul Karim /Rahman/
2 NICK Montu
1 SEX M
1 BIRT
2 DATE 4 JAN 1921
2 PLAC Comilla
1 DEAT
2 DATE 1998
2 PLAC Dhaka
1 NOTE Schoolteacher. Moved the family to Dhaka in 1952.
0 @I4@ INDI
1 NAME Rokeya /Begum/
1 SEX F
1 BIRT
2 DATE 1928
1 DEAT
2 DATE 2010
2 PLAC Dhaka
0 @I5@ INDI
1 NAME Habib /Rahman/
2 NICK Tutul
1 SEX M
1 BIRT
2 DATE 2 JUN 1950
2 PLAC Comilla
0 @I6@ INDI
1 NAME Nasreen /Akter/
1 SEX F
1 BIRT
2 DATE 1953
2 PLAC Dhaka
0 @I7@ INDI
1 NAME Farida /Khatun/
1 SEX F
1 BIRT
2 DATE 1955
2 PLAC Sylhet
0 @I14@ INDI
1 NAME Abdul Majid /Chowdhury/
1 SEX M
1 BIRT
2 DATE 1925
2 PLAC Sylhet
0 @I8@ INDI
1 NAME Kamal /Hossain/
1 SEX M
1 BIRT
2 DATE 1949
0 @I9@ INDI
1 NAME Tanvir /Rahman/
1 SEX M
1 BIRT
2 DATE 1980
2 PLAC Dhaka
0 @I10@ INDI
1 NAME Sadia /Rahman/
1 SEX F
1 BIRT
2 DATE 1984
2 PLAC Dhaka
0 @I11@ INDI
1 NAME Rafi /Hossain/
1 SEX M
1 BIRT
2 DATE 1978
0 @I12@ INDI
1 NAME Ayesha /Siddiqua/
1 SEX F
1 BIRT
2 DATE 1985
0 @I13@ INDI
1 NAME Zara /Rahman/
1 SEX F
1 BIRT
2 DATE 2015
2 PLAC Dhaka
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
0 @F2@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 MARR
2 DATE 1947
2 PLAC Comilla
1 CHIL @I5@
1 CHIL @I6@
0 @F6@ FAM
1 HUSB @I14@
1 CHIL @I7@
0 @F3@ FAM
1 HUSB @I5@
1 WIFE @I7@
1 MARR
2 DATE 1977
1 CHIL @I9@
1 CHIL @I10@
0 @F4@ FAM
1 HUSB @I8@
1 WIFE @I6@
1 CHIL @I11@
0 @F5@ FAM
1 HUSB @I9@
1 WIFE @I12@
1 CHIL @I13@
0 TRLR
`;

// Start.
setLang(detectLang()).then(() => {
  $('#authLangName').textContent = LANGS.find(l => l.code === getLang()).name;
  boot();
});
