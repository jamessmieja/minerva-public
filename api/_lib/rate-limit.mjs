// Request limits for the /api routes. Counts live in the function's memory, so each warm
// Vercel instance keeps its own tally: enough to stop a runaway script or a stuck button
// from burning the free-plan database quota, at no cost in database reads.

// Routes that read or write a lot per call.
export const HEAVY = new Set(['setup', 'sheetsSync', 'rosterSync', 'rosterUpload', 'importCommit', 'reportGenerate', 'feedbackUpload']);

export const DEFAULT_LIMITS = {
  ip: { max: 120, windowMs: 60_000 },     // every request, before sign-in is checked
  user: { max: 60, windowMs: 60_000 },    // every request from one signed-in person
  heavy: { max: 8, windowMs: 60_000 },    // HEAVY routes, per person
};

export class RateLimited extends Error {
  constructor(retryAfter) {
    super(`Too many requests. Wait ${retryAfter} seconds and try again.`);
    this.code = 'rate_limited';
    this.retryAfter = retryAfter;
  }
}

export function createRateLimiter({ limits = DEFAULT_LIMITS, now = () => Date.now(), maxKeys = 5000 } = {}) {
  const hits = new Map(); // key -> { start, count }

  function take(key, { max, windowMs }) {
    const t = now();
    let h = hits.get(key);
    if (!h || t - h.start >= windowMs) {
      if (hits.size >= maxKeys) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
      h = { start: t, count: 0 };
      hits.set(key, h);
    }
    if (++h.count > max) throw new RateLimited(Math.max(1, Math.ceil((h.start + windowMs - t) / 1000)));
  }

  return {
    checkIp(ip) { take('ip:' + (ip || 'unknown'), limits.ip); },
    checkUser(uid, route) {
      take('user:' + uid, limits.user);
      if (HEAVY.has(route)) take('heavy:' + uid, limits.heavy);
    },
  };
}

// The caller's address as Vercel reports it (first hop of x-forwarded-for).
export function clientIp(req) {
  const h = (req && req.headers) || {};
  return String(h['x-real-ip'] || h['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
}
