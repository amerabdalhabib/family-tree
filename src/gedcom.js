// GEDCOM 5.5.1 import / export.
// People are stored as { id, given, surname, sex, birthDate, birthPlace, deathDate,
// deathPlace, notes, parentIds[], spouseIds[], m: { [spouseId]: { date, place } } }.
// GEDCOM's FAM records are rebuilt from parent pairs and spouse links on export.

function parseTree(text) {
  const root = { tag: 'ROOT', children: [] };
  const stack = [root];
  const lines = String(text).replace(/^﻿/, '').split(/\r\n|\r|\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_]+)(?:\s(.*))?$/);
    if (!m) continue;
    const level = +m[1];
    const node = { level, xref: m[2] || null, tag: m[3].toUpperCase(), value: m[4] ?? '', children: [] };
    while (stack.length > level + 1) stack.pop();
    const parent = stack[stack.length - 1] || root;
    parent.children.push(node);
    stack[level + 1] = node;
    stack.length = level + 2;
  }
  return root.children;
}

const child = (n, tag) => n.children.find(c => c.tag === tag);
const kids = (n, tag) => n.children.filter(c => c.tag === tag);
const val = (n, tag) => (child(n, tag)?.value || '').trim();

function textOf(n) {
  let s = n.value || '';
  for (const c of n.children) {
    if (c.tag === 'CONC') s += c.value;
    else if (c.tag === 'CONT') s += '\n' + c.value;
  }
  return s;
}

function event(n, tag) {
  const e = child(n, tag);
  return e ? { date: val(e, 'DATE'), place: val(e, 'PLAC') } : { date: '', place: '' };
}

/** Parse GEDCOM text into { people: [...] } with fresh ids from makeId(). */
export function importGedcom(text, makeId) {
  const recs = parseTree(text);
  const notesById = {};
  for (const r of recs) if (r.tag === 'NOTE' && r.xref) notesById[r.xref] = textOf(r);

  const idMap = {};
  const people = {};
  for (const r of recs) {
    if (r.tag !== 'INDI' || !r.xref) continue;
    const id = makeId();
    idMap[r.xref] = id;
    const nameNode = child(r, 'NAME');
    let given = '', surname = '';
    if (nameNode) {
      const raw = nameNode.value || '';
      const sm = raw.match(/\/([^/]*)\//);
      surname = (val(nameNode, 'SURN') || (sm ? sm[1] : '')).trim();
      given = (val(nameNode, 'GIVN') || raw.replace(/\/[^/]*\/?/, ' ')).replace(/\s+/g, ' ').trim();
    }
    const nick = nameNode ? val(nameNode, 'NICK') : '';
    const sexRaw = val(r, 'SEX').toUpperCase();
    const b = event(r, 'BIRT'), d = event(r, 'DEAT');
    const notes = kids(r, 'NOTE')
      .map(n => (/^@[^@]+@$/.test(n.value) ? notesById[n.value] || '' : textOf(n)))
      .filter(Boolean).join('\n\n');
    people[id] = {
      id, given, surname, nick,
      sex: sexRaw === 'M' || sexRaw === 'F' ? sexRaw : 'U',
      birthDate: b.date, birthPlace: b.place, deathDate: d.date, deathPlace: d.place,
      notes, parentIds: [], spouseIds: [], m: {},
    };
  }

  for (const r of recs) {
    if (r.tag !== 'FAM') continue;
    const partners = [...kids(r, 'HUSB'), ...kids(r, 'WIFE')].map(n => idMap[n.value]).filter(Boolean);
    const children = kids(r, 'CHIL').map(n => idMap[n.value]).filter(Boolean);
    const marr = event(r, 'MARR');
    if (partners.length === 2) {
      const [a, b] = partners;
      if (!people[a].spouseIds.includes(b)) people[a].spouseIds.push(b);
      if (!people[b].spouseIds.includes(a)) people[b].spouseIds.push(a);
      if (marr.date || marr.place) people[a].m[b] = marr;
    }
    for (const c of children) {
      for (const p of partners) {
        if (people[c].parentIds.length < 2 && !people[c].parentIds.includes(p)) people[c].parentIds.push(p);
      }
    }
  }
  return { people: Object.values(people) };
}

function lineText(level, tag, value) {
  // GEDCOM lines should stay short; split long values with CONC, newlines with CONT.
  const out = [];
  const parts = String(value ?? '').split('\n');
  parts.forEach((part, i) => {
    let first = true;
    let rest = part;
    do {
      const chunk = rest.slice(0, 200);
      rest = rest.slice(200);
      if (i === 0 && first) out.push(`${level} ${tag}${chunk ? ' ' + chunk : ''}`);
      else out.push(`${level + 1} ${first ? 'CONT' : 'CONC'}${chunk ? ' ' + chunk : ''}`);
      first = false;
    } while (rest.length);
  });
  return out;
}

/** Serialize stored people into GEDCOM 5.5.1 text. */
export function exportGedcom(list, { source = 'OpenFamilyTree' } = {}) {
  const byId = new Map(list.map(p => [p.id, p]));
  const xi = new Map();
  list.forEach((p, i) => xi.set(p.id, `@I${i + 1}@`));

  // Families keyed by sorted partner ids.
  const fams = new Map();
  const famFor = ids => {
    const key = [...ids].sort().join('|');
    if (!fams.has(key)) fams.set(key, { partners: [...ids], children: [], marr: null, xref: `@F${fams.size + 1}@` });
    return fams.get(key);
  };
  for (const p of list) {
    for (const s of p.spouseIds || []) {
      if (!byId.has(s)) continue;
      const f = famFor([p.id, s]);
      const mm = (p.m || {})[s];
      if (mm && (mm.date || mm.place)) f.marr = mm;
    }
  }
  for (const p of list) {
    const ps = (p.parentIds || []).filter(x => byId.has(x));
    if (ps.length) famFor(ps).children.push(p.id);
  }

  const famsOf = new Map(), famcOf = new Map();
  for (const f of fams.values()) {
    for (const pid of f.partners) (famsOf.get(pid) || famsOf.set(pid, []).get(pid)).push(f.xref);
    for (const c of f.children) (famcOf.get(c) || famcOf.set(c, []).get(c)).push(f.xref);
  }

  const L = ['0 HEAD', `1 SOUR ${source}`, '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8'];
  for (const p of list) {
    L.push(`0 ${xi.get(p.id)} INDI`);
    const given = (p.given || '').replace(/\//g, ' ').trim();
    const sur = (p.surname || '').replace(/\//g, ' ').trim();
    L.push(`1 NAME ${given}${given ? ' ' : ''}/${sur}/`);
    if (given) L.push(`2 GIVN ${given}`);
    if (sur) L.push(`2 SURN ${sur}`);
    if (p.nick) L.push(`2 NICK ${String(p.nick).replace(/\n/g, ' ')}`);
    L.push(`1 SEX ${p.sex === 'M' || p.sex === 'F' ? p.sex : 'U'}`);
    for (const [tag, d, pl] of [['BIRT', p.birthDate, p.birthPlace], ['DEAT', p.deathDate, p.deathPlace]]) {
      if (!d && !pl) continue;
      L.push(`1 ${tag}`);
      if (d) L.push(`2 DATE ${d}`);
      if (pl) L.push(`2 PLAC ${pl}`);
    }
    if (p.notes) L.push(...lineText(1, 'NOTE', p.notes));
    for (const f of famcOf.get(p.id) || []) L.push(`1 FAMC ${f}`);
    for (const f of famsOf.get(p.id) || []) L.push(`1 FAMS ${f}`);
  }
  for (const f of fams.values()) {
    L.push(`0 ${f.xref} FAM`);
    const ps = f.partners.map(id => byId.get(id));
    // GEDCOM 5.5.1 only has HUSB/WIFE: assign by recorded sex where possible.
    let husb = ps.find(p => p.sex === 'M'), wife = ps.find(p => p !== husb && p.sex === 'F');
    const rest = ps.filter(p => p !== husb && p !== wife);
    if (!husb && rest.length) husb = rest.shift();
    if (!wife && rest.length) wife = rest.shift();
    if (husb) L.push(`1 HUSB ${xi.get(husb.id)}`);
    if (wife) L.push(`1 WIFE ${xi.get(wife.id)}`);
    if (f.marr) {
      L.push('1 MARR');
      if (f.marr.date) L.push(`2 DATE ${f.marr.date}`);
      if (f.marr.place) L.push(`2 PLAC ${f.marr.place}`);
    }
    for (const c of f.children) L.push(`1 CHIL ${xi.get(c)}`);
  }
  L.push('0 TRLR');
  return L.join('\n') + '\n';
}
