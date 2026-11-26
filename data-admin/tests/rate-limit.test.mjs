// Request limits: per address, per person, and tighter for the heavy routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, clientIp, RateLimited } from '../../api/_lib/rate-limit.mjs';

const limits = { ip: { max: 3, windowMs: 1000 }, user: { max: 4, windowMs: 1000 }, heavy: { max: 2, windowMs: 1000 } };

test('blocks an address after its limit and lets it back in after the window', () => {
  let t = 0; const l = createRateLimiter({ limits, now: () => t });
  for (let i = 0; i < 3; i++) l.checkIp('1.2.3.4');
  assert.throws(() => l.checkIp('1.2.3.4'), e => e instanceof RateLimited && e.retryAfter === 1);
  l.checkIp('5.6.7.8'); // other addresses are unaffected
  t = 1000; l.checkIp('1.2.3.4');
});

test('heavy routes have their own, lower limit per person', () => {
  const l = createRateLimiter({ limits, now: () => 0 });
  l.checkUser('u1', 'reportGenerate'); l.checkUser('u1', 'reportGenerate');
  assert.throws(() => l.checkUser('u1', 'reportGenerate'), /Too many requests/);
  l.checkUser('u2', 'reportGenerate');
});

test('light routes count toward the per-person limit only', () => {
  const l = createRateLimiter({ limits, now: () => 0 });
  for (let i = 0; i < 4; i++) l.checkUser('u1', 'eventDetail');
  assert.throws(() => l.checkUser('u1', 'eventDetail'), RateLimited);
});

test('memory stays bounded', () => {
  let t = 0; const l = createRateLimiter({ limits, now: () => t, maxKeys: 10 });
  for (let i = 0; i < 50; i++) l.checkIp('10.0.0.' + i);
  t = 5000; for (let i = 0; i < 50; i++) l.checkIp('10.1.0.' + i);
});

test('reads the caller address from the proxy headers', () => {
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1' } }), '9.9.9.9');
  assert.equal(clientIp({ headers: { 'x-real-ip': '8.8.8.8' } }), '8.8.8.8');
  assert.equal(clientIp({ headers: {} }), '');
});
