// Minerva · charts (plain HTML + CSS, no library)
//
// Colours come from CSS variables in app.css: --s1 teal, --s2 amber, --s3 violet,
// validated together on the dark surface (contrast ≥ 3:1, colour-blind separation
// ΔE ≥ 9 for every pair). A single series always uses --s1; series keep their
// colour whatever is filtered. Every mark has a hover tooltip, and every chart
// sits next to a table or list with the same numbers.

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)'];

// A round maximum and 3–5 evenly spaced ticks (1, 2 or 5 × 10ⁿ steps).
function scale(max) {
  if (!(max > 0)) return { max: 4, ticks: [0, 1, 2, 3, 4] };
  const raw = max / 4, pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * pow).find(s => s >= raw);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push(Math.round(t * 100) / 100);
  return { max: top, ticks };
}
const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);   // chart values are always numbers, never markup
const tip = (title, lines) => `data-tip-title="${esc(title)}" data-tip="${esc((lines || []).join('\n'))}"`;

/* Vertical columns. Optional `parts` stacks several series in one column (bottom first).
   data: [{ label, value, parts?, title, lines? }]   series: [{ name, color }] when stacked */
export function columns({ data, label, height = 190, series = null, labelEvery = 0, color = null }) {
  data = data.map(d => Object.assign({}, d, { value: n(d.value), parts: d.parts ? d.parts.map(n) : d.parts }));
  const total = d => (d.parts ? d.parts.reduce((a, b) => a + b, 0) : d.value);
  const { max, ticks } = scale(Math.max(0, ...data.map(total)));
  const every = labelEvery || Math.max(1, Math.ceil(data.length / 10));
  return `<figure class="ch" role="img" aria-label="${esc(label)}">
    ${series ? legend(series) : ''}
    <div class="ch-plot" style="height:${height}px">
      ${ticks.map(t => `<div class="ch-grid" style="bottom:${(t / max) * 100}%"><span>${t.toLocaleString()}</span></div>`).join('')}
      <div class="ch-cols">${data.map(d => {
        const parts = d.parts || [d.value];
        return `<div class="ch-col" ${tip(d.title || d.label, d.lines || [`${total(d).toLocaleString()}`])}>
          <div class="ch-stack" style="height:${(total(d) / max) * 100}%">${parts.map((v, i) => (v > 0 ? `<i class="ch-seg" style="flex:${v};background:${(series && series[i] && series[i].color) || color || SERIES[0]}"></i>` : '')).join('')}</div></div>`;
      }).join('')}</div>
    </div>
    <div class="ch-x">${data.map((d, i) => `<span>${i % every === 0 ? esc(d.short || d.label) : ''}</span>`).join('')}</div>
  </figure>`;
}

/* Horizontal bars with the value written at the end (labels carry identity, not colour).
   data: [{ label, value, title?, lines?, note? }] */
export function bars({ data, label, unit = '', max = null, color = SERIES[0] }) {
  data = data.map(d => Object.assign({}, d, { value: n(d.value) }));
  const top = max || Math.max(1, ...data.map(d => d.value));
  return `<figure class="hb" role="img" aria-label="${esc(label)}">${data.map(d => `
    <div class="hb-row" ${tip(d.title || d.label, d.lines || [`${d.value.toLocaleString()}${unit ? ' ' + unit : ''}`])}>
      <span class="hb-label">${esc(d.label)}${d.note ? `<em>${esc(d.note)}</em>` : ''}</span>
      <span class="hb-track"><i style="width:${Math.max(d.value > 0 ? 1.5 : 0, (d.value / top) * 100)}%;background:${color}"></i></span>
      <span class="hb-val">${n(d.value).toLocaleString()}</span>
    </div>`).join('')}</figure>`;
}

export function legend(series) {
  return `<div class="ch-legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}

// A row of dots, one per event: filled = attended. data: [{ label, on, title, lines }]
export function dots({ data, label }) {
  return `<figure class="dots" role="img" aria-label="${esc(label)}">${data.map(d => `<i class="${d.on ? 'on' : ''}" ${tip(d.title || d.label, d.lines || [])}></i>`).join('')}</figure>`;
}

// One shared tooltip for every [data-tip-title] on the page.
export function installTooltips() {
  if (document.getElementById('ch-tip')) return;
  const el = document.createElement('div');
  el.id = 'ch-tip'; el.className = 'ch-tip'; el.setAttribute('role', 'tooltip'); el.hidden = true;
  document.body.appendChild(el);
  let cur = null;
  const place = e => {
    const pad = 14, w = el.offsetWidth, h = el.offsetHeight;
    let x = e.clientX + pad, y = e.clientY - h - pad;
    if (x + w > innerWidth - 8) x = e.clientX - w - pad;
    if (y < 8) y = e.clientY + pad;
    el.style.transform = `translate(${x}px, ${y}px)`;
  };
  document.addEventListener('pointerover', e => {
    const t = e.target.closest('[data-tip-title]');
    if (t === cur) return;
    cur = t;
    if (!t) { el.hidden = true; return; }
    el.innerHTML = `<b>${esc(t.dataset.tipTitle)}</b>${(t.dataset.tip || '').split('\n').filter(Boolean).map(l => `<span>${esc(l)}</span>`).join('')}`;
    el.hidden = false; place(e);
  });
  document.addEventListener('pointermove', e => { if (cur) place(e); });
  document.addEventListener('pointerleave', () => { cur = null; el.hidden = true; });
  addEventListener('scroll', () => { cur = null; el.hidden = true; }, { passive: true });
}

// Groups numbers into labelled ranges, e.g. bins([0,1,2,5], [[0,0,'0'],[1,1,'1'],[2,4,'2–4'],[5,Infinity,'5+']])
export function bins(values, ranges) {
  return ranges.map(([lo, hi, label]) => ({ label, value: values.filter(v => v >= lo && v <= hi).length }));
}
