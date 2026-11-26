/* Minerva · member portal
   A member sees only their own verified attendance, points and requests.
   Every read goes through store methods scoped to the signed-in member. */
(function () {
  'use strict';

  const store = new window.MinervaStore.SampleStore();
  const $ = sel => document.querySelector(sel);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = iso => (iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
  const HOW = { upload: 'Sign-in sheet', sync: 'Google Form', retry: 'Sign-in sheet', review: 'Verified by an officer', correction: 'Approved request', import: 'Sign-in sheet' };
  let form = { eventId: '', eventName: '', approxDate: '', explanation: '' };
  let errors = null;

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2800);
  }
  const fe = f => (errors && errors.fields && errors.fields[f] ? `<span class="field-err">${esc(errors.fields[f])}</span>` : '');

  function render() {
    const user = store.currentUser();
    $('#me-name').textContent = user.name;
    $('#me-role').textContent = user.title || user.role;
    $('#me-initials').textContent = $('#top-initials').textContent = user.initials;
    $('#me-switch').innerHTML = store.listSampleUsers().map(u => `<option value="${esc(u.id)}" ${u.id === user.id ? 'selected' : ''}>${esc(u.name)} · ${u.role}</option>`).join('');
    $('#officer-link').hidden = !store.isOfficer();

    if (!user.memberId) {
      $('#title').innerHTML = 'Member <em>portal</em>';
      $('#view').innerHTML = `<section class="card empty"><div class="serif">No member record on this account</div>
        This officer account isn’t linked to a paid member. Use <b style="font-weight:400;color:var(--cream)">Sample sign-in</b> to view the portal as a member.
        <div style="margin-top:20px"><a class="btn" href="import.html">Back to data admin</a></div></section>`;
      return;
    }

    const me = store.me(), att = store.myAttendance(), pts = store.myPoints(), reqs = store.myCorrections();
    const pending = reqs.filter(r => r.status === 'pending').length;
    const have = new Set(att.map(a => a.eventId));
    const waiting = new Set(reqs.filter(r => r.status === 'pending').map(r => r.eventId));
    const choices = store.events().filter(e => !have.has(e.id) && !waiting.has(e.id) && Date.parse(e.date) <= Date.now() + 86400000);
    $('#title').innerHTML = `${esc(me.member.name.split(' ')[0])}’s <em>attendance</em>`;
    document.title = 'Minerva · My attendance';

    $('#view').innerHTML = `
      <div class="portal-stats">
        <div class="stat"><b>${pts}</b><span>HOA points</span></div>
        <div class="stat"><b>${att.length}</b><span>Events attended</span></div>
        <div class="stat"><b>${pending}</b><span>Requests waiting</span></div>
      </div>
      <div class="grid-2">
        <section class="card">
          <div class="card-h"><span class="eyebrow">Verified attendance</span><span class="faint" style="font-size:13px">${esc(me.member.year || '')}${me.member.paid ? ' · paid member' : ''}</span></div>
          ${att.length ? `<div class="table-wrap"><table class="data compact" style="min-width:0">
            <thead><tr><th>Event</th><th>Date</th><th>Recorded from</th><th class="num">Points</th></tr></thead>
            <tbody>${att.map(a => `<tr><td>${esc(a.eventName)}<span class="cell-sub">${esc(a.type || '')}</span></td><td><span class="mono">${esc(fmtDate(a.date))}</span></td><td class="muted">${esc(HOW[a.source] || 'Sign-in sheet')}</td><td class="num">${a.points}</td></tr>`).join('')}</tbody>
          </table></div>` : '<div class="empty"><div class="serif">No attendance yet</div>Events appear here once your sign-in is verified.</div>'}
        </section>
        <section class="card">
          <div class="card-h"><span class="eyebrow">Missing an event?</span></div>
          <p class="faint" style="font-size:13px;margin-bottom:16px">Tell officers which event you attended. A request doesn’t add points by itself. An officer checks it first.</p>
          <form id="corr-form" novalidate>
            <div class="field"><label for="c-event">Event</label>
              <select class="select ${form.eventId ? '' : 'unset'}" id="c-event" name="eventId">
                <option value="">Choose the event…</option>
                ${choices.map(e => `<option value="${esc(e.id)}" ${form.eventId === e.id ? 'selected' : ''}>${esc(e.name)} · ${esc(fmtDate(e.date))}</option>`).join('')}
                <option value="other" ${form.eventId === 'other' ? 'selected' : ''}>It’s not listed</option>
              </select>${fe('eventId')}</div>
            ${form.eventId === 'other' ? `<div class="field"><label for="c-name">Event name</label><input class="input" id="c-name" name="eventName" value="${esc(form.eventName)}" placeholder="e.g. Deloitte coffee chat">${fe('eventName')}</div>` : ''}
            <div class="field"><label for="c-date">Approximate date</label><input class="input" id="c-date" name="approxDate" type="date" value="${esc(form.approxDate)}">${fe('approxDate')}</div>
            <div class="field"><label for="c-why">What happened?</label><textarea class="input area" id="c-why" name="explanation" style="margin-top:0" placeholder="e.g. I arrived late and the sign-in form had closed. I sat with the finance committee.">${esc(form.explanation)}</textarea>${fe('explanation')}</div>
            <div class="actions"><span></span><div class="right"><button class="btn primary" type="submit">Send request <i>→</i></button></div></div>
          </form>
        </section>
      </div>
      <section class="card" style="margin-top:18px">
        <div class="card-h"><span class="eyebrow">Your requests · ${reqs.length}</span></div>
        ${reqs.length ? reqs.map(r => `<div class="req-item">
          <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${esc(r.eventName)}</b><span class="faint">around ${esc(fmtDate(r.approxDate))}</span><span class="grow"></span>
            <span class="status ${r.status === 'approved' ? 'st-succeeded' : r.status === 'rejected' ? 'st-failed' : 'st-running'}"><span class="dot"></span>${r.status === 'pending' ? 'Waiting for an officer' : r.status}</span></div>
          <span class="faint">“${esc(r.explanation)}”</span>
          ${r.status !== 'pending' ? `<span class="muted">${r.status === 'approved' ? (/already/.test(r.outcome) ? 'Approved. You already had credit for this event.' : 'Approved and added to your attendance.') : 'Not approved.'}${r.note ? ` Officer note: “${esc(r.note)}”` : ''}</span>` : ''}
        </div>`).join('') : '<p class="faint" style="font-size:13.5px">No requests yet.</p>'}
      </section>`;
  }

  document.addEventListener('change', e => {
    if (e.target.id === 'me-switch') { store.signInAs(e.target.value); form = { eventId: '', eventName: '', approxDate: '', explanation: '' }; errors = null; render(); return; }
    if (e.target.id === 'c-event') { form.eventId = e.target.value; render(); }
  });
  document.addEventListener('input', e => { if (e.target.name && e.target.closest('#corr-form')) form[e.target.name] = e.target.value; });
  document.addEventListener('submit', e => {
    if (e.target.id !== 'corr-form') return;
    e.preventDefault();
    try {
      const req = store.submitCorrection(form);
      form = { eventId: '', eventName: '', approxDate: '', explanation: '' }; errors = null;
      render();
      toast(`Request sent for ${req.eventName}. An officer will review it.`);
    } catch (err) {
      errors = err; render();
    }
  });

  render();
})();
