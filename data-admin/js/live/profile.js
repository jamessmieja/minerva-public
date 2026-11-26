// Minerva · member portfolio (dashboard.html#member/<id>), Executive and Internal Relations.
//
// Everything is computed when the page opens, from the live dashboard data plus this member's
// point records (with reasons) from /api/member-detail, so it reflects every new event,
// award and deduction. Deductions can be edited (amount, reason) or removed here; the server
// checks the permission again and logs each change.
import * as C from './charts.js';

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const today = () => new Date().toISOString().slice(0, 10);
const short = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const tsDate = t => (t && t.seconds ? new Date(t.seconds * 1000) : t ? new Date(t) : null);

let S = null;   // { id, detail, msg, busy }

// When a point counts: its event's date, or the day an award/deduction was made.
const when = (p, evById) => (p.eventId && evById[p.eventId] && p.source !== 'deduction' ? evById[p.eventId].date
  : (tsDate(p.createdAt) || new Date()).toISOString().slice(0, 10));

/* Running total for this member and for the chapter's median paid member, at every event date. */
function timeline(D, mine) {
  const held = D.events.filter(e => e.date <= today()).slice().sort((a, b) => a.date.localeCompare(b.date));
  const dates = [...new Set(held.map(e => e.date))];
  if (!dates.length) return null;
  const last = today();
  if (dates[dates.length - 1] !== last) dates.push(last);
  const byMember = {};
  D.points.forEach(p => { (byMember[p.memberId] = byMember[p.memberId] || []).push({ d: when(p, D.evById), v: num(p.points) }); });
  const paid = D.members.filter(m => m.paid).map(m => m.id);
  const own = mine.map(p => ({ d: when(p, D.evById), v: num(p.points) }));
  return dates.map(d => {
    const at = list => (list || []).reduce((n, x) => (x.d <= d ? n + x.v : n), 0);
    const all = paid.map(id => at(byMember[id])).sort((a, b) => a - b);
    const evs = held.filter(e => e.date === d).map(e => e.name);
    return { d, me: at(own), median: all.length ? all[Math.floor(all.length / 2)] : 0, label: evs.length ? evs.join(' · ') : 'Today' };
  });
}

function lineChart(series, name) {
  const W = 1000, H = 230, padL = 40, padB = 26, top = Math.max(10, ...series.map(s => Math.max(s.me, s.median))) * 1.12;
  const lo = Math.min(0, ...series.map(s => s.me));
  const x = i => padL + (series.length < 2 ? (W - padL) / 2 : (i * (W - padL - 10)) / (series.length - 1));
  const y = v => 8 + (1 - (v - lo) / (top - lo || 1)) * (H - padB - 8);
  const step = top > 150 ? 50 : top > 60 ? 20 : 10;
  const ticks = []; for (let t = Math.ceil(lo / step) * step; t <= top; t += step) ticks.push(t);
  const path = k => series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`).join('');
  const colW = (W - padL) / Math.max(1, series.length);
  return `<figure class="pf-line" role="img" aria-label="${esc(name)}’s running point total next to the chapter median">
    ${C.legend([{ name, color: 'var(--s1)' }, { name: 'Chapter median', color: 'var(--cream-faint)' }])}
    <svg viewBox="0 0 ${W} ${H}" class="an-svg">
      ${ticks.map(t => `<line x1="${padL}" x2="${W - 10}" y1="${y(t)}" y2="${y(t)}" class="an-grid"/><text x="${padL - 6}" y="${y(t) + 3}" text-anchor="end">${t}</text>`).join('')}
      <path d="${path('median')}" fill="none" stroke="var(--cream-faint)" stroke-width="1.5" stroke-dasharray="4 4"/>
      <path d="${path('me')}" fill="none" stroke="var(--s1)" stroke-width="2"/>
      ${series.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.me)}" r="3.5" fill="var(--bg)" stroke="var(--s1)" stroke-width="2"/>`).join('')}
      ${series.map((s, i) => (i % Math.max(1, Math.ceil(series.length / 9)) === 0 || i === series.length - 1 ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(short(s.d))}</text>` : '')).join('')}
      ${series.map((s, i) => `<rect x="${x(i) - colW / 2}" y="0" width="${colW}" height="${H - padB}" fill="transparent" data-tip-title="${esc(s.label)}" data-tip="${esc(`${short(s.d)}\n${name}: ${s.me} pts\nChapter median: ${s.median} pts`)}"/>`).join('')}
    </svg></figure>`;
}

export async function open(ctx, id) {
  if (!S || S.id !== id) S = { id, detail: null, msg: {}, busy: {} };
  if (!S.detail) S.detail = await ctx.api('memberDetail', { memberId: id });
  return view(ctx);
}

export function view({ D, P, me }) {
  const { detail, msg, busy } = S, m = detail.member;
  const canDock = P.can(me, 'dockPoints'), canAward = P.can(me, 'dataOps');
  const held = D.events.filter(e => e.date <= today()).slice().sort((a, b) => a.date.localeCompare(b.date));
  const attended = new Set(D.attendance.filter(a => a.memberId === m.id).map(a => a.eventId));
  const points = detail.points.map(p => Object.assign({}, p, { points: num(p.points) }));
  const total = points.reduce((n, p) => n + p.points, 0);
  const docked = points.filter(p => p.source === 'deduction');
  const adjust = points.filter(p => p.source === 'deduction' || p.source === 'manual').sort((a, b) => ((tsDate(b.createdAt) || 0) - (tsDate(a.createdAt) || 0)));
  const totals = {}; D.points.forEach(p => { totals[p.memberId] = (totals[p.memberId] || 0) + num(p.points); });
  const paidTotals = D.members.filter(x => x.paid).map(x => totals[x.id] || 0);
  const rank = m.paid ? 1 + paidTotals.filter(t => t > total).length : null;
  const signed = new Set(detail.signedUp || []), signedHeld = [...signed].filter(id => held.some(e => e.id === id));
  const series = timeline(D, points);
  const byCat = {};
  points.filter(p => p.source !== 'deduction').forEach(p => { const c = p.categoryId || (D.evById[p.eventId] || {}).categoryId || 'other'; byCat[c] = (byCat[c] || 0) + p.points; });
  const catRows = Object.entries(byCat).map(([id, v]) => ({ label: (D.catById[id] || {}).name || id, value: v })).sort((a, b) => b.value - a.value);
  const note = k => (msg[k] ? `<div class="note ${msg[k].ok ? '' : 'err'}" style="margin-top:8px">${esc(msg[k].text)}</div>` : '');
  const fe = (k, f) => (msg[k] && msg[k].fields && msg[k].fields[f] ? `<span class="field-err">${esc(msg[k].fields[f])}</span>` : '');
  const stat = (n, l, sub) => `<div class="stat"><b>${n}</b><span>${l}${sub ? `<em class="kpi-note">${sub}</em>` : ''}</span></div>`;
  const nowPt = series && series[series.length - 1];
  const vsMedian = nowPt ? total - nowPt.median : 0;

  return `<p style="margin-bottom:18px"><a class="link" href="dashboard.html#membership">← Membership</a></p>
    <p class="faint" style="font-size:14px;margin:-6px 0 20px">${esc([m.year, m.major, m.package].filter(Boolean).join(' · '))}${m.paid ? ' · paid member' : ' · <span class="s-warn">unpaid</span>'}${m.emails && m.emails[0] ? ' · ' + esc(m.emails[0]) : ''}${m.eid ? ' · ' + esc(m.eid) : ''}</p>
    <div class="stats" style="margin-top:0">
      ${stat(total, 'HOA points', rank ? `#${rank} of ${paidTotals.length} paid members` : '')}
      ${stat(attended.size, 'Events attended', `of ${held.length} held · ${pct(attended.size, held.length)}%`)}
      ${stat(signedHeld.length ? pct(signedHeld.filter(id => attended.has(id)).length, signedHeld.length) + '%' : '—', 'Show-up rate', signedHeld.length ? `${signedHeld.length} sign-ups` : 'no sign-ups on record')}
      ${stat(docked.length ? '−' + Math.abs(docked.reduce((n, p) => n + p.points, 0)) : 0, 'Points docked', `${docked.length} deduction${docked.length === 1 ? '' : 's'}`)}
    </div>

    ${series ? `<section class="card"><div class="card-h"><span class="eyebrow">Points over the semester</span></div>
      ${lineChart(series, m.name)}
      <p class="an-says"><span class="tag">What it says</span><b>${esc(m.name.split(' ')[0])} has ${total} points, ${vsMedian === 0 ? 'exactly the chapter median' : `${Math.abs(vsMedian)} ${vsMedian > 0 ? 'above' : 'below'} the chapter median of ${nowPt.median}`}.</b> The line is their running total at each event date; the dashed line is the typical paid member. Docked points pull the line down on the day they were docked.</p></section>` : ''}

    ${held.length ? `<section class="card"><div class="card-h"><span class="eyebrow">Attendance</span><span class="faint" style="font-size:13px">${attended.size} of ${held.length} events</span></div>
      ${C.dots({ label: 'Each event held; filled dots are events they attended', data: held.map(e => ({ on: attended.has(e.id), title: e.name,
        lines: [short(e.date), attended.has(e.id) ? 'Attended' : signed.has(e.id) ? 'Signed up, didn’t attend' : 'Not attended'] })) })}</section>` : ''}

    <div class="grid-2c">
      <section class="card"><div class="card-h"><span class="eyebrow">Points by category</span></div>
        ${catRows.length ? C.bars({ label: 'Points earned per category', unit: 'pts', data: catRows }) : '<p class="faint" style="font-size:13.5px">No points yet.</p>'}</section>
      <section class="card"><div class="card-h"><span class="eyebrow">Events attended · ${attended.size}</span></div>
        ${attended.size ? `<div class="table-wrap"><table class="data compact" style="min-width:0"><thead><tr><th>Date</th><th>Event</th><th>Signed up</th><th class="num">Points</th></tr></thead>
          <tbody>${held.filter(e => attended.has(e.id)).reverse().map(e => `<tr><td><span class="mono">${esc(short(e.date))}</span></td><td><a class="link" href="dashboard.html#event/${esc(e.id)}">${esc(e.name)}</a></td>
            <td>${signed.has(e.id) ? 'Yes' : '<span class="faint">—</span>'}</td><td class="num">${num((points.find(p => p.eventId === e.id && p.source !== 'deduction') || {}).points)}</td></tr>`).join('')}</tbody></table></div>`
          : '<p class="faint" style="font-size:13.5px">No attendance yet.</p>'}</section>
    </div>

    <section class="card"><div class="card-h"><span class="eyebrow">Point adjustments · ${adjust.length}</span></div>
      <p class="faint" style="font-size:13px">Manual awards and deductions, with the reason the member sees in their portal. Changes are logged.</p>
      ${adjust.length ? adjust.map(p => { const k = 'a:' + p.id, dt = tsDate(p.createdAt), ev = p.eventId && D.evById[p.eventId];
        const head = `<div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><span class="mv ${p.points < 0 ? 'down' : 'up'}">${p.points > 0 ? '+' : '−'}${Math.abs(p.points)}</span>
          <b style="font-weight:400">${esc(p.source === 'deduction' ? 'Docked' : 'Awarded')}${ev ? ' · ' + esc(ev.name) : ''}</b><span class="faint">${dt ? esc(dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) : ''}${p.awardedByEmail ? ' · ' + esc(p.awardedByEmail) : ''}${p.editedByEmail ? ' · edited by ' + esc(p.editedByEmail) : ''}</span></div>`;
        if (p.source === 'deduction' && canDock) return `<div class="req-item">${head}
          <form class="corr-form dock-edit" data-id="${esc(p.id)}" style="margin-top:6px;grid-template-columns:90px minmax(0,1fr) auto auto" novalidate>
            <div><input class="input" name="amount" type="number" min="1" max="100" value="${Math.abs(p.points)}" aria-label="Points docked">${fe(k, 'amount')}</div>
            <div><input class="input" name="reason" value="${esc(p.reason || '')}" maxlength="300" aria-label="Reason the member sees">${fe(k, 'reason')}</div>
            <button class="btn" type="submit" ${busy[k] ? 'disabled' : ''}>Save</button>
            <button class="btn quiet" type="button" data-pf="remove" data-id="${esc(p.id)}">Remove</button></form>${note(k)}</div>`;
        return `<div class="req-item">${head}<span class="faint">“${esc(p.reason || '')}”</span>
          ${(p.source === 'manual' && canAward) || (p.source === 'deduction' && canDock) ? `<div><button class="btn small quiet" data-pf="remove" data-id="${esc(p.id)}">Remove</button></div>` : ''}${note(k)}</div>`;
      }).join('') : '<p class="faint" style="font-size:13.5px;margin-top:8px">No manual awards or deductions.</p>'}
    </section>`;
}

export function bind(ctx, rerender, reloadDashboard) {
  const root = document.getElementById('view');
  const after = async () => { S.detail = await ctx.api('memberDetail', { memberId: S.id }); await reloadDashboard(); };
  const act = async (key, fn) => {
    S.busy[key] = true; S.msg[key] = null; rerender();
    try { await fn(); } catch (e) { S.msg[key] = e.fields ? { fields: e.fields } : { ok: false, text: e.message }; }
    S.busy[key] = false; rerender();
  };
  root.onclick = e => {
    const b = e.target.closest('[data-pf]'); if (!b) return;
    const id = b.dataset.id;
    if (b.dataset.pf === 'remove' && confirm('Remove this adjustment? The points are restored or taken back, and it’s logged.'))
      act('a:' + id, async () => { await ctx.api('pointsRevoke', { id }); await after(); ctx.toast('Adjustment removed.'); });
  };
  root.onsubmit = e => {
    const f = e.target.closest('.dock-edit'); if (!f) return;
    e.preventDefault();
    const id = f.dataset.id, data = Object.fromEntries(new FormData(f).entries());
    act('a:' + id, async () => { await ctx.api('pointsDockEdit', { id, amount: Number(data.amount), reason: data.reason }); await after(); ctx.toast('Deduction updated.'); });
  };
}

export const reset = () => { S = null; };
