// Minerva · Analytics tab (style C: the research note)
//
// Everything is computed in the browser from /api/dashboard-data, so the tab costs
// no extra Firestore reads. Every member-level dot is anonymous: tooltips show numbers,
// never names (analytics are for planning, not for profiling individuals). Each chart
// ends with a plain-English "What it says" line, written from the data, and says so
// honestly when there isn't enough data yet.
//
// Methods: Pearson correlation, Jaccard similarity of attendee sets, PCA on each
// member's share of attendance by category (power iteration with deflation),
// Kaplan–Meier survival with Greenwood 95% intervals, Lorenz curve and Gini
// coefficient, and a Poisson forecast (exponentially weighted mean) backtested
// one step ahead against the plain historical average.

const NS = 'http://www.w3.org/2000/svg';
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const lin = (d0, d1, r0, r1) => v => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
const pct = x => Math.round(x * 100) + '%';
const DAY = 86400000;

function pearson(x, y) {
  const mx = mean(x), my = mean(y);
  let n = 0, a = 0, b = 0;
  x.forEach((v, i) => { n += (v - mx) * (y[i] - my); a += (v - mx) ** 2; b += (y[i] - my) ** 2; });
  return a && b ? n / Math.sqrt(a * b) : 0;
}
const strength = r => (Math.abs(r) >= 0.5 ? 'strongly' : Math.abs(r) >= 0.3 ? 'moderately' : 'weakly');

/* ---------- tiny SVG builder; tooltips use charts.js' data-tip-title / data-tip ---------- */
function svg(w, h, label) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.setAttribute('class', 'an-svg'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', label);
  return s;
}
function el(p, tag, a = {}, txt) {
  const e = document.createElementNS(NS, tag);
  for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]);
  if (txt != null) e.textContent = txt;
  p.appendChild(e); return e;
}
const tipOn = (node, title, lines) => { node.setAttribute('data-tip-title', title); node.setAttribute('data-tip', lines.filter(Boolean).join('\n')); node.style.cursor = 'default'; };
const ramp = t => { const s = [[18, 31, 34], [31, 151, 166], [184, 224, 227]], i = t < 0.5 ? 0 : 1, f = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return `rgb(${s[i].map((v, k) => Math.round(v + (s[i + 1][k] - v) * f)).join(',')})`; };

/* ---------- shape the chapter's data once ---------- */
export function prepare(D) {
  const today = new Date().toISOString().slice(0, 10);
  const held = D.events.filter(e => e.date <= today && D.perEvent[e.id]).slice().sort((a, b) => a.date.localeCompare(b.date));
  const start = held.length ? Date.parse(held[0].date) : 0;
  const week = d => (Date.parse(d) - start) / (7 * DAY);
  const heldIds = new Set(held.map(e => e.id));
  const cats = D.categories.filter(c => held.some(e => e.categoryId === c.id));
  const members = D.members.filter(m => m.paid).map(m => {
    const evs = D.byMember[m.id].events.filter(id => heldIds.has(id)).map(id => D.evById[id]).sort((a, b) => a.date.localeCompare(b.date));
    const byCat = cats.map(c => evs.filter(e => e.categoryId === c.id).length);
    return { id: m.id, events: evs.length, points: D.byMember[m.id].points, byCat, breadth: byCat.filter(Boolean).length,
      join: evs.length ? week(evs[0].date) : null, last: evs.length ? week(evs[evs.length - 1].date) : null,
      active: evs.length ? week(evs[evs.length - 1].date) - week(evs[0].date) : 0, eventIds: new Set(evs.map(e => e.id)) };
  });
  return { D, held, cats, members, attended: members.filter(m => m.events > 0), week, lastWeek: held.length ? week(held[held.length - 1].date) : 0 };
}

const card = (id, title, method, says) => `<section class="card an-card" id="an-${id}">
  <div class="card-h"><span class="eyebrow">${title}</span><span class="an-method">${method}</span></div>
  <div class="an-plot"></div><p class="an-says"><span class="tag">What it says</span><span class="txt">${says || ''}</span></p></section>`;
const notEnough = (host, need) => { host.querySelector('.an-plot').innerHTML = `<p class="faint" style="font-size:13.5px;padding:24px 0">Not enough data yet: ${esc(need)}</p>`; host.querySelector('.an-says').hidden = true; };
const say = (host, html) => { host.querySelector('.an-says .txt').innerHTML = html; };

export function shell(mode = 'paid', modeName = 'Paid members') {
  return `<p class="an-intro">How the chapter behaves, measured. Every chart below is computed from verified attendance; dots are members, kept anonymous. Each ends with a plain-English reading for the board. Hover anything for exact values.</p>
    <p class="an-mode">The member charts (scatter matrix, styles, retention, points) always use <b>paid members</b>, since only they can be followed from event to event. The GM forecast follows the switch at the top: now <b>${esc(modeName.toLowerCase())}</b>.</p>
    ${card('splom', 'Member behaviour: scatter matrix', 'Pearson r · paid members who attended')}
    <div class="grid-2c">
      ${card('heat', 'Which events share a crowd', 'Jaccard J(A,B) = |A∩B| / |A∪B|')}
      ${card('pca', 'Member styles', 'PCA on each member’s mix of event types')}
    </div>
    <div class="grid-2c">
      ${card('km', 'Retention', 'Kaplan–Meier S(t) · 95% CI')}
      ${card('lorenz', 'Points concentration', 'Lorenz curve · Gini coefficient')}
    </div>
    ${card('fc', `Next GM forecast · ${esc(modeName.toLowerCase())}`, 'Poisson · 80% / 95% intervals · backtested vs. plain average')}`;
}

export function render(D) {
  const A = prepare(D);
  splom(A); heat(A); pca(A); km(A); lorenz(A); forecast(A);
}

/* ---------- 1. Scatter matrix ---------- */
function splom(A) {
  const host = document.getElementById('an-splom'), P = A.attended;
  if (P.length < 8 || A.held.length < 3) return notEnough(host, 'needs at least 3 events and 8 members with attendance.');
  const vars = [['Events', m => m.events], ['Event types', m => m.breadth], ['Join week', m => +m.join.toFixed(1)], ['Weeks active', m => +m.active.toFixed(1)]];
  const cols = vars.map(([, f]) => P.map(f));
  const n = vars.length, cell = 150, pad = 30, W = pad + n * cell + 6, H = n * cell + 28;
  const s = svg(W, H, 'Scatter matrix of four measures of member behaviour');
  vars.forEach(([name], j) => {
    el(s, 'text', { x: pad + j * cell + cell / 2, y: H - 4, 'text-anchor': 'middle' }, name);
    const cy = j * cell + cell / 2; el(s, 'text', { x: 11, y: cy, transform: `rotate(-90 11 ${cy})`, 'text-anchor': 'middle' }, name);
  });
  let best = null;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const x0 = pad + c * cell + 6, y0 = r * cell + 6, w = cell - 12, h = cell - 12, X = cols[c], Y = cols[r];
    el(s, 'rect', { x: x0, y: y0, width: w, height: h, class: 'an-frame' });
    if (r === c) {
      const lo = Math.min(...X), hi = Math.max(...X), k = Math.min(8, new Set(X).size) || 1, bins = Array(k).fill(0);
      X.forEach(v => bins[Math.min(k - 1, Math.floor(((v - lo) / ((hi - lo) || 1)) * k))]++);
      const bw = w / k, top = Math.max(...bins);
      bins.forEach((b, i) => { const bh = (b / top) * (h - 14);
        const rc = el(s, 'rect', { x: x0 + i * bw + 1, y: y0 + h - bh, width: Math.max(1, bw - 2), height: bh, fill: 'var(--s1)', 'fill-opacity': 0.55 });
        tipOn(rc, vars[c][0], [`${(lo + (i * (hi - lo)) / k).toFixed(1)} to ${(lo + ((i + 1) * (hi - lo)) / k).toFixed(1)}`, `${b} member${b === 1 ? '' : 's'}`]); });
    } else if (r > c) {
      const sx = lin(Math.min(...X), Math.max(...X), x0 + 6, x0 + w - 6), sy = lin(Math.min(...Y), Math.max(...Y), y0 + h - 6, y0 + 6);
      P.forEach((m, i) => { const jit = ((m.id.charCodeAt(m.id.length - 1) % 7) - 3) * 0.6;   // tiny stable jitter so stacked dots show
        const d = el(s, 'circle', { cx: sx(X[i]) + jit, cy: sy(Y[i]) - jit, r: 2.3, fill: 'var(--s1)', 'fill-opacity': 0.75 });
        tipOn(d, 'A member', [`${vars[c][0]}: ${X[i]}`, `${vars[r][0]}: ${Y[i]}`]); });
    } else {
      const rho = pearson(X, Y), rad = Math.abs(rho) * (Math.min(w, h) / 2 - 6);
      if (!best || Math.abs(rho) > Math.abs(best.r)) best = { r: rho, a: vars[r][0], b: vars[c][0] };
      const col = rho >= 0 ? 'var(--s1)' : 'var(--s2)';
      const cc = el(s, 'circle', { cx: x0 + w / 2, cy: y0 + h / 2, r: Math.max(rad, 3), fill: col, 'fill-opacity': 0.16, stroke: col });
      el(s, 'text', { x: x0 + w / 2, y: y0 + h / 2 + 6, 'text-anchor': 'middle', class: 'an-big' }, (rho >= 0 ? '+' : '−') + Math.abs(rho).toFixed(2));
      tipOn(cc, `${vars[r][0]} × ${vars[c][0]}`, [`r = ${rho.toFixed(3)}`, `${strength(rho)} ${rho >= 0 ? 'positive' : 'negative'}`]);
    }
  }
  const plot = host.querySelector('.an-plot'); plot.appendChild(s);
  plot.insertAdjacentHTML('beforeend', '<p class="an-key">Upper cells: how tightly two measures move together (r from −1 to +1). Lower cells: one dot per member. Diagonal: how each measure is spread.</p>');
  const plain = { 'Events': 'how many events they attend', 'Event types': 'how many kinds of events they try', 'Join week': 'how late in the semester they first came', 'Weeks active': 'how long they keep coming' };
  say(host, `<b>The clearest pattern: ${plain[best.a]} and ${plain[best.b]} move ${strength(best.r)} ${best.r >= 0 ? 'together' : 'in opposite directions'} (r = ${best.r.toFixed(2)}).</b> `
    + `Each small chart pairs two measures across all ${P.length} members who have attended. A number near +1 or −1 means a strong link; near 0 means none. A link isn’t proof of cause, but it shows where to look.`);
}

/* ---------- 2. Event similarity (Jaccard) ---------- */
function heat(A) {
  const host = document.getElementById('an-heat');
  const catOrder = id => A.cats.findIndex(c => c.id === id);
  const ev = A.held.slice().sort((a, b) => catOrder(a.categoryId) - catOrder(b.categoryId) || a.date.localeCompare(b.date));
  if (ev.length < 3) return notEnough(host, 'needs at least 3 events with attendance.');
  const sets = ev.map(e => new Set(A.members.filter(m => m.eventIds.has(e.id)).map(m => m.id)));
  const J = (a, b) => { let i = 0; a.forEach(x => b.has(x) && i++); return i / (a.size + b.size - i || 1); };
  let max = 0, best = null;
  const Jm = sets.map((a, r) => sets.map((b, c) => { if (r === c) return 0; const j = J(a, b); if (j > max) max = j; if (r < c && (!best || j > best.j)) best = { j, a: ev[r], b: ev[c] }; return j; }));
  const n = ev.length, cell = Math.max(10, Math.min(18, Math.floor(300 / n))), pad = 112, W = pad + n * cell + 4, H = pad + n * cell + 4;
  const s = svg(W, H, 'Similarity of attendee lists for every pair of events');
  const label = e => (e.name.length > 18 ? e.name.slice(0, 17) + '…' : e.name);
  ev.forEach((e, k) => {
    el(s, 'text', { x: pad - 6, y: pad + k * cell + cell * 0.72, 'text-anchor': 'end', class: 'an-small' }, label(e));
    const x = pad + k * cell + cell * 0.65; el(s, 'text', { x, y: pad - 6, transform: `rotate(-60 ${x} ${pad - 6})`, class: 'an-small' }, label(e));
  });
  Jm.forEach((row, r) => row.forEach((j, c) => {
    const rc = el(s, 'rect', { x: pad + c * cell + 1, y: pad + r * cell + 1, width: cell - 2, height: cell - 2, rx: 2, fill: r === c ? 'var(--panel-2)' : ramp(max ? j / max : 0) });
    if (r !== c) tipOn(rc, `${ev[r].name} × ${ev[c].name}`, [`Jaccard ${j.toFixed(2)}`, `${pct(j)} of their combined attendees came to both`]);
  }));
  let st = 0; ev.forEach((e, k) => { if (k === n - 1 || ev[k + 1].categoryId !== e.categoryId) { el(s, 'rect', { x: pad + st * cell, y: pad + st * cell, width: (k - st + 1) * cell, height: (k - st + 1) * cell, class: 'an-block' }); st = k + 1; } });
  host.querySelector('.an-plot').appendChild(s);
  say(host, `<b>${esc(best.a.name)} and ${esc(best.b.name)} drew the most similar crowds (${pct(best.j)} overlap).</b> Brighter squares mean two events shared more of the same people; outlined blocks group events of the same type. Pair events that share an audience, and space out ones that compete for it.`);
}

/* ---------- 3. PCA on category mix ---------- */
function pca(A) {
  const host = document.getElementById('an-pca');
  const P = A.attended.filter(m => m.events >= 3), k = A.cats.length;
  if (P.length < 8 || k < 3) return notEnough(host, 'needs at least 3 event types and 8 members with 3+ events.');
  const X = P.map(m => m.byCat.map(v => v / m.events));
  const mu = Array.from({ length: k }, (_, j) => mean(X.map(r => r[j])));
  const sd = Array.from({ length: k }, (_, j) => Math.sqrt(mean(X.map(r => (r[j] - mu[j]) ** 2))) || 1);
  const Z = X.map(r => r.map((v, j) => (v - mu[j]) / sd[j]));
  const C = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => mean(Z.map(r => r[a] * r[b]))));
  const power = M => { let v = Array.from({ length: k }, (_, i) => 1 + i * 0.01);
    for (let t = 0; t < 300; t++) { const w = M.map(row => row.reduce((n, x, j) => n + x * v[j], 0)); const nr = Math.hypot(...w) || 1; v = w.map(x => x / nr); }
    return { v, lam: v.reduce((n, x, i) => n + x * M[i].reduce((m, y, j) => m + y * v[j], 0), 0) }; };
  const e1 = power(C), e2 = power(C.map((row, i) => row.map((x, j) => x - e1.lam * e1.v[i] * e1.v[j])));
  const tr = C.reduce((n, row, i) => n + row[i], 0) || 1;
  const S = Z.map(r => [r.reduce((n, x, j) => n + x * e1.v[j], 0), r.reduce((n, x, j) => n + x * e2.v[j], 0)]);
  const W = 520, H = 360, pad = 30, lim = Math.max(...S.flat().map(Math.abs), 1) * 1.08;
  const s = svg(W, H, 'Members placed by their mix of event types; arrows show each type');
  const sx = lin(-lim, lim, pad, W - 10), sy = lin(-lim, lim, H - pad, 10);
  el(s, 'line', { x1: sx(0), x2: sx(0), y1: 10, y2: H - pad, class: 'an-axis' }); el(s, 'line', { x1: pad, x2: W - 10, y1: sy(0), y2: sy(0), class: 'an-axis' });
  el(s, 'text', { x: W - 10, y: H - 8, 'text-anchor': 'end' }, `PC1 · ${pct(e1.lam / tr)} of variance`);
  el(s, 'text', { x: pad, y: 20 }, `PC2 · ${pct(e2.lam / tr)}`);
  S.forEach((p, i) => { const d = el(s, 'circle', { cx: sx(p[0]), cy: sy(p[1]), r: 2.7, fill: 'var(--s1)', 'fill-opacity': 0.75 });
    tipOn(d, 'A member', [`${P[i].events} events · ${P[i].breadth} types`, `PC1 ${p[0].toFixed(2)} · PC2 ${p[1].toFixed(2)}`]); });
  const scale = lim * 0.8, placed = [];
  A.cats.forEach((c, j) => {
    const x = sx(e1.v[j] * scale), y = sy(e2.v[j] * scale);
    let ly = y - 5; while (placed.some(q => Math.abs(q.x - x) < 80 && Math.abs(q.y - ly) < 13)) ly += 13;
    placed.push({ x, y: ly });
    el(s, 'line', { x1: sx(0), y1: sy(0), x2: x, y2: y, stroke: 'var(--s2)', 'stroke-width': 1.3 });
    el(s, 'circle', { cx: x, cy: y, r: 2.5, fill: 'var(--s2)' });
    el(s, 'text', { x: x + (x > sx(0) ? 5 : -5), y: ly, 'text-anchor': x > sx(0) ? 'start' : 'end', class: 'an-label' }, c.name);
  });
  host.querySelector('.an-plot').appendChild(s);
  const ends = A.cats.map((c, j) => ({ name: c.name, w: e1.v[j] })).sort((a, b) => b.w - a.w);
  const pos = ends.filter(e => e.w > 0.2).slice(0, 2).map(e => e.name), neg = ends.filter(e => e.w < -0.2).slice(-2).map(e => e.name);
  say(host, pos.length && neg.length
    ? `<b>The biggest difference between members is ${esc(pos.join(' and '))} on one side versus ${esc(neg.join(' and '))} on the other.</b> That single contrast explains ${pct(e1.lam / tr)} of how members’ event mixes differ. Each dot is a member with 3 or more events; arrows point toward the event types that pull people that way.`
    : `<b>Members’ event mixes don’t split into clear camps yet.</b> The first axis explains ${pct(e1.lam / tr)} of the differences. Each dot is a member with 3 or more events; arrows point toward the event types that pull people that way.`);
}

/* ---------- 4. Kaplan–Meier retention ---------- */
function km(A) {
  const host = document.getElementById('an-km'), P = A.attended;
  if (P.length < 8 || A.lastWeek < 3) return notEnough(host, 'needs at least 3 weeks of events and 8 members with attendance.');
  const cutoff = A.lastWeek - 3;   // no attendance in the last 3 weeks = stopped coming; otherwise still active (censored)
  const data = P.map(m => ({ t: Math.round(m.active), dead: m.last < cutoff })).sort((a, b) => a.t - b.t);
  let atRisk = data.length, S = 1, v = 0; const pts = [{ t: 0, S: 1, lo: 1, hi: 1, n: atRisk }], cens = [];
  [...new Set(data.map(d => d.t))].forEach(t => {
    const d = data.filter(x => x.t === t && x.dead).length, c = data.filter(x => x.t === t && !x.dead).length;
    if (d) { S *= 1 - d / atRisk; v += d / (atRisk * Math.max(1, atRisk - d)); const se = S * Math.sqrt(v); pts.push({ t, S, lo: Math.max(0, S - 1.96 * se), hi: Math.min(1, S + 1.96 * se), n: atRisk }); }
    if (c) cens.push({ t, S });
    atRisk -= d + c;
  });
  const T = Math.max(1, ...data.map(d => d.t)), W = 520, H = 300, pad = 38;
  const s = svg(W, H, 'Share of members still attending by weeks since their first event');
  const sx = lin(0, T, pad, W - 12), sy = lin(0, 1, H - 26, 10);
  [0, 0.25, 0.5, 0.75, 1].forEach(q => { el(s, 'line', { x1: pad, x2: W - 12, y1: sy(q), y2: sy(q), class: 'an-grid' }); el(s, 'text', { x: pad - 6, y: sy(q) + 3, 'text-anchor': 'end' }, pct(q)); });
  for (let w = 0; w <= T; w += Math.max(1, Math.ceil(T / 6))) el(s, 'text', { x: sx(w), y: H - 8, 'text-anchor': 'middle' }, `wk ${w}`);
  const path = key => pts.map((p, i) => (i ? `H${sx(p.t)}V${sy(p[key])}` : `M${sx(p.t)},${sy(p[key])}`)).join('') + `H${sx(T)}`;
  // confidence band: upper step edge left→right, then the lower step edge right→left
  let band = pts.map((p, i) => (i ? `H${sx(p.t)}V${sy(p.hi)}` : `M${sx(p.t)},${sy(p.hi)}`)).join('') + `H${sx(T)}V${sy(pts[pts.length - 1].lo)}`;
  for (let i = pts.length - 1; i >= 1; i--) band += `H${sx(pts[i].t)}V${sy(pts[i - 1].lo)}`;
  el(s, 'path', { d: band + `H${sx(0)}Z`, fill: 'var(--s1)', 'fill-opacity': 0.12 });
  el(s, 'path', { d: path('S'), fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2 });
  cens.forEach(c => el(s, 'line', { x1: sx(c.t), x2: sx(c.t), y1: sy(c.S) - 4, y2: sy(c.S) + 4, stroke: 'var(--cream)', 'stroke-opacity': 0.45 }));
  pts.forEach(p => { const h = el(s, 'circle', { cx: sx(p.t), cy: sy(p.S), r: 8, fill: 'transparent' });
    tipOn(h, `Week ${p.t}`, [`${pct(p.S)} still coming`, p.t ? `95% range ${pct(p.lo)}–${pct(p.hi)}` : '', `${p.n} members tracked`]); });
  host.querySelector('.an-plot').appendChild(s);
  const half = pts.find(p => p.S <= 0.5), end = pts[pts.length - 1];
  say(host, (half ? `<b>Half of members stop coming within about ${half.t} week${half.t === 1 ? '' : 's'} of their first event.</b> ` : `<b>${pct(end.S)} of members are still coming back after ${T} weeks.</b> `)
    + 'The line is the share still attending, by weeks since their first event; the shaded band is the likely range. Members who came recently are counted only for the time they’ve had (tick marks). The steepest drop is where a follow-up helps most.');
}

/* ---------- 5. Lorenz curve + Gini ---------- */
function lorenz(A) {
  const host = document.getElementById('an-lorenz');
  const p = A.members.map(m => m.points).sort((a, b) => a - b), tot = p.reduce((a, b) => a + b, 0);
  if (p.length < 8 || !tot) return notEnough(host, 'needs points for at least 8 paid members.');
  let c = 0; const L = [[0, 0]].concat(p.map((v, i) => [(i + 1) / p.length, (c += v) / tot]));
  const gini = 1 - L.slice(1).reduce((n, [x, y], i) => n + (x - L[i][0]) * (y + L[i][1]), 0);
  const top20 = 1 - L[Math.floor(p.length * 0.8)][1], zero = p.filter(v => !v).length;
  const W = 520, H = 300, pad = 38, s = svg(W, H, 'Lorenz curve of HOA points across paid members');
  const sx = lin(0, 1, pad, W - 12), sy = lin(0, 1, H - 26, 10);
  [0, 0.25, 0.5, 0.75, 1].forEach(q => { el(s, 'line', { x1: pad, x2: W - 12, y1: sy(q), y2: sy(q), class: 'an-grid' }); el(s, 'text', { x: pad - 6, y: sy(q) + 3, 'text-anchor': 'end' }, pct(q)); el(s, 'text', { x: sx(q), y: H - 8, 'text-anchor': 'middle' }, pct(q)); });
  el(s, 'path', { d: `M${sx(0)},${sy(0)}L${sx(1)},${sy(1)}` + L.slice().reverse().map(([x, y]) => `L${sx(x)},${sy(y)}`).join('') + 'Z', fill: 'var(--s2)', 'fill-opacity': 0.12 });
  el(s, 'line', { x1: sx(0), y1: sy(0), x2: sx(1), y2: sy(1), stroke: 'var(--cream)', 'stroke-opacity': 0.35, 'stroke-dasharray': '3 4' });
  el(s, 'path', { d: L.map(([x, y], i) => `${i ? 'L' : 'M'}${sx(x)},${sy(y)}`).join(''), fill: 'none', stroke: 'var(--s2)', 'stroke-width': 2 });
  el(s, 'text', { x: sx(0.97), y: sy(0.08), 'text-anchor': 'end', class: 'an-big' }, `G = ${gini.toFixed(2)}`);
  L.filter((_, i) => i % Math.max(1, Math.floor(p.length / 20)) === 0).forEach(([x, y]) => {
    const h = el(s, 'circle', { cx: sx(x), cy: sy(y), r: 8, fill: 'transparent' }); tipOn(h, `Bottom ${pct(x)} of members`, [`earned ${pct(y)} of all points`]); });
  host.querySelector('.an-plot').appendChild(s);
  say(host, `<b>The top 20% of paid members earned ${pct(top20)} of all HOA points${zero ? `; ${zero} have none yet` : ''}.</b> If everyone earned the same, the curve would sit on the dashed diagonal. The Gini coefficient (0 = perfectly even, 1 = one person has everything) is ${gini.toFixed(2)}.`);
}

/* ---------- 6. Next-GM forecast ---------- */
function forecast(A) {
  const host = document.getElementById('an-fc');
  const today = new Date().toISOString().slice(0, 10);
  const cnt = A.D.count || (id => A.D.perEvent[id] || 0), who = A.D.who || 'people';
  const gms = A.D.events.filter(e => e.categoryId === 'gm' && e.date <= today && cnt(e.id) > 0).slice().sort((a, b) => a.date.localeCompare(b.date))
    .map(e => ({ name: e.name, date: e.date, n: cnt(e.id) }));
  if (gms.length < 3) return notEnough(host, 'needs at least 3 GMs with attendance.');
  const ALPHA = 0.55;
  const ewma = arr => arr.reduce((a, g, i) => (i ? ALPHA * g.n + (1 - ALPHA) * a : g.n), 0);
  const lam = ewma(gms);
  const q = (l, p) => { let k = 0, term = Math.exp(-l), cdf = term; while (cdf < p && k < 1000) { k++; term *= l / k; cdf += term; } return k; };
  const [lo80, hi80, lo95, hi95] = [q(lam, 0.1), q(lam, 0.9), q(lam, 0.025), q(lam, 0.975)];
  const back = gms.slice(2).map((g, i) => ({ m: Math.abs(g.n - ewma(gms.slice(0, i + 2))), a: Math.abs(g.n - mean(gms.slice(0, i + 2).map(x => x.n))) }));
  const maeM = mean(back.map(b => b.m)), maeA = mean(back.map(b => b.a)), beats = maeM < maeA - 0.25;
  const avg = mean(gms.map(g => g.n));
  const W = 1080, H = 250, pad = 40, n = gms.length, s = svg(W, H, 'GM attendance so far and the forecast for the next GM');
  const sx = lin(0, n, pad + 24, W - 70), top = Math.max(hi95, ...gms.map(g => g.n)) * 1.15, sy = lin(0, top, H - 28, 14);
  const step = top > 80 ? 20 : 10;
  for (let t = 0; t <= top; t += step) { el(s, 'line', { x1: pad, x2: W - 20, y1: sy(t), y2: sy(t), class: 'an-grid' }); el(s, 'text', { x: pad - 6, y: sy(t) + 3, 'text-anchor': 'end' }, t); }
  el(s, 'rect', { x: sx(n) - 16, y: sy(hi95), width: 32, height: sy(lo95) - sy(hi95), fill: 'var(--s1)', 'fill-opacity': 0.13, rx: 3 });
  el(s, 'rect', { x: sx(n) - 16, y: sy(hi80), width: 32, height: sy(lo80) - sy(hi80), fill: 'var(--s1)', 'fill-opacity': 0.3, rx: 3 });
  el(s, 'path', { d: gms.map((g, i) => `${i ? 'L' : 'M'}${sx(i)},${sy(g.n)}`).join(''), fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2 });
  el(s, 'line', { x1: sx(n - 1), y1: sy(gms[n - 1].n), x2: sx(n), y2: sy(lam), stroke: 'var(--s1)', 'stroke-width': 1.5, 'stroke-dasharray': '3 4' });
  const every = Math.max(1, Math.ceil(n / 10));
  gms.forEach((g, i) => { const c = el(s, 'circle', { cx: sx(i), cy: sy(g.n), r: 4, fill: 'var(--bg)', stroke: 'var(--s1)', 'stroke-width': 2 });
    tipOn(c, g.name, [new Date(g.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), `${g.n} ${who}`]);
    if (i % every === 0) el(s, 'text', { x: sx(i), y: H - 8, 'text-anchor': 'middle', class: 'an-small' }, g.name.length > 14 ? g.name.slice(0, 13) + '…' : g.name); });
  const f = el(s, 'circle', { cx: sx(n), cy: sy(lam), r: 5, fill: 'var(--s1)' });
  tipOn(f, 'Next GM (forecast)', [`about ${Math.round(lam)}`, `80% range ${lo80}–${hi80}`, `95% range ${lo95}–${hi95}`]);
  el(s, 'text', { x: sx(n), y: H - 8, 'text-anchor': 'middle', style: 'fill:var(--s1)' }, 'Next GM');
  el(s, 'text', { x: sx(n) + 24, y: sy(lam) + 4, class: 'an-label' }, `≈ ${Math.round(lam)}`);
  if (back.length) el(s, 'text', { x: W - 20, y: 14, 'text-anchor': 'end', class: 'an-small' }, `one-step backtest, mean abs. error: model ${maeM.toFixed(1)} · plain average ${maeA.toFixed(1)}`);
  host.querySelector('.an-plot').appendChild(s);
  say(host, `<b>Expect about ${Math.round(lam)} ${who} at the next GM, most likely ${lo80}–${hi80}.</b> `
    + (back.length ? (beats ? `The model has beaten a plain average on past GMs (off by ${maeM.toFixed(1)} vs ${maeA.toFixed(1)} people), so it’s worth using. `
      : `So far it hasn’t beaten a plain average of ${Math.round(avg)} (off by ${maeM.toFixed(1)} vs ${maeA.toFixed(1)} people), so treat both as equally good until more GMs are in. `) : '')
    + 'Order food for the middle of the dark band; book a room for the top of the light band.');
}
