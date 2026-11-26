// Minerva · reports (dashboard.html#reports, #reports/<key>), Executive, IR and Analytics.
//
// A scorecard for the executive board, for one month or a span of months (key 'YYYY-MM' or
// 'YYYY-MM_YYYY-MM'): headline numbers with the change from the period before, the events, member
// highlights, takeaways and officer notes. Reports are built and frozen on the server
// (api/_lib/reports.mjs); here a month calendar picks the period, like choosing dates when booking.
import { esc } from './firebase.js';

const short = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const when = t => (t ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const n = v => (v == null ? '—' : Number(v).toLocaleString());
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ym = (y, i) => `${y}-${String(i + 1).padStart(2, '0')}`;
const mi = m => Number(m.slice(5)) - 1;
const order = (a, b) => (a <= b ? [a, b] : [b, a]);
const keyOf = (a, b) => (a === b ? a : `${a}_${b}`);
const count = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + mi(b) - mi(a) + 1;
const label = (a, b = a) => (a === b ? `${FULL[mi(a)]} ${a.slice(0, 4)}`
  : a.slice(0, 4) === b.slice(0, 4) ? `${MON[mi(a)]} – ${MON[mi(b)]} ${b.slice(0, 4)}` : `${MON[mi(a)]} ${a.slice(0, 4)} – ${MON[mi(b)]} ${b.slice(0, 4)}`);
const MAX = 12;

let S = null;   // { list, key, doc, msg, busy, notes, pick: { open, year, a, b } }

export async function open(ctx, key) {
  if (!S) S = { list: null, key: null, doc: null, msg: null, busy: null, notes: null, pick: { open: false } };
  if (!S.list) S.list = await ctx.api('reportsList', {});
  const want = key || (S.list.reports[0] && S.list.reports[0].key) || null;
  if (want && (!S.doc || S.doc.key !== want)) {
    S.doc = S.list.reports.some(r => r.key === want) ? norm(await ctx.api('reportGet', { key: want })) : null;
    S.notes = S.doc ? S.doc.notes : null;
  }
  S.key = want;
  return view(ctx);
}
// reports saved before spans existed only know their month
function norm(doc) {
  const R = doc.report;
  R.start = R.start || R.month; R.end = R.end || R.month; R.months = R.months || 1;
  R.prevLabel = R.prevLabel || FULL[mi(R.trend[R.trend.length - 2] ? R.trend[R.trend.length - 2].month : R.start)];
  doc.key = doc.key || doc.month;
  return doc;
}

/* ---------- the month calendar ---------- */
function calendar() {
  const { year, a, b } = S.pick, cur = S.list.current, has = new Set(S.list.months);
  const saved = new Map(S.list.reports.map(r => [r.key, r]));
  const [lo, hi] = a ? order(a, b || a) : [null, null];
  const first = S.list.months.length ? Number(S.list.months[S.list.months.length - 1].slice(0, 4)) : Number(cur.slice(0, 4));
  const k = a ? keyOf(lo, hi) : null, len = a ? count(lo, hi) : 0, tooLong = len > MAX;
  const status = !a ? 'Click a month for a one-month report, or click two months to cover everything between them.'
    : !b ? `<b>${label(a)}</b> · click another month to make it a span, or continue with one month.`
    : `<b>${label(lo, hi)}</b> · ${len} month${len === 1 ? '' : 's'}${tooLong ? ` <span class="s-error">· up to ${MAX} months</span>` : ''}`;
  return `<div class="rp-pop" role="dialog" aria-label="Choose the report period">
    <div class="rp-cal-h"><button type="button" class="rp-yr" data-rp="yr" data-by="-1" ${year <= first ? 'disabled' : ''} aria-label="Previous year">‹</button>
      <b>${year}</b><button type="button" class="rp-yr" data-rp="yr" data-by="1" ${year >= Number(cur.slice(0, 4)) ? 'disabled' : ''} aria-label="Next year">›</button></div>
    <div class="rp-cal">${MON.map((x, i) => { const m = ym(year, i), fut = m > cur, inR = lo && m >= lo && m <= hi;
      return `<button type="button" class="rp-m${has.has(m) ? ' has-ev' : ''}${inR ? ' in' : ''}${m === lo || m === hi ? ' edge' : ''}" data-m="${m}" ${fut ? 'disabled' : ''}
        aria-pressed="${!!inR}" title="${FULL[i]} ${year}${has.has(m) ? '' : ' · no events'}${saved.has(m) ? ' · report saved' : ''}">${x}${saved.has(m) ? '<i></i>' : ''}</button>`; }).join('')}</div>
    <div class="rp-cal-key"><span><i class="k-ev"></i>had events</span><span><i class="k-dot"></i>report saved</span></div>
    <p class="rp-cal-status">${status}</p>
    <div class="rp-cal-act"><button type="button" class="btn small quiet" data-rp="clear" ${a ? '' : 'disabled'}>Clear</button>
      ${k && saved.has(k) ? `<button type="button" class="btn small primary" data-rp="go">Open report</button>`
        : `<button type="button" class="btn small primary" data-rp="gen" ${!a || tooLong || S.busy ? 'disabled' : ''}>${S.busy === 'gen' ? 'Generating…' : 'Generate report'}</button>`}</div>
    ${S.list.reports.length ? `<div class="rp-saved"><span class="eyebrow">Saved reports</span><div>${S.list.reports.map(r => `<a class="chip${r.key === S.key ? ' on' : ''}" href="dashboard.html#reports/${esc(r.key)}">${esc(r.label)}${r.partial ? ' <em>to date</em>' : ''}</a>`).join('')}</div></div>` : ''}
  </div>`;
}

function toolbar() {
  const R = S.doc && S.doc.report;
  return `<div class="rp-tools">
    <div class="rp-period"><button type="button" class="rp-trigger" data-rp="cal" aria-expanded="${S.pick.open}" aria-haspopup="dialog">
      <span class="eyebrow">Report period</span><b>${R ? esc(label(R.start, R.end)) : 'Choose months'}</b><span class="chev" aria-hidden="true">▾</span></button>
      ${S.pick.open ? calendar() : ''}</div>
    <span class="grow"></span>
    ${S.doc ? `<button class="btn small quiet" data-rp="regen" ${S.busy ? 'disabled' : ''}>${S.busy === 'regen' ? 'Updating…' : 'Regenerate'}</button>
      <button class="btn small" data-rp="print">Print / PDF</button>` : ''}
  </div>${S.msg ? `<div class="note ${S.msg.ok ? '' : 'err'}" style="margin:-6px 0 18px">${esc(S.msg.text)}</div>` : ''}`;
}

// change from last month: ▲/▼ with "good" or "bad" colouring (more docked points is worse)
function delta(cur, prev, { unit = '', pts = false, worseUp = false } = {}) {
  if (cur == null || prev == null) return '';
  const d = cur - prev;
  if (d === 0) return '<span class="rp-d">no change</span>';
  const good = worseUp ? d < 0 : d > 0;
  const txt = pts ? `${Math.abs(d)} pts` : prev && !unit ? `${Math.abs(Math.round((d / Math.abs(prev)) * 100))}%` : `${Math.abs(d).toLocaleString()}${unit}`;
  return `<span class="rp-d ${good ? 'good' : 'bad'}">${d > 0 ? '▲' : '▼'} ${txt}</span>`;
}
function spark(trend, key) {
  const v = trend.map(t => t[key]);
  if (v.filter(x => x != null).length < 2) return '';
  const lo = Math.min(...v.filter(x => x != null)), hi = Math.max(...v.filter(x => x != null)), y = x => 22 - ((x - lo) / (hi - lo || 1)) * 18;
  const pts = v.map((x, i) => (x == null ? null : `${(i * 100) / (v.length - 1)},${y(x).toFixed(1)}`)).filter(Boolean).join(' ');
  return `<svg viewBox="0 0 100 26" preserveAspectRatio="none" class="rp-spark" aria-hidden="true"><polyline points="${pts}"/></svg>`;
}

export function view(ctx) {
  const { P, me } = ctx;
  if (!S.doc) {
    return `${toolbar()}
      <section class="card empty"><div class="serif">No reports yet</div>
      <p class="faint" style="margin-top:10px">Minerva writes last month’s report automatically on the 1st. ${S.list.months.length ? 'Open <b>Report period</b> above, pick one month or a span, and press Generate.' : 'Reports appear once events have happened.'}</p></section>`;
  }
  const R = S.doc.report, k = R.kpis, t = R.trend;
  const p = R.prev.events ? R.prev : {};   // nothing to compare with if the period before had no events
  const who = m => (P.can(me, 'memberProfiles') ? `<a class="link" href="dashboard.html#member/${esc(m.id)}">${esc(m.name)}</a>` : esc(m.name));
  const evLink = e => (P.can(me, 'eventInsights') || P.can(me, 'dockPoints') ? `<a class="link" href="dashboard.html#event/${esc(e.id)}">${esc(e.name)}</a>` : esc(e.name));
  const prevName = R.prevLabel, unit = R.months === 1 ? 'month' : 'period';
  const tile = (val, label, d, sp = '') => `<div class="rp-k"><div><b>${val}</b>${d}</div><span class="lab">${label}</span>${sp}</div>`;
  const [y, mo] = R.end.split('-');
  const last = new Date(Number(y), Number(mo), 0).getDate();
  return `${toolbar()}
    <p class="faint" style="font-size:14px;margin:0 0 4px">${esc(short(R.start + '-01'))}${R.start.slice(0, 4) !== R.end.slice(0, 4) ? ', ' + R.start.slice(0, 4) : ''} – ${esc(short(R.end + '-' + last))}, ${R.end.slice(0, 4)}${R.months > 1 ? ` · ${R.months} months` : ''}${R.partial ? ' · <span class="s-warn">to date</span>' : ''} · ${R.prev.events ? `compared with ${R.partial ? 'all of ' : ''}${esc(prevName)}` : `no events in ${esc(prevName)} to compare with`}
      · generated ${esc(when(S.doc.generatedAt))} ${S.doc.auto ? 'automatically' : S.doc.generatedByEmail ? 'by ' + esc(S.doc.generatedByEmail) : ''}</p>
    <div class="rp-grid">
      ${tile(n(k.turnout), 'Total turnout', delta(k.turnout, p.turnout), spark(t, 'turnout'))}
      ${tile(n(k.avg), 'Avg per event', delta(k.avg, p.avg, { unit: ' ' }), spark(t, 'avg'))}
      ${tile(k.showUp == null ? '—' : k.showUp + '%', 'Show-up rate', delta(k.showUp, p.showUp, { pts: true }), spark(t, 'showUp'))}
      ${tile(n(k.firstTimers), 'First-timers', delta(k.firstTimers, p.firstTimers, { unit: ' ' }), spark(t, 'firstTimers'))}
      ${tile(n(k.paidMembers), 'Paid members', '<span class="rp-d">at report time</span>')}
      ${tile(k.activePct == null ? '—' : k.activePct + '%', 'Paid members active', delta(k.activePct, p.activePct, { pts: true }), `<em class="kpi-note">${k.active} came to at least one event</em>`)}
      ${tile(n(k.pointsEarned), 'Points earned', delta(k.pointsEarned, p.pointsEarned))}
      ${tile(k.pointsDocked ? '−' + Math.abs(k.pointsDocked).toLocaleString() : '0', 'Points docked', `<span class="rp-d">${k.docks} no-show${k.docks === 1 ? '' : 's'} docked</span>`)}
    </div>
    <div class="rp-cols">
      <div>
        <section class="card"><div class="card-h"><span class="eyebrow">Events · ${R.events.length}</span></div>
          ${R.events.length ? `<div class="table-wrap"><table class="data compact" style="min-width:0"><thead><tr><th>Date</th><th>Event</th><th class="num">Turnout</th><th class="num">Show-up</th><th class="num">Docked</th><th class="num">Rating</th></tr></thead>
            <tbody>${R.events.map(e => `<tr><td><span class="mono">${esc(short(e.date))}</span></td><td>${evLink(e)}</td><td class="num">${e.turnout}</td>
              <td class="num">${e.showUp == null ? '<span class="faint">—</span>' : e.showUp + '%'}</td><td class="num">${e.docked || '<span class="faint">—</span>'}</td>
              <td class="num">${e.rating ? `${e.rating.avg}<span class="faint"> / ${e.rating.of}</span>` : '<span class="faint">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
            : `<p class="faint">No events this ${unit}.</p>`}</section>
        <section class="card"><div class="card-h"><span class="eyebrow">Members</span></div>
          <table class="data compact rp-mem" style="min-width:0"><tbody>
            <tr><th>Most active</th><td>${R.members.mostActive.length ? R.members.mostActive.map(m => `${who(m)} <span class="faint">${m.events}</span>`).join(', ') : '<span class="faint">—</span>'}</td></tr>
            <tr><th>Gone quiet</th><td>${R.members.quiet.length ? `<details><summary>${R.members.quiet.length} paid member${R.members.quiet.length === 1 ? '' : 's'} active in ${esc(prevName)}, none this ${unit}</summary><div style="margin-top:6px">${R.members.quiet.map(who).join(', ')}</div></details>` : '<span class="faint">Nobody</span>'}</td></tr>
            <tr><th>Top of HOA</th><td>${R.members.topHoa.length ? R.members.topHoa.map(m => `${who(m)} <span class="faint">${m.points}</span>`).join(' · ') : '<span class="faint">—</span>'}</td></tr>
          </tbody></table></section>
      </div>
      <div>
        <section class="card"><div class="card-h"><span class="eyebrow">Takeaways</span></div>
          <ul class="ev-notes">${R.takeaways.map(x => `<li>${x}</li>`).join('')}</ul>
          <p class="faint" style="font-size:12.5px;margin-top:10px">Written automatically from the numbers.</p></section>
        <section class="card"><div class="card-h"><span class="eyebrow">Officer notes</span></div>
          <form class="rp-notes" novalidate><textarea class="input" name="notes" rows="6" maxlength="4000" placeholder="Decisions, follow-ups, context for the board…">${esc(S.notes || '')}</textarea>
            <div class="rp-print-notes">${esc(S.notes || '')}</div>
            <div style="display:flex;gap:12px;align-items:center;margin-top:10px"><button class="btn small" type="submit" ${S.busy ? 'disabled' : ''}>${S.busy === 'notes' ? 'Saving…' : 'Save notes'}</button>
              <span class="faint" style="font-size:12.5px">${S.doc.notesByEmail ? `Last edited by ${esc(S.doc.notesByEmail)} · ${esc(when(S.doc.notesAt))}` : 'Kept when the report is regenerated.'}</span></div></form></section>
      </div>
    </div>`;
}

export function bind(ctx, rerender, go) {
  const root = document.getElementById('view');
  const act = async (key, fn) => {
    S.busy = key; S.msg = null; rerender();
    try { await fn(); } catch (e) { S.msg = { ok: false, text: e.message }; }
    S.busy = null; rerender();
  };
  const paintRange = hover => {   // live preview while choosing the second month, without redrawing
    const { a, b } = S.pick; if (!a || b) return;
    const [lo, hi] = order(a, hover || a);
    root.querySelectorAll('.rp-m').forEach(x => { const m = x.dataset.m; x.classList.toggle('in', m >= lo && m <= hi); x.classList.toggle('edge', m === lo || m === hi); });
  };
  root.oninput = e => { if (e.target.name === 'notes') S.notes = e.target.value; };
  root.onmouseover = e => { const c = e.target.closest('.rp-m'); if (c && !c.disabled) paintRange(c.dataset.m); };
  root.onkeydown = e => { if (e.key === 'Escape' && S.pick.open) { S.pick.open = false; rerender(); } };
  root.onclick = e => {
    if (S.pick.open && !e.target.closest('.rp-period')) { S.pick.open = false; rerender(); return; }
    const m = e.target.closest('.rp-m');
    if (m) {
      const p = S.pick;
      if (!p.a || p.b) { p.a = m.dataset.m; p.b = null; } else { [p.a, p.b] = order(p.a, m.dataset.m); }
      rerender(); return;
    }
    const b = e.target.closest('[data-rp]'); if (!b) return;
    const p = S.pick, R = S.doc && S.doc.report;
    switch (b.dataset.rp) {
      case 'cal':
        S.pick = p.open ? { open: false } : { open: true, a: R ? R.start : null, b: R ? R.end : null, year: Number((R ? R.end : S.list.current).slice(0, 4)) };
        return rerender();
      case 'yr': p.year += Number(b.dataset.by); return rerender();
      case 'clear': p.a = p.b = null; return rerender();
      case 'go': { const [lo, hi] = order(p.a, p.b || p.a); S.pick = { open: false }; return go(keyOf(lo, hi)); }
      case 'gen': {
        const [lo, hi] = order(p.a, p.b || p.a), key = keyOf(lo, hi);
        return act('gen', async () => { S.doc = norm(await ctx.api('reportGenerate', { key })); S.notes = S.doc.notes; S.list = await ctx.api('reportsList', {}); S.pick = { open: false }; ctx.toast(`${S.doc.report.label} report generated.`); go(key); });
      }
      case 'print': return window.print();
      case 'regen':
        if (confirm(`Rebuild the ${S.doc.report.label} report from today’s data? Officer notes are kept.`))
          act('regen', async () => { S.doc = norm(await ctx.api('reportGenerate', { key: S.doc.key })); S.list = await ctx.api('reportsList', {}); ctx.toast('Report updated.'); });
    }
  };
  root.onsubmit = e => {
    e.preventDefault();
    if (e.target.classList.contains('rp-notes')) {
      act('notes', async () => { await ctx.api('reportNotes', { key: S.doc.key, notes: S.notes || '' }); S.doc = norm(await ctx.api('reportGet', { key: S.doc.key })); ctx.toast('Notes saved.'); });
    }
  };
}

export const title = () => (S && S.doc ? (R => (R.start === R.end ? `${FULL[mi(R.start)]} <em>${R.start.slice(0, 4)}</em>` : `${esc(label(R.start, R.end).replace(/ \d{4}$/, ''))} <em>${R.end.slice(0, 4)}</em>`))(S.doc.report) : '<em>Reports</em>');
export const reset = () => { S = null; };
