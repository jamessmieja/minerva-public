// Minerva · Google Sheets connector (server only)
//
// Reads spreadsheets as a Google service account. Credentials come from
// server environment variables and must never be bundled into browser code.
// Google Forms are supported through their linked response spreadsheet.
// Exposes the same two methods as SampleGoogleClient in js/store.js, plus a batch read:
//   getSpreadsheet(id) → { title, worksheets: [{ id, name, rows }] }   id = the tab's permanent gid
//   getValues(id, worksheet) → string[][]
//   batchGetValues(id, worksheets) → string[][][]   (one request for many tabs)
import { createSign } from 'node:crypto';

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';

export function parseSpreadsheetId(url) {
  const s = String(url || '');
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{20,})/) || s.match(/^([a-zA-Z0-9-_]{30,})$/);
  return m ? m[1] : null;
}

export function configFromEnv(env = process.env) {
  const clientEmail = env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  // .env files usually store the key on one line with literal \n sequences
  const privateKey = String(env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!clientEmail || !privateKey.includes('PRIVATE KEY')) {
    throw new Error('Google sync is not configured. Set GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY on the server.');
  }
  return { clientEmail, privateKey };
}

const b64url = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export function signJwt({ clientEmail, privateKey, scope = SCOPE, now = Math.floor(Date.now() / 1000) }) {
  const head = b64url({ alg: 'RS256', typ: 'JWT' });
  const body = b64url({ iss: clientEmail, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 });
  const signer = createSign('RSA-SHA256');
  signer.update(head + '.' + body);
  return head + '.' + body + '.' + signer.sign(privateKey).toString('base64url');
}

export class GoogleSheetsClient {
  constructor({ clientEmail, privateKey, fetch = globalThis.fetch, now = () => Date.now() }) {
    this.clientEmail = clientEmail;
    this.privateKey = privateKey;
    this.fetch = fetch;
    this.now = now;
    this.cached = null;
  }

  static fromEnv(env, opts = {}) { return new GoogleSheetsClient(Object.assign(configFromEnv(env), opts)); }

  async token() {
    if (this.cached && this.cached.expiresAt - 60_000 > this.now()) return this.cached.value;
    const assertion = signJwt({ clientEmail: this.clientEmail, privateKey: this.privateKey, now: Math.floor(this.now() / 1000) });
    const res = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw this._error(res.status, data, 'Google rejected the service account credentials.');
    this.cached = { value: data.access_token, expiresAt: this.now() + (data.expires_in || 3600) * 1000 };
    return this.cached.value;
  }

  _error(status, data, fallback) {
    const msg = (data && data.error && (data.error.message || data.error_description || data.error)) || fallback;
    const human = status === 403 ? `Minerva can’t open that spreadsheet. Share it with ${this.clientEmail} as a Viewer.`
      : status === 404 ? 'Spreadsheet or worksheet not found. Check the link and the worksheet name.'
      : status === 429 ? 'Google Sheets API quota exceeded. Try again in a minute.'
      : typeof msg === 'string' ? msg : fallback;
    return Object.assign(new Error(human), { status });
  }

  async _get(url) {
    const res = await this.fetch(url, { headers: { Authorization: 'Bearer ' + (await this.token()) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw this._error(res.status, data, `Google Sheets request failed (${res.status}).`);
    return data;
  }

  async getSpreadsheet(id) {
    const data = await this._get(API + encodeURIComponent(id) + '?fields=' + encodeURIComponent('properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)'));
    return {
      title: data.properties && data.properties.title,
      worksheets: (data.sheets || []).map(s => ({ id: s.properties.sheetId, name: s.properties.title, rows: (s.properties.gridProperties || {}).rowCount || 0 })),
    };
  }

  async batchGetValues(id, worksheets) {
    if (!worksheets.length) return [];
    const ranges = worksheets.map(w => 'ranges=' + encodeURIComponent(`'${String(w).replace(/'/g, "''")}'`)).join('&');
    const q = 'valueRenderOption=FORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING&majorDimension=ROWS';
    const data = await this._get(`${API}${encodeURIComponent(id)}/values:batchGet?${ranges}&${q}`);
    return (data.valueRanges || []).map(v => v.values || []);
  }

  async getValues(id, worksheet) {
    const range = encodeURIComponent(`'${String(worksheet).replace(/'/g, "''")}'`);
    const q = 'valueRenderOption=FORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING&majorDimension=ROWS';
    const data = await this._get(`${API}${encodeURIComponent(id)}/values/${range}?${q}`);
    return data.values || [];
  }
}
