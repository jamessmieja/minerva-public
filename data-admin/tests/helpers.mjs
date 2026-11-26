// Test helpers: load the browser scripts into Node and give every test its own
// in-memory database. Nothing here touches real data or the network.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
require('../js/ingest.js');
require('../js/sample-data.js');
require('../js/roster.js');
require('../js/store.js');

export const I = globalThis.MinervaIngest;
export const S = globalThis.MinervaSample;
export const M = globalThis.MinervaStore;
export const R = globalThis.MinervaRoster;

export function memoryStorage() {
  const m = {};
  return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
}

export function newStore() {
  return new M.SampleStore({ storage: memoryStorage(), delay: 0 });
}

export function sampleTable(store) {
  const grid = I.parseCSV(S.toCSV(S.signInRows(store.state.members)));
  return I.toTable(grid, I.detectHeaderRow(grid));
}

export function analyzeTable(store, table, eventId = 'evt_gm3', sourceKey = 'gm3') {
  const map = I.autoMap(table.headers);
  return I.analyze(table, map, Object.assign(store.getContext(), { defaultEventId: eventId, sourceKey }));
}

export function importAnalysis(store, analysis, extra = {}) {
  return store.commitImport(Object.assign({ analysis, sourceKey: 'gm3', sourceLabel: 'GM #3 Sign-in', fileName: 'gm3.csv', fileType: 'CSV', eventId: 'evt_gm3' }, extra));
}

export async function importSample(store, extra = {}) {
  return importAnalysis(store, analyzeTable(store, sampleTable(store)), extra);
}

export function tableFrom(rows) {
  const grid = [rows[0]].concat(rows.slice(1));
  return I.toTable(grid, 0);
}

export function memberByName(store, name) {
  return store.state.members.find(m => m.name === name);
}

export function assertNoDuplicateCredit(store) {
  const att = store.state.attendance.map(a => a.key);
  const pts = store.state.points.map(p => p.key);
  assert.equal(new Set(att).size, att.length, 'duplicate attendance rows');
  assert.equal(new Set(pts).size, pts.length, 'duplicate point awards');
}

export function asMember(store, userId = 'usr_maria') { store.signInAs(userId); return store; }
export function asOfficer(store) { store.signInAs('usr_officer'); return store; }
