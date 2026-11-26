// Emails a person when an Executive gives, changes or removes their Minerva roles.
// Sent from the chapter's Gmail with an app password kept in Vercel (never in code):
//   GMAIL_USER          alpfa.internalrelations@gmail.com
//   GMAIL_APP_PASSWORD  16-character app password (Google Account → Security → App passwords)
// Without both, createMailer() returns null and roles still save; the console says no email went out.
import nodemailer from 'nodemailer';

const SITE = 'https://minerva-murex.vercel.app';
const SIGN_IN = `${SITE}/data-admin/console.html`;

// What each role can do, in plain English (mirrors data-admin/js/permissions.js).
export const ROLE_TEXT = {
  executive: ['Executive', 'Chapter dashboards and monthly reports, member portfolios, event insights, docking points, and managing officer roles.'],
  analytics: ['Analytics & Reporting', 'Dashboards, monthly reports and analytics, the member directory, and events.'],
  internal_relations: ['Internal Relations', 'Roster and attendance imports, the review queue, member portfolios, reports, and docking points.'],
  finance: ['Finance', 'Chapter dashboards and financial records.'],
  committee_chair: ['Committee Chair', 'Chapter dashboards and leaderboards.'],
};

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const names = roles => roles.map(r => (ROLE_TEXT[r] || [r])[0]);
const list = arr => arr.length < 2 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];

// Builds the message for a change from `before` to `after` roles, or null if nothing changed.
export function roleEmail({ to, before = [], after = [], pending = false, byName = '' }) {
  if (before.join() === after.join()) return null;
  const by = byName ? `${byName}, ALPFA UT Austin` : 'ALPFA UT Austin Internal Relations';
  const removed = !after.length;
  const subject = removed ? 'Your Minerva officer access has been removed'
    : before.length ? `Your Minerva role is now ${list(names(after))}`
    : `You've been added to Minerva as ${list(names(after))}`;
  const verb = removed || before.length ? 'Changed' : 'Added';
  const intro = removed ? `Your officer roles in Minerva (${list(names(before))}) have been removed. You can still sign in to see your own attendance and points as a member.`
    : before.length ? `Your roles in Minerva, ALPFA UT Austin's analytics platform, have changed. You now hold:`
    : `You've been added to Minerva, ALPFA UT Austin's analytics platform, with the following access:`;
  const rows = after.map(r => { const [label, text] = ROLE_TEXT[r] || [r, '']; return { label, text }; });
  const howTo = pending
    ? `Sign in with Google using <b>${esc(to)}</b>. Your access switches on the first time you sign in with this account.`
    : `Sign in with Google using <b>${esc(to)}</b>. If you're already signed in, sign out and back in to see the change.`;

  const text = [
    intro,
    '',
    ...rows.map(r => `• ${r.label}: ${r.text}`),
    ...(removed ? [] : ['', howTo.replace(/<\/?b>/g, ''), SIGN_IN]),
    '',
    `${verb} by ${by}.`,
    'Questions? Reply to this email.',
  ].join('\n');

  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f4;padding:28px 12px;font-family:Helvetica,Arial,sans-serif;color:#1b1d1e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e3e6e6">
<tr><td style="background:#111213;padding:22px 32px;color:#e9eeec;font-family:Georgia,'Times New Roman',serif;font-size:20px;letter-spacing:6px">MINERVA</td></tr>
<tr><td style="padding:30px 32px 8px;font-size:15px;line-height:1.6">
<p style="margin:0 0 16px">Hello,</p>
<p style="margin:0 0 18px">${esc(intro)}</p>
${rows.map(r => `<p style="margin:0 0 12px;padding-left:14px;border-left:2px solid #1f97a6"><b>${esc(r.label)}</b><br><span style="color:#55595b">${esc(r.text)}</span></p>`).join('')}
${removed ? '' : `<p style="margin:18px 0 22px">${howTo}</p>
<p style="margin:0 0 26px"><a href="${SIGN_IN}" style="display:inline-block;background:#111213;color:#ffffff;text-decoration:none;padding:12px 22px;font-size:13px;letter-spacing:2px">SIGN IN TO MINERVA</a></p>`}
<p style="margin:0 0 6px;color:#55595b;font-size:13.5px">${verb} by ${esc(by)}.</p>
<p style="margin:0 0 24px;color:#55595b;font-size:13.5px">Questions? Reply to this email.</p>
</td></tr>
<tr><td style="padding:16px 32px 22px;border-top:1px solid #eceeee;color:#8a8f91;font-size:12px">ALPFA UT Austin · Internal Relations</td></tr>
</table></td></tr></table></body></html>`;
  return { to, subject, text, html };
}

export function createMailer(env = process.env) {
  const user = String(env.GMAIL_USER || ''), pass = String(env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) return null;
  const transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
  return {
    async send(msg) {
      await transport.sendMail(Object.assign({ from: `"ALPFA UT Austin · Minerva" <${user}>`, replyTo: user }, msg));
    },
  };
}
