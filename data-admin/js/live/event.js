// Minerva · event page (dashboard.html#event/<id>)
//
// Executive: turnout notes worked out from the statistics, uploaded feedback (CSV, Excel,
// PDF or text, read in this browser; only the responses/text are stored), and the full
// list of attendees. Executive and Internal Relations: no-shows and docked points. Any member who
// didn't attend can be docked once per event (sign-up list or not), with a reason the member sees in
// their portal; deductions can be edited or removed. The server checks every action again.
import * as C from './charts.js';

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const today = () => new Date().toISOString().slice(0, 10);
const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const PII = /e-?mail|phone|eid|\bid\b|student ?number/i;   // feedback columns dropped before upload

let S = null;   // { ev, detail, msg, busy, open }

/* ---------- automatic notes, from the numbers ---------- */
function notes(D, ev, detail) {
  const out = [];
  const mix = id => D.mix[id] || { paid: 0, waiting: 0, unpaid: 0, total: 0 };
  const m = mix(ev.id), cat = (D.catById[ev.categoryId] || {}).name || 'event';
  const peers = D.events.filter(e => e.id !== ev.id && e.categoryId === ev.categoryId && e.date <= today() && mix(e.id).total > 0);
  if (!m.total) return [`No sign-ins recorded for this event yet.`];
  if (peers.length >= 2) {
    const avg = peers.reduce((n, e) => n + mix(e.id).total, 0) / peers.length, d = Math.round(((m.total - avg) / avg) * 100);
    out.push(`<b>Turnout was ${m.total}</b>, ${Math.abs(d) < 5 ? 'in line with' : `${Math.abs(d)}% ${d > 0 ? 'above' : 'below'}`} the average ${esc(cat)} (${Math.round(avg)} across ${peers.length} others).`);
  } else out.push(`<b>Turnout was ${m.total}.</b> There aren’t enough other ${esc(cat)} events yet to compare against.`);
  const prev = peers.filter(e => e.date < ev.date).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (prev) { const p = mix(prev.id).total; out.push(`That’s ${m.total === p ? 'the same as' : `${m.total > p ? 'up' : 'down'} ${Math.abs(m.total - p)} from`} ${esc(prev.name)} (${p}).`); }
  out.push(`${pct(m.paid, m.total)}% were paid members${m.unpaid ? `; ${m.unpaid} were unpaid members or guests` : ''}${m.waiting ? `; ${m.waiting} sign-in${m.waiting === 1 ? '' : 's'} still waiting for review` : ''}.`);
  const first = Object.values(D.first).filter(e => e === ev.id).length;
  if (m.paid) out.push(`${first} paid member${first === 1 ? '' : 's'} came for the first time this semester (${pct(first, m.paid)}% of paid attendees)${first >= 5 ? ', a strong recruiting event' : ''}.`);
  const attendees = new Set(D.attendance.filter(a => a.eventId === ev.id).map(a => a.memberId));
  const later = D.events.filter(e => e.date > ev.date && e.date <= today()).map(e => e.id);
  if (later.length && attendees.size) {
    const back = [...attendees].filter(id => D.attendance.some(a => a.memberId === id && later.includes(a.eventId))).length;
    out.push(`${pct(back, attendees.size)}% of its attendees have come to another event since.`);
  }
  if (detail && detail.signedUp.length) {
    const signed = new Set(detail.signedUp), came = [...signed].filter(id => attendees.has(id)).length, walkIns = [...attendees].filter(id => !signed.has(id)).length;
    out.push(`<b>${came} of ${signed.size} sign-ups attended (${pct(came, signed.size)}% show-up)</b>, ${signed.size - came} no-show${signed.size - came === 1 ? '' : 's'}${walkIns ? `, plus ${walkIns} walk-in${walkIns === 1 ? '' : 's'} who didn’t sign up` : ''}.`);
  }
  if (detail) {
    const dk = detail.deductions || [], names = list => list.map(d => esc((D.members.find(x => x.id === d.memberId) || {}).name || 'a member'));
    if (dk.length) out.push(`<b>${dk.length} member${dk.length === 1 ? ' was' : 's were'} docked for not showing up</b> (${dk.reduce((n, d) => n - d.points, 0)} pts in total): ${names(dk).join(', ')}.`);
    const pending = detail.signedUp.filter(id => !attendees.has(id) && !dk.some(d => d.memberId === id)).map(id => ({ memberId: id }));
    if (pending.length) out.push(`${pending.length} no-show${pending.length === 1 ? ' hasn’t' : 's haven’t'} been docked yet: ${names(pending).join(', ')}.`);
  }
  return out.concat(feedbackNotes(detail, m.total));
}

/* A form to dock one member for an event. Used on the event page and on the events list. */
export function dockForm(D, { ev = null, events = null, exclude = new Set(), first = [], key, busy, fields, id = '' }) {
  const fe = f => (fields && fields[f] ? `<span class="field-err">${esc(fields[f])}</span>` : '');
  const opt = m => `<option value="${esc(m.id)}">${esc(m.name)}${m.paid ? '' : ' (unpaid)'}</option>`;
  const firstSet = new Set(first), pool = D.members.filter(m => !exclude.has(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  const top = pool.filter(m => firstSet.has(m.id)), rest = pool.filter(m => !firstSet.has(m.id));
  return `<form class="corr-form dock-new" ${id ? `id="${id}"` : ''} data-key="${esc(key)}" novalidate style="grid-template-columns:${events ? 'minmax(0,1.1fr) ' : ''}minmax(0,1fr) 84px minmax(0,1.6fr) auto;align-items:start">
    ${events ? `<div><select class="input" name="eventId" aria-label="Event">${events.map(e => `<option value="${esc(e.id)}" ${ev && ev.id === e.id ? 'selected' : ''}>${esc(e.name)} · ${esc(e.date.slice(5).replace('-', '/'))}</option>`).join('')}</select>${fe('eventId')}</div>` : ''}
    <div><select class="input" name="memberId" aria-label="Member" required><option value="">Choose a member…</option>
      ${top.length ? `<optgroup label="Signed up, didn’t attend">${top.map(opt).join('')}</optgroup><optgroup label="Everyone else who didn’t attend">${rest.map(opt).join('')}</optgroup>` : rest.map(opt).join('')}</select>${fe('memberId')}</div>
    <div><input class="input" name="amount" type="number" min="1" max="100" value="${ev ? ev.points : 10}" aria-label="Points to dock">${fe('amount')}</div>
    <div><input class="input" name="reason" value="${ev ? `Signed up for ${esc(ev.name)} but didn’t attend.` : ''}" maxlength="300" placeholder="Reason the member will see" aria-label="Reason the member will see">${fe('reason')}</div>
    <button class="btn primary" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Dock points'}</button></form>`;
}

// Ratings and choice questions summarised across every uploaded response file.
function feedbackNotes(detail, turnout) {
  if (!detail || !detail.feedback) return [];
  const tables = detail.feedback.map(f => JSON.parse(f.data)).filter(d => d.headers);
  if (!tables.length) return detail.feedback.length ? [`${detail.feedback.length} feedback document${detail.feedback.length === 1 ? '' : 's'} uploaded (text only, no ratings to average).`] : [];
  const out = [], n = tables.reduce((k, t) => k + t.rows.length, 0);
  out.push(`<b>${n} feedback response${n === 1 ? '' : 's'}</b>${turnout ? ` (${pct(n, turnout)}% of turnout)` : ''}.`);
  tables.forEach(t => t.headers.forEach((h, i) => {
    const vals = t.rows.map(r => String(r[i] || '').trim()).filter(Boolean);
    if (vals.length < Math.max(3, t.rows.length * 0.5)) return;
    const nums = vals.map(v => Number(v.replace(/\/.*$/, ''))).filter(v => Number.isFinite(v));
    if (nums.length >= vals.length * 0.8 && Math.min(...nums) >= 0 && Math.max(...nums) <= 10) {
      const top = Math.max(...nums) <= 5 ? 5 : 10, avg = nums.reduce((a, b) => a + b, 0) / nums.length;
      out.push(`“${esc(h)}”: average <b>${avg.toFixed(1)} / ${top}</b> across ${nums.length} answers.`);
      return;
    }
    const counts = {}; vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
    const kinds = Object.keys(counts), avgLen = vals.reduce((k, v) => k + v.length, 0) / vals.length;
    if (kinds.length <= 6 && kinds.length < vals.length && avgLen <= 25) {   // a multiple-choice question (answers repeat and are short)
      const [best, k] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      out.push(`“${esc(h)}”: most said <b>${esc(best)}</b> (${pct(k, vals.length)}%).`);
    } else if (vals.some(v => v.length > 25)) out.push(`“${esc(h)}”: ${vals.length} written comment${vals.length === 1 ? '' : 's'} (below).`);
  }));
  return out;
}

/* ---------- reading feedback files in the browser ---------- */
async function loadScript(src) {
  await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Couldn’t load the file reader. Check your connection.')); document.head.appendChild(s); });
}
async function pdfText(file) {
  const base = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/';
  const pdfjs = await import(base + 'pdf.min.mjs');
  try { pdfjs.GlobalWorkerOptions.workerPort = new Worker(URL.createObjectURL(new Blob([`import '${base}pdf.worker.min.mjs';`], { type: 'text/javascript' })), { type: 'module' }); }
  catch (e) { pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs'; }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let text = '';
  for (let p = 1; p <= Math.min(doc.numPages, 60); p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    text += c.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('') + '\n\n';
  }
  return text.replace(/[ \t]+\n/g, '\n').trim();
}
async function readFeedback(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (file.size > 15 * 1024 * 1024) throw new Error('That file is over 15 MB.');
  if (ext === 'pdf') return { kind: 'pdf', text: await pdfText(file) };
  if (ext === 'txt' || ext === 'md') return { kind: 'txt', text: await file.text() };
  let grid;
  if (ext === 'csv' || ext === 'tsv') grid = window.MinervaIngest.parseCSV(await file.text());
  else if (ext === 'xlsx' || ext === 'xls') {
    if (!window.XLSX) await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
    grid = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  } else throw new Error('Upload a CSV, Excel, PDF or text file.');
  const I = window.MinervaIngest, t = I.toTable(grid, I.detectHeaderRow(grid));
  const keep = t.headers.map((h, i) => (PII.test(h) ? -1 : i)).filter(i => i >= 0);   // contact columns never leave this browser
  return { kind: ext === 'csv' || ext === 'tsv' ? 'csv' : 'xlsx', dropped: t.headers.filter(h => PII.test(h)),
    headers: keep.map(i => t.headers[i]), rows: t.rows.filter(r => r.some(c => String(c || '').trim())).map(r => keep.map(i => String(r[i] == null ? '' : r[i]))) };
}

/* ---------- page ---------- */
export async function open(ctx, eventId) {
  const { D, api, P, me } = ctx;
  const ev = D.events.find(e => e.id === eventId);
  if (!ev) return `<section class="card empty"><div class="serif">Event not found</div><a class="link" href="dashboard.html#events">← All events</a></section>`;
  if (!S || S.ev.id !== eventId) S = { ev, detail: null, msg: {}, busy: {}, open: {} };
  if (!S.detail) S.detail = await api('eventDetail', { eventId });
  return view(ctx);
}

export function view({ D, P, me }) {
  const name = x => (P.can(me, 'memberProfiles') ? `<a class="link" href="dashboard.html#member/${esc(x.id)}">${esc(x.name)}</a>` : esc(x.name));
  const { ev, detail, msg, busy } = S;
  const exec = P.can(me, 'eventInsights'), dock = P.can(me, 'dockPoints');
  const m = D.mix[ev.id] || { paid: 0, waiting: 0, unpaid: 0, total: 0 };
  const cat = (D.catById[ev.categoryId] || {}).name || ev.categoryId || '';
  const attendees = D.attendance.filter(a => a.eventId === ev.id).map(a => ({ a, m: D.members.find(x => x.id === a.memberId) })).filter(x => x.m).sort((x, y) => x.m.name.localeCompare(y.m.name));
  const came = new Set(attendees.map(x => x.m.id));
  const docked = new Map((detail.deductions || []).map(d => [d.memberId, d]));
  const noShows = detail.signedUp.filter(id => !came.has(id)).map(id => D.members.find(x => x.id === id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const note = k => (msg[k] ? `<div class="note ${msg[k].ok ? '' : 'err'}" style="margin-top:10px">${esc(msg[k].text)}</div>` : '');
  const fe = (k, f) => (msg[k] && msg[k].fields && msg[k].fields[f] ? `<span class="field-err">${esc(msg[k].fields[f])}</span>` : '');
  const stat = (n, l, sub) => `<div class="stat"><b>${n}</b><span>${l}${sub ? `<em class="kpi-note">${sub}</em>` : ''}</span></div>`;
  const signed = detail.signedUp.length;

  return `<p style="margin-bottom:18px"><a class="link" href="dashboard.html#events">← All events</a></p>
    <p class="faint" style="font-size:14px;margin:-6px 0 20px">${esc(fmt(ev.date))} · ${esc(cat)} · ${ev.points} pts</p>
    <div class="stats" style="margin-top:0">
      ${stat(m.total, 'Turnout', `${m.paid} paid · ${m.unpaid} unpaid & guests`)}
      ${stat(attendees.length, 'Members credited')}
      ${signed ? stat(`${pct([...came].filter(id => detail.signedUp.includes(id)).length, signed)}%`, 'Show-up rate', `${signed} signed up · ${noShows.length} no-show${noShows.length === 1 ? '' : 's'} · ${docked.size} docked`)
        : stat(docked.size, 'No-shows docked', docked.size ? `${-[...docked.values()].reduce((n, d) => n + d.points, 0)} pts · no sign-up list linked` : 'no sign-up list linked')}
      ${stat(Object.values(D.first).filter(e => e === ev.id).length, 'First-timers')}
    </div>

    ${exec ? `<section class="card"><div class="card-h"><span class="eyebrow">What the numbers say</span></div>
      <ul class="ev-notes">${notes(D, ev, detail).map(t => `<li>${t}</li>`).join('')}</ul>
      <p class="faint" style="font-size:12.5px;margin-top:10px">Worked out automatically from attendance, sign-ups and uploaded feedback.</p></section>` : ''}

    ${exec ? `<section class="card"><div class="card-h"><span class="eyebrow">Feedback · ${detail.feedback.length} upload${detail.feedback.length === 1 ? '' : 's'}</span>
        <label class="btn small primary" for="fb-file">${busy.fb ? 'Reading…' : 'Upload feedback'}</label><input type="file" id="fb-file" accept=".csv,.tsv,.xlsx,.xls,.pdf,.txt" hidden></div>
      <p class="faint" style="font-size:13px">CSV or Excel exports of a feedback form, or a PDF or text file. The file is read in your browser and only the responses or text are saved, visible to Executive only. Email, phone and EID columns are removed first.</p>${note('fb')}
      ${detail.feedback.map(f => { const d = JSON.parse(f.data); return `<div class="req-item">
        <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${esc(f.fileName)}</b><span class="faint">${d.rows ? `${d.rows.length} responses` : 'text'}${f.uploadedByEmail ? ' · ' + esc(f.uploadedByEmail) : ''}</span><span class="grow"></span>
          <button class="btn small quiet" data-ev="fb-toggle" data-id="${esc(f.id)}">${S.open[f.id] ? 'Hide' : 'View'}</button><button class="btn small quiet" data-ev="fb-delete" data-id="${esc(f.id)}">Delete</button></div>
        ${S.open[f.id] ? (d.rows ? `<div class="table-wrap" style="margin-top:8px;max-height:420px;overflow:auto"><table class="data compact" style="min-width:0"><thead><tr>${d.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
          <tbody>${d.rows.slice(0, 200).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${d.rows.length > 200 ? `<p class="faint" style="font-size:12.5px">Showing 200 of ${d.rows.length}.</p>` : ''}`
          : `<pre class="ev-text">${esc(d.text.slice(0, 6000))}${d.text.length > 6000 ? '\n…' : ''}</pre>`) : ''}
      </div>`; }).join('')}
    </section>` : ''}

    ${dock ? `<section class="card" id="no-shows"><div class="card-h"><span class="eyebrow">No-shows &amp; docked points · ${docked.size}</span></div>
      <p class="faint" style="font-size:13px">${signed ? `${noShows.length} of ${signed} members who signed up didn’t attend.` : 'No sign-up list is linked to this event, so Minerva can’t spot no-shows on its own; choose the member below.'}
        Docking takes points off their total, once per event, and they see your reason in their member portal. Every change is logged.</p>
      ${[...docked.values()].map(d => { const x = D.members.find(y => y.id === d.memberId) || { id: d.memberId, name: 'Unknown member' }, k = 'e:' + d.id; return `<div class="req-item">
        <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><span class="mv down">−${-d.points}</span><b style="font-weight:400">${name(x)}</b>
          <span class="faint">${d.signedUp || detail.signedUp.includes(x.id) ? 'signed up, didn’t attend' : 'docked without a sign-up'}${d.awardedByEmail ? ' · by ' + esc(d.awardedByEmail) : ''}${d.editedByEmail ? ' · edited by ' + esc(d.editedByEmail) : ''}</span></div>
        <form class="corr-form dock-edit" data-id="${esc(d.id)}" style="margin-top:6px;grid-template-columns:84px minmax(0,1fr) auto auto" novalidate>
          <div><input class="input" name="amount" type="number" min="1" max="100" value="${-d.points}" aria-label="Points docked">${fe(k, 'amount')}</div>
          <div><input class="input" name="reason" value="${esc(d.reason || '')}" maxlength="300" aria-label="Reason the member sees">${fe(k, 'reason')}</div>
          <button class="btn" type="submit" ${busy[k] ? 'disabled' : ''}>Save</button>
          <button class="btn quiet" type="button" data-ev="undock" data-id="${esc(d.id)}">Remove</button></form>${note(k)}</div>`; }).join('')}
      ${noShows.filter(x => !docked.has(x.id)).map(x => `<div class="req-item">
        <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${name(x)}</b><span class="faint">${esc(x.year || '')} · signed up, didn’t attend · not docked</span></div>
        <form class="corr-form dock-form" data-member="${esc(x.id)}" style="margin-top:6px;grid-template-columns:84px minmax(0,1fr) auto" novalidate>
          <div><input class="input" name="amount" type="number" min="1" max="100" value="${ev.points}" aria-label="Points to dock">${fe('d:' + x.id, 'amount')}</div>
          <div><input class="input" name="reason" value="Signed up for ${esc(ev.name)} but didn’t attend." maxlength="300" aria-label="Reason the member will see">${fe('d:' + x.id, 'reason')}</div>
          <button class="btn" type="submit" ${busy['d:' + x.id] ? 'disabled' : ''}>Dock points</button></form>${note('d:' + x.id)}
      </div>`).join('')}
      <div class="req-item"><span class="eyebrow" style="display:block;margin-bottom:8px">Dock a member</span>
        ${dockForm(D, { ev, exclude: new Set([...came, ...docked.keys()]), first: noShows.map(x => x.id), key: 'new', busy: busy.new, fields: msg.new && msg.new.fields })}${note('new')}</div>
    </section>` : ''}

    ${exec ? `<section class="card"><details ${S.open.att ? 'open' : ''} data-ev="att"><summary class="ev-summary"><span class="eyebrow">Attendees · ${attendees.length}</span><span class="faint" style="font-size:13px">${m.unpaid + m.waiting ? `plus ${m.unpaid + m.waiting} sign-ins not matched to a paid member` : ''}</span></summary>
      <div class="table-wrap" style="margin-top:10px"><table class="data compact" style="min-width:0"><thead><tr><th>Member</th><th>Year</th><th>Signed up</th><th>Recorded from</th></tr></thead>
        <tbody>${attendees.map(x => `<tr><td>${name(x.m)}${x.m.paid ? '' : ' <span class="s-warn">unpaid</span>'}</td><td>${esc(x.m.year || '')}</td><td>${signed ? (detail.signedUp.includes(x.m.id) ? 'Yes' : '<span class="faint">walk-in</span>') : '—'}</td><td class="faint">${esc(x.a.source || 'sign-in')}</td></tr>`).join('')}</tbody></table></div></details></section>` : ''}`;
}

/* ---------- actions ---------- */
export function bind(ctx, rerender) {
  const root = document.getElementById('view');
  const act = async (key, fn) => {
    S.busy[key] = true; S.msg[key] = null; rerender();
    try { await fn(); } catch (e) { S.msg[key] = e.fields ? { fields: e.fields } : { ok: false, text: e.message }; }
    S.busy[key] = false; rerender();
  };
  const refresh = async () => { S.detail = await ctx.api('eventDetail', { eventId: S.ev.id }); };
  root.onclick = e => {
    const b = e.target.closest('[data-ev]'); if (!b || b.tagName === 'DETAILS') return;
    const id = b.dataset.id;
    if (b.dataset.ev === 'fb-toggle') { S.open[id] = !S.open[id]; rerender(); }
    if (b.dataset.ev === 'fb-delete' && confirm('Delete these feedback responses from Minerva? (Your original file isn’t affected.)')) act('fb', async () => { await ctx.api('feedbackDelete', { id }); await refresh(); });
    if (b.dataset.ev === 'undock' && confirm('Remove this deduction? The member gets the points back. This is logged.')) act('e:' + id, async () => { await ctx.api('pointsRevoke', { id }); await refresh(); await ctx.reload(); ctx.toast('Deduction removed.'); });
  };
  if (!root.dataset.evBound) {   // 'toggle' doesn't bubble, so listen once in the capture phase
    root.dataset.evBound = '1';
    root.addEventListener('toggle', e => { if (S && e.target.dataset && e.target.dataset.ev === 'att') S.open.att = e.target.open; }, true);
  }
  root.onchange = e => {
    if (e.target.id !== 'fb-file' || !e.target.files[0]) return;
    const file = e.target.files[0];
    act('fb', async () => {
      const f = await readFeedback(file);
      const res = await ctx.api('feedbackUpload', Object.assign({ eventId: S.ev.id, fileName: file.name }, f));
      await refresh();
      S.msg.fb = { ok: true, text: `Saved ${res.responses != null ? res.responses + ' responses' : 'the text'} from ${file.name}.${f.dropped && f.dropped.length ? ` Removed: ${f.dropped.join(', ')}.` : ''}` };
    });
  };
  root.onsubmit = e => {
    const ed = e.target.closest('.dock-edit'), nw = e.target.closest('.dock-new');
    if (ed) {
      e.preventDefault();
      const id = ed.dataset.id, data = Object.fromEntries(new FormData(ed).entries());
      return act('e:' + id, async () => { await ctx.api('pointsDockEdit', { id, amount: Number(data.amount), reason: data.reason }); await refresh(); await ctx.reload(); ctx.toast('Deduction updated.'); });
    }
    if (nw) {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(nw).entries());
      if (!data.memberId) { S.msg.new = { fields: { memberId: 'Choose who to dock.' } }; return rerender(); }
      return act('new', async () => {
        const res = await ctx.api('pointsDock', { memberId: data.memberId, eventId: S.ev.id, amount: Number(data.amount), reason: data.reason });
        await refresh(); await ctx.reload(); ctx.toast(`Docked ${-res.points} pts from ${res.memberName}.`);
      });
    }
    const f = e.target.closest('.dock-form'); if (!f) return;
    e.preventDefault();
    const memberId = f.dataset.member, data = Object.fromEntries(new FormData(f).entries());
    act('d:' + memberId, async () => {
      const res = await ctx.api('pointsDock', { memberId, eventId: S.ev.id, amount: Number(data.amount), reason: data.reason });
      await refresh(); await ctx.reload(); ctx.toast(`Docked ${-res.points} pts from ${res.memberName}.`);
    });
  };
}

export const reset = () => { S = null; };
