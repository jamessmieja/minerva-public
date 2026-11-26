// The email a person gets when their Minerva roles are given, changed or removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../js/permissions.js';
import { roleEmail, ROLE_TEXT, createMailer } from '../../api/_lib/role-mail.mjs';

const P = globalThis.MinervaPermissions;

test('new access: subject, every role explained, sign-in link and who added them', () => {
  const m = roleEmail({ to: 'new@utexas.edu', before: [], after: ['analytics', 'finance'], pending: true, byName: 'James Smieja' });
  assert.equal(m.subject, "You've been added to Minerva as Analytics & Reporting and Finance");
  for (const r of ['analytics', 'finance']) { assert.ok(m.text.includes(ROLE_TEXT[r][1])); assert.ok(m.html.includes(ROLE_TEXT[r][0].replace('&', '&amp;'))); }
  assert.ok(m.html.includes('https://minerva-murex.vercel.app/data-admin/console.html'));
  assert.ok(m.text.includes('first time you sign in'));
  assert.ok(m.text.includes('Added by James Smieja, ALPFA UT Austin.'));
});

test('a change and a removal read differently; no change sends nothing', () => {
  const c = roleEmail({ to: 'a@utexas.edu', before: ['finance'], after: ['executive'], byName: 'James Smieja' });
  assert.equal(c.subject, 'Your Minerva role is now Executive');
  assert.ok(c.text.includes('Changed by'));
  const r = roleEmail({ to: 'a@utexas.edu', before: ['finance', 'committee_chair'], after: [] });
  assert.equal(r.subject, 'Your Minerva officer access has been removed');
  assert.ok(r.text.includes('Finance and Committee Chair'));
  assert.ok(!r.html.includes('SIGN IN TO MINERVA'));
  assert.ok(r.text.includes('ALPFA UT Austin Internal Relations'), 'falls back when the officer has no name');
  assert.equal(roleEmail({ to: 'a@utexas.edu', before: ['finance'], after: ['finance'] }), null);
});

test('names are escaped in the HTML', () => {
  const m = roleEmail({ to: 'x@utexas.edu', after: ['finance'], byName: '<script>alert(1)</script>' });
  assert.ok(!m.html.includes('<script>'));
});

test('every role has a plain-English description', () => {
  assert.deepEqual(Object.keys(ROLE_TEXT).sort(), [...P.ROLE_IDS].sort());
  P.ROLES.forEach(r => assert.equal(ROLE_TEXT[r.id][0], r.label));
});

test('no mailer without both Gmail settings', () => {
  assert.equal(createMailer({}), null);
  assert.equal(createMailer({ GMAIL_USER: 'a@gmail.com' }), null);
  assert.ok(createMailer({ GMAIL_USER: 'a@gmail.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' }));
});
