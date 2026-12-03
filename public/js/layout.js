// Relationship index and the two tree layouts (family hourglass and whole tree).
export const W = 184, H = 78, GX = 24, U = W + GX, GY = 74, RY = H + GY;

// Years may be typed with Bengali, Devanagari or Arabic-Indic digits.
const DIGIT_BASES = [0x09e6, 0x0966, 0x0660, 0x06f0];
export function asciiDigits(s) {
  return String(s || '').replace(/[০-৯०-९٠-٩۰-۹]/g, ch => {
    const c = ch.charCodeAt(0);
    for (const b of DIGIT_BASES) if (c >= b && c <= b + 9) return String(c - b);
    return ch;
  });
}
export const yearOf = d => (asciiDigits(d).match(/(\d{3,4})(?!.*\d{3,4})/) || [])[1] || '';

export function makeRel(P) {
  const kids = new Map(), sp = new Map();
  const addSp = (a, b) => {
    if (a === b || !P.has(a) || !P.has(b)) return;
    if (!sp.has(a)) sp.set(a, new Set());
    sp.get(a).add(b);
  };
  for (const p of P.values()) {
    for (const par of p.parentIds || []) {
      if (!P.has(par) || par === p.id) continue;
      if (!kids.has(par)) kids.set(par, []);
      kids.get(par).push(p.id);
    }
    for (const s of p.spouseIds || []) { addSp(p.id, s); addSp(s, p.id); }
  }
  const yr = id => +yearOf(P.get(id)?.birthDate) || 9999;
  const byBirth = (a, b) => yr(a) - yr(b);
  for (const l of kids.values()) l.sort(byBirth);
  const parentsOf = id => [...new Set((P.get(id)?.parentIds || []).filter(x => P.has(x) && x !== id))];
  const childrenOf = id => kids.get(id) || [];
  const spousesOf = id => [...(sp.get(id) || [])];
  const siblingsOf = id => {
    const s = new Set();
    for (const p of parentsOf(id)) for (const k of childrenOf(p)) if (k !== id) s.add(k);
    return [...s].sort(byBirth);
  };
  const orderParents = list => {
    if (list.length >= 2) {
      const [a, b] = list;
      return P.get(b)?.sex === 'M' && P.get(a)?.sex !== 'M' ? [b, a] : [a, b];
    }
    if (list.length === 1) return P.get(list[0])?.sex === 'F' ? [null, list[0]] : [list[0], null];
    return [null, null];
  };
  const isDescendant = (x, of) => {
    const seen = new Set(), stack = [of];
    while (stack.length) {
      for (const k of childrenOf(stack.pop())) {
        if (k === x) return true;
        if (!seen.has(k)) { seen.add(k); stack.push(k); }
      }
    }
    return false;
  };
  return { P, parentsOf, childrenOf, spousesOf, siblingsOf, orderParents, byBirth, isDescendant };
}

// Lines from a parent (or couple) down to a row of children, via a horizontal bus.
function famLines(paths, pxs, py, cxs, cy, off = 0) {
  if (!cxs.length || !pxs.length) return;
  let start, sx;
  if (pxs.length >= 2) {
    const a = Math.min(...pxs), b = Math.max(...pxs);
    paths.push(`M${a + W / 2} ${py + H / 2}H${b - W / 2}`);
    sx = (a + b) / 2; start = py + H / 2;
  } else { sx = pxs[0]; start = py + H; }
  const bus = cy - GY / 2 + off;
  const lo = Math.min(sx, ...cxs), hi = Math.max(sx, ...cxs);
  let d = `M${sx} ${start}V${bus}M${lo} ${bus}H${hi}`;
  for (const cx of cxs) d += `M${cx} ${bus}V${cy}`;
  paths.push(d);
}

// Hourglass around one person: grandparents, parents, siblings, partners, children, grandchildren.
export function layoutFamily(R, fid, { ghosts = false } = {}) {
  const nodes = [], paths = [], links = [];
  if (!R.P.has(fid)) return { nodes, paths, links };
  const add = (id, x, y, extra = {}) => nodes.push({ id, x, y, ...extra });
  add(fid, 0, 0, { focus: true });

  const sibs = R.siblingsOf(fid);
  sibs.forEach((s, i) => add(s, -U * (sibs.length - i), 0));
  const sps = R.spousesOf(fid);
  sps.forEach((s, i) => {
    add(s, U * (i + 1), 0);
    paths.push(`M${W / 2} ${H / 2 - 6 * i}H${U * (i + 1) - W / 2}`);
  });

  const pxs = [];
  R.orderParents(R.parentsOf(fid)).forEach((pid, i) => {
    const x = i ? U : -U;
    if (!pid) { if (ghosts) add(null, x, -RY, { ghost: i ? 'mother' : 'father' }); return; }
    add(pid, x, -RY);
    pxs.push(x);
    const gxs = [];
    R.orderParents(R.parentsOf(pid)).forEach((g, j) => {
      if (!g) return;
      const gx = x + (j ? U / 2 : -U / 2);
      add(g, gx, -2 * RY);
      gxs.push(gx);
    });
    famLines(paths, gxs, -2 * RY, [x], -RY);
  });
  if (pxs.length) famLines(paths, pxs, -RY, [0, ...sibs.map((_, i) => -U * (sibs.length - i))], 0);

  const groups = new Map();
  for (const c of R.childrenOf(fid)) {
    const other = R.parentsOf(c).find(x => x !== fid) || '';
    const key = sps.includes(other) ? other : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const order = [...sps.filter(s => groups.has(s)), ...(groups.has('') ? [''] : [])];
  const flat = order.flatMap(k => groups.get(k));
  const width = c => Math.max(1, R.childrenOf(c).length);
  const total = flat.reduce((n, c) => n + width(c), 0);
  let cursor = (U * sps.length) / 2 - (total * U) / 2;
  const cx = {};
  for (const c of flat) {
    const w = width(c);
    cx[c] = cursor + (w * U) / 2;
    cursor += w * U;
    add(c, cx[c], RY);
    const gcs = R.childrenOf(c);
    const gxs = gcs.map((g, j) => cx[c] - ((gcs.length - 1) * U) / 2 + j * U);
    gcs.forEach((g, j) => add(g, gxs[j], 2 * RY));
    famLines(paths, [cx[c]], RY, gxs, 2 * RY);
  }
  order.forEach((k, gi) => {
    const sx = k ? [0, U * (sps.indexOf(k) + 1)] : [0];
    famLines(paths, sx, 0, groups.get(k).map(c => cx[c]), RY, (gi - (order.length - 1) / 2) * 8);
  });
  return { nodes, paths, links };
}

// Everyone at once: each family line is laid out top-down from its earliest ancestors.
// A person who married in sits beside their partner; if they also have parents in the tree,
// they sit under their own parents and a dashed line joins the couple.
export function layoutWhole(R, selected) {
  const nodes = [], paths = [], links = [];
  const pos = new Map(), unitOf = new Map(), placed = new Set();
  const hasParents = id => R.parentsOf(id).length > 0;
  let unitSeq = 0;

  function place(id, depth, x0) {
    const unit = unitSeq++;
    const members = [id];
    placed.add(id);
    for (const s of R.spousesOf(id)) if (!placed.has(s) && !hasParents(s)) { members.push(s); placed.add(s); }
    const kids = [];
    for (const m of members) for (const k of R.childrenOf(m)) if (!placed.has(k) && !kids.includes(k)) kids.push(k);
    kids.sort(R.byBirth);
    kids.forEach(k => placed.add(k));
    let cx = x0;
    for (const k of kids) cx += place(k, depth + 1, cx);
    const childSpan = cx - x0;
    const unitW = members.length * U;
    const width = Math.max(unitW, childSpan);
    const ux = x0 + (width - unitW) / 2;
    const y = depth * RY;
    members.forEach((m, i) => {
      const x = ux + i * U + U / 2;
      pos.set(m, { x, y });
      unitOf.set(m, unit);
      nodes.push({ id: m, x, y, focus: m === selected });
    });
    for (let i = 1; i < members.length; i++) {
      paths.push(`M${pos.get(members[0]).x + W / 2} ${y + H / 2 - 6 * (i - 1)}H${pos.get(members[i]).x - W / 2}`);
    }
    const groups = new Map();
    for (const k of kids) {
      const ps = R.parentsOf(k).filter(p => members.includes(p)).sort();
      const key = ps.join('|');
      if (!groups.has(key)) groups.set(key, { xs: ps.map(p => pos.get(p).x), kids: [] });
      groups.get(key).kids.push(k);
    }
    let gi = 0;
    for (const g of groups.values()) famLines(paths, g.xs, y, g.kids.map(k => pos.get(k).x), y + RY, (gi++ - (groups.size - 1) / 2) * 8);
    return width;
  }

  const all = [...R.P.keys()];
  const marriedIn = id => !hasParents(id) && R.spousesOf(id).some(hasParents);
  const roots = all.filter(id => !hasParents(id) && !marriedIn(id)).sort(R.byBirth);
  let cursor = 0;
  const run = id => { if (!placed.has(id)) cursor += place(id, 0, cursor) + U / 2; };
  roots.forEach(run);
  all.filter(id => !placed.has(id)).sort(R.byBirth).forEach(run); // anything left (unusual data)

  // Partners who ended up in different family lines.
  const done = new Set();
  for (const a of all) {
    for (const b of R.spousesOf(a)) {
      const key = a < b ? a + '|' + b : b + '|' + a;
      if (done.has(key) || unitOf.get(a) === unitOf.get(b)) continue;
      done.add(key);
      const A = pos.get(a), B = pos.get(b);
      if (!A || !B) continue;
      const [l, r] = A.x <= B.x ? [A, B] : [B, A];
      const y1 = l.y + H / 2, y2 = r.y + H / 2, x1 = l.x + W / 2, x2 = r.x - W / 2;
      const lift = Math.min(RY * 0.6, 30 + Math.abs(x2 - x1) * 0.08);
      links.push(`M${x1} ${y1}C${x1 + 40} ${y1 - lift} ${x2 - 40} ${y2 - lift} ${x2} ${y2}`);
    }
  }
  return { nodes, paths, links };
}
