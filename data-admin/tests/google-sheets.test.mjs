import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { GoogleSheetsClient, signJwt, configFromEnv, parseSpreadsheetId, TOKEN_URL, SCOPE } from '../../api/_lib/google-sheets.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const clientEmail = 'minerva-sync@test-project.iam.gserviceaccount.com';
const ID = '1SampleGm4FormResponsesMinervaDemo0001';

function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const r = routes.find(x => url.startsWith(x.prefix));
    if (!r) return { ok: false, status: 404, json: async () => ({ error: { message: 'not mocked' } }) };
    const out = typeof r.reply === 'function' ? r.reply(url, init) : r.reply;
    return { ok: (out.status || 200) < 400, status: out.status || 200, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}
const tokenRoute = { prefix: TOKEN_URL, reply: { body: { access_token: 'tok-1', expires_in: 3600 } } };

test('service-account JWT is signed RS256 with the read-only Sheets scope', () => {
  const jwt = signJwt({ clientEmail, privateKey, now: 1_800_000_000 });
  const [h, b, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  assert.equal(JSON.parse(Buffer.from(h, 'base64url').toString()).alg, 'RS256');
  assert.deepEqual(claims, { iss: clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: 1_800_000_000, exp: 1_800_003_600 });
  const v = createVerify('RSA-SHA256'); v.update(h + '.' + b);
  assert.ok(v.verify(publicKey, Buffer.from(sig, 'base64url')));
});

test('reads worksheet values with a cached bearer token', async () => {
  const fetch = mockFetch([tokenRoute, { prefix: 'https://sheets.googleapis.com/', reply: { body: { values: [['Timestamp', 'Email Address'], ['9/17/2026 18:31:02', 'a@utexas.edu']] } } }]);
  const client = new GoogleSheetsClient({ clientEmail, privateKey, fetch });
  const rows = await client.getValues(ID, "Form Responses 1");
  assert.deepEqual(rows[1], ['9/17/2026 18:31:02', 'a@utexas.edu']);
  await client.getValues(ID, "Bob's tab");
  const api = fetch.calls.filter(c => c.url.startsWith('https://sheets'));
  assert.equal(fetch.calls.filter(c => c.url === TOKEN_URL).length, 1, 'token fetched once and reused');
  assert.equal(api[0].init.headers.Authorization, 'Bearer tok-1');
  assert.match(api[0].url, /values\/'Form%20Responses%201'\?valueRenderOption=FORMATTED_VALUE/);
  assert.match(api[1].url, /values\/'Bob''s%20tab'/, 'apostrophes in sheet names are escaped');
  const tokenBody = new URLSearchParams(fetch.calls[0].init.body);
  assert.equal(tokenBody.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
});

test('lists worksheets for the connect screen', async () => {
  const fetch = mockFetch([tokenRoute, { prefix: 'https://sheets.googleapis.com/', reply: { body: { properties: { title: 'GM #4 Check-in (Responses)' }, sheets: [{ properties: { sheetId: 1849, title: 'Form Responses 1', gridProperties: { rowCount: 1000 } } }] } } }]);
  const info = await new GoogleSheetsClient({ clientEmail, privateKey, fetch }).getSpreadsheet(ID);
  assert.deepEqual(info, { title: 'GM #4 Check-in (Responses)', worksheets: [{ id: 1849, name: 'Form Responses 1', rows: 1000 }] });
});

test('reads many tabs in one request', async () => {
  const fetch = mockFetch([tokenRoute, { prefix: 'https://sheets.googleapis.com/', reply: { body: { valueRanges: [{ values: [['Name'], ['Ana']] }, {}] } } }]);
  const out = await new GoogleSheetsClient({ clientEmail, privateKey, fetch }).batchGetValues(ID, ['GM 4', "Bob's tab"]);
  assert.deepEqual(out, [[['Name'], ['Ana']], []], 'an empty tab comes back as no rows');
  const url = fetch.calls.find(c => c.url.startsWith('https://sheets')).url;
  assert.match(url, /values:batchGet\?ranges='GM%204'&ranges='Bob''s%20tab'/);
});

test('Google errors become actionable messages', async () => {
  const forbidden = new GoogleSheetsClient({ clientEmail, privateKey, fetch: mockFetch([tokenRoute, { prefix: 'https://sheets', reply: { status: 403, body: { error: { message: 'The caller does not have permission' } } } }]) });
  await assert.rejects(() => forbidden.getValues(ID, 'x'), err => err.status === 403 && err.message.includes(clientEmail));
  const quota = new GoogleSheetsClient({ clientEmail, privateKey, fetch: mockFetch([tokenRoute, { prefix: 'https://sheets', reply: { status: 429, body: {} } }]) });
  await assert.rejects(() => quota.getValues(ID, 'x'), /quota/);
  const badKey = new GoogleSheetsClient({ clientEmail, privateKey, fetch: mockFetch([{ prefix: TOKEN_URL, reply: { status: 400, body: { error: 'invalid_grant' } } }]) });
  await assert.rejects(() => badKey.getValues(ID, 'x'), /invalid_grant/);
});

test('configuration comes only from server environment variables', () => {
  assert.throws(() => configFromEnv({}), /not configured/);
  const cfg = configFromEnv({ GOOGLE_SERVICE_ACCOUNT_EMAIL: clientEmail, GOOGLE_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n') });
  assert.equal(cfg.privateKey, privateKey, 'escaped newlines from .env files are restored');
  assert.equal(parseSpreadsheetId(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`), ID);
  assert.equal(parseSpreadsheetId('https://forms.gle/abc'), null);
});
