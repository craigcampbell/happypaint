// The emails Drawesome sends (docs/specs/email.md 4): the welcome email, a message the team writes in /admin,
// and the setup test. Pure functions: every input is escaped here, nothing is fetched, and each one returns
// { subject, html, text }.
//
// Email-client rules followed on purpose: tables for layout, inline styles first (a <style> block only adds
// dark mode and the phone padding), no web fonts, no scripts, no tracking pixels, and no remote image except
// the site's own logo on drawesome.art. Every link is a plain https link to the site, so nothing is rewritten
// or counted (the owner switches Resend's open and click tracking off, docs/EMAIL_SETUP.md).

export const DEFAULT_ORIGIN = 'https://drawesome.art';
const LOGO_PATH = '/icon-192.png';

// Paint colors from the site (src/index.css) plus the logo's yellow.
const PAINT = ['#0878d1', '#22c7b8', '#ffd23f', '#ff4d91', '#ff675c'];
const INK = '#17121f';
const PAPER = '#fff6e8';
const SOFT = '#5b5366';
const LINK = '#0868b8';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// One line of header-safe text: no control characters (a CR or LF could start a new header), squeezed spaces.
export function oneLine(value, max = 200) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanOrigin(origin) {
  try {
    const url = new URL(String(origin || DEFAULT_ORIGIN));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_ORIGIN;
    return url.origin;
  } catch {
    return DEFAULT_ORIGIN;
  }
}

const joinedFormat = new Intl.DateTimeFormat('en-US', {
  weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
});
export function formatJoined(at) {
  const time = Number(at);
  if (!Number.isFinite(time) || time <= 0) return '';
  // Newer ICU puts a narrow no-break space before AM/PM; plain mail clients show it as a box.
  return `${joinedFormat.format(new Date(time)).replace(/[\u202f\u00a0]/g, ' ')} UTC`;
}

// "Google", "Google and Discord", "Email and password", or '' when it is not known.
export function signInLabel(providers) {
  if (!Array.isArray(providers)) return '';
  const names = providers
    .map((p) => String(p || '').toLowerCase())
    .filter((p) => /^[a-z0-9_-]{1,30}$/.test(p))
    .map((p) => ({ google: 'Google', discord: 'Discord', apple: 'Apple', github: 'GitHub', microsoft: 'Microsoft' }[p]
      || p.charAt(0).toUpperCase() + p.slice(1)));
  if (!names.length) return 'Email and password';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// ---- The shared frame -------------------------------------------------------------------------------------

const STYLE = `
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; }
  a { color: ${LINK}; }
  @media (max-width: 520px) {
    .dw-pad { padding-left: 20px !important; padding-right: 20px !important; }
    .dw-h1 { font-size: 27px !important; line-height: 33px !important; }
    .dw-label { display: block !important; width: auto !important; padding-bottom: 0 !important; }
    .dw-value { display: block !important; padding-top: 2px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .dw-bg { background-color: #16121d !important; }
    .dw-card { background-color: #221c2b !important; border-color: #efe6d6 !important; }
    .dw-ink { color: #f7f0e4 !important; }
    .dw-soft { color: #cbc1d6 !important; }
    .dw-panel { background-color: #2d2638 !important; border-color: #4b4159 !important; }
    .dw-link { color: #8cc8ff !important; }
    .dw-btn { background-color: #ff6aa3 !important; border-color: #efe6d6 !important; color: #16121d !important; box-shadow: 4px 4px 0 #efe6d6 !important; }
    .dw-chip { border-color: #efe6d6 !important; }
  }
  [data-ogsc] .dw-bg { background-color: #16121d !important; }
  [data-ogsc] .dw-card { background-color: #221c2b !important; }
  [data-ogsc] .dw-ink { color: #f7f0e4 !important; }
  [data-ogsc] .dw-soft { color: #cbc1d6 !important; }
  [data-ogsc] .dw-panel { background-color: #2d2638 !important; }
  [data-ogsc] .dw-link { color: #8cc8ff !important; }
`;

const FONT = "'Trebuchet MS', 'Avenir Next', 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif";
const HEAD_FONT = "'Bricolage Grotesque', 'Avenir Next Condensed', 'Trebuchet MS', 'Segoe UI', system-ui, Helvetica, Arial, sans-serif";

function paintStripe() {
  const cells = PAINT.map((color, i) => {
    const radius = i === 0 ? 'border-radius:14px 0 0 0;' : i === PAINT.length - 1 ? 'border-radius:0 14px 0 0;' : '';
    return `<td width="20%" style="height:12px;line-height:12px;font-size:0;background-color:${color};${radius}">&nbsp;</td>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells}</tr></table>`;
}

// A little row of paint dots, the "splatter" under the headline.
function splatter() {
  const dots = [[14, PAINT[3]], [9, PAINT[2]], [18, PAINT[1]], [7, PAINT[4]], [12, PAINT[0]]];
  return dots.map(([size, color]) => `<span style="display:inline-block;width:${size}px;height:${size}px;border-radius:50%;background-color:${color};margin-right:6px;vertical-align:middle;"></span>`).join('');
}

// The border, the round ends and the offset shadow sit on the link itself: a table cell with collapsed
// borders cannot round its corners, and clients that drop the radius (Outlook on Windows) still get a box.
function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 4px;"><tr><td>
<a class="dw-btn" href="${escapeHtml(href)}" style="display:inline-block;padding:12px 28px;background-color:${PAINT[3]};border:3px solid ${INK};border-radius:999px;box-shadow:4px 4px 0 ${INK};font-family:${HEAD_FONT};font-size:17px;font-weight:800;line-height:22px;color:${INK};text-decoration:none;">${escapeHtml(label)}</a>
</td></tr></table>`;
}

function heading(text, color) {
  return `<h2 class="dw-ink" style="margin:30px 0 12px;font-family:${HEAD_FONT};font-size:21px;line-height:27px;font-weight:800;color:${INK};">
<span style="border-bottom:6px solid ${color};">${escapeHtml(text)}</span></h2>`;
}

function para(html, extra = '') {
  return `<p class="dw-ink" style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:25px;color:${INK};${extra}">${html}</p>`;
}

// Rows of [emoji, title, html] with a colored dot behind each emoji.
function featureRows(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.map(([emoji, title, html], i) => `
<tr><td width="52" valign="top" style="padding:4px 12px 14px 0;">
<div class="dw-chip" style="width:40px;height:40px;line-height:40px;text-align:center;border-radius:50%;background-color:${PAINT[i % PAINT.length]};border:2px solid ${INK};font-size:20px;">${emoji}</div>
</td><td valign="top" style="padding:4px 0 14px;">
<p class="dw-ink" style="margin:0 0 2px;font-family:${HEAD_FONT};font-size:16px;line-height:22px;font-weight:800;color:${INK};">${escapeHtml(title)}</p>
<p class="dw-soft" style="margin:0;font-family:${FONT};font-size:15px;line-height:22px;color:${SOFT};">${html}</p>
</td></tr>`).join('')}</table>`;
}

function detailTable(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="dw-panel" style="background-color:${PAPER};border:2px dashed #d9c9ad;border-radius:16px;">
<tr><td style="padding:14px 18px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.map(([label, value]) => `
<tr><td class="dw-label dw-soft" width="132" valign="top" style="padding:6px 10px 6px 0;font-family:${FONT};font-size:14px;line-height:21px;color:${SOFT};font-weight:700;">${escapeHtml(label)}</td>
<td class="dw-value dw-ink" valign="top" style="padding:6px 0;font-family:${FONT};font-size:15px;line-height:21px;color:${INK};word-break:break-word;">${value}</td></tr>`).join('')}
</table></td></tr></table>`;
}

function link(href, label) {
  return `<a class="dw-link" href="${escapeHtml(href)}" style="color:${LINK};text-decoration:underline;font-weight:700;">${escapeHtml(label)}</a>`;
}

function frame({ origin, title, preheader, body, footer }) {
  const site = cleanOrigin(origin);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body class="dw-bg" style="margin:0;padding:0;background-color:${PAPER};">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="dw-bg" style="background-color:${PAPER};">
<tr><td align="center" style="padding:26px 10px 30px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td>${paintStripe()}</td></tr>
<tr><td class="dw-card" style="background-color:#ffffff;border:3px solid ${INK};border-top:0;border-radius:0 0 22px 22px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td class="dw-pad" style="padding:24px 36px 8px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" style="padding-right:12px;"><a href="${escapeHtml(site)}/" style="text-decoration:none;"><img src="${DEFAULT_ORIGIN}${LOGO_PATH}" width="48" height="48" alt="Drawesome" style="display:block;border:0;border-radius:12px;width:48px;height:48px;"></a></td>
<td valign="middle"><p class="dw-ink" style="margin:0;font-family:${HEAD_FONT};font-size:22px;line-height:26px;font-weight:900;color:${INK};letter-spacing:-0.3px;">Drawesome</p>
<p class="dw-soft" style="margin:2px 0 0;font-family:${FONT};font-size:11px;line-height:14px;font-weight:700;letter-spacing:1.6px;color:${SOFT};">MAKE A BEAUTIFUL MESS</p></td>
</tr></table>
</td></tr>
<tr><td class="dw-pad" style="padding:10px 36px 30px;">${body}</td></tr>
</table>
</td></tr>
<tr><td class="dw-pad" style="padding:18px 30px 0;">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function footerPara(html) {
  return `<p class="dw-soft" style="margin:0 0 10px;font-family:${FONT};font-size:13px;line-height:20px;color:${SOFT};text-align:center;">${html}</p>`;
}

function contactLine(site, replyTo) {
  return replyTo
    ? 'Questions or ideas? Just reply to this email. A real person on the Drawesome team reads every one.'
    : `Questions or ideas? Write to us at ${site}/contact.`;
}

// The same line for the HTML part, where the contact page is a link.
function contactHtml(site, replyTo) {
  if (replyTo) return escapeHtml(contactLine(site, replyTo));
  return `Questions or ideas? Write to us at ${link(`${site}/contact`, `${site.replace(/^https?:\/\//, '')}/contact`)}.`;
}

// ---- Welcome ----------------------------------------------------------------------------------------------

// name, email, providers (array from PocketBase, null when unknown), createdAt (ms), accountId,
// boardLimits ({ free, pass } when the limit is on, else null), replyTo (string or ''), origin.
export function renderWelcomeEmail({ name, email, providers = null, createdAt, accountId = '', boardLimits = null, replyTo = '', origin = DEFAULT_ORIGIN }) {
  const site = cleanOrigin(origin);
  const who = oneLine(name, 40) || 'there';
  const address = oneLine(email, 254);
  const method = signInLabel(providers);
  const joined = formatJoined(createdAt);
  const subject = oneLine(`Welcome to Drawesome, ${who}! Your account is ready`, 120);
  const boards = boardLimits && Number(boardLimits.free) > 0
    ? `Keep up to ${Number(boardLimits.free)} boards on the free plan${Number(boardLimits.pass) > 0 ? ` (${Number(boardLimits.pass)} with Jam Pass)` : ''}. They live on your account, so they are there when you sign in on another device.`
    : 'Your boards live on your account, so they are there when you sign in on another device.';
  const details = [
    ['Name', escapeHtml(who)],
    ['Email', escapeHtml(address)],
    ...(method ? [['Signed in with', escapeHtml(method)]] : []),
    ...(joined ? [['Joined', escapeHtml(joined)]] : []),
    ...(accountId ? [['Account ID', `<span style="font-family:Menlo,Consolas,monospace;font-size:13px;">${escapeHtml(oneLine(accountId, 40))}</span>`]] : []),
  ];
  const account = [
    ['🖼️', 'Saved boards', escapeHtml(boards)],
    ['🏠', 'Private rooms you host', 'Start a private room and send its invite link to family and friends. Only people with the link can join.'],
    ['🛡️', 'Host controls', 'In your rooms you can lock the room, mute or remove someone, clear the canvas, rename the room and make another signed-in grown-up a co-host.'],
    ['🌈', 'Your gallery, everywhere', 'Art you save while signed in is kept with your account, so you can find it again from your phone, tablet or computer.'],
  ];
  const safety = [
    ['🙂', 'Kids paint without an account', 'No email or real name needed. Kids paint with a made-up nickname, and your account stays with you.'],
    ['💬', 'Filtered chat', 'Emails, links, phone numbers and other contact details are blocked before anyone sees them, and every message gets an automatic safety check.'],
    ['👀', 'Grown-up controls', 'You decide who is in your private rooms and can step in at any time. Anyone can report a problem, and our team reviews every report.'],
  ];
  const body = `
<p style="margin:6px 0 6px;font-size:0;line-height:0;">${splatter()}</p>
<h1 class="dw-ink dw-h1" style="margin:8px 0 14px;font-family:${HEAD_FONT};font-size:32px;line-height:38px;font-weight:900;color:${INK};letter-spacing:-0.5px;">Welcome aboard, ${escapeHtml(who)}! 🎨</h1>
${para('Thanks for making a Drawesome account. We are so glad you are here! Below are the details of your sign-up, what your account can do, and how we keep painting safe for kids.')}
${button(`${site}/studio`, 'Start painting')}
${heading('Your sign-up', PAINT[2])}
${detailTable(details)}
${para('Keep this email for your records. If you did not make this account, reply and let us know.', `margin:12px 0 0;font-size:14px;line-height:21px;`)}
${heading('What your account gives you', PAINT[1])}
${featureRows(account)}
${heading('How kids paint safely', PAINT[3])}
${featureRows(safety)}
${heading('Good places to start', PAINT[0])}
${para(`${link(`${site}/studio`, 'The studio')}: grab a brush and paint.<br>
${link(`${site}/news`, 'What is new')}: the latest brushes, games and fixes.<br>
${link(`${site}/events`, 'Events')}: Drawesome drawing days you can join.<br>
${link(`${site}/parents`, 'For grown-ups')}: how Drawesome works for families.<br>
${link(`${site}/privacy`, 'Privacy')}: what we keep and why.`)}
${heading('Changed your mind?', PAINT[4])}
${para('You can delete your account whenever you like, and it is free. In the studio, tap your picture, choose <strong>Account</strong>, then <strong>Delete my data</strong>. That removes your account and the data tied to it. The ' + link(`${site}/privacy`, 'Privacy page') + ' explains exactly what goes.')}
${para(contactHtml(site, replyTo), 'margin:22px 0 0;')}
${para('Happy painting!<br><strong>The Drawesome team</strong>', 'margin:16px 0 0;')}`;
  const footer = `${footerPara(`You are getting this one-time welcome because a Drawesome account was created with ${escapeHtml(address)}.`)}
${footerPara(`Drawesome · ${link(site, site.replace(/^https?:\/\//, ''))}`)}`;
  const html = frame({ origin: site, title: subject, preheader: 'Your Drawesome account is ready. Here are your sign-up details and a few things to try first.', body, footer });

  const text = [
    `Welcome aboard, ${who}!`,
    '',
    'Thanks for making a Drawesome account. We are so glad you are here! Below are the details of your sign-up, what your account can do, and how we keep painting safe for kids.',
    '',
    `Start painting: ${site}/studio`,
    '',
    'YOUR SIGN-UP',
    `Name: ${who}`,
    `Email: ${address}`,
    ...(method ? [`Signed in with: ${method}`] : []),
    ...(joined ? [`Joined: ${joined}`] : []),
    ...(accountId ? [`Account ID: ${oneLine(accountId, 40)}`] : []),
    'Keep this email for your records. If you did not make this account, reply and let us know.',
    '',
    'WHAT YOUR ACCOUNT GIVES YOU',
    `- Saved boards: ${boards}`,
    `- Private rooms you host: ${account[1][2]}`,
    `- Host controls: ${account[2][2]}`,
    `- Your gallery, everywhere: ${account[3][2]}`,
    '',
    'HOW KIDS PAINT SAFELY',
    ...safety.map(([, title, line]) => `- ${title}: ${line}`),
    '',
    'GOOD PLACES TO START',
    `- The studio: ${site}/studio`,
    `- What is new: ${site}/news`,
    `- Events: ${site}/events`,
    `- For grown-ups: ${site}/parents`,
    `- Privacy: ${site}/privacy`,
    '',
    'CHANGED YOUR MIND?',
    `You can delete your account whenever you like, and it is free. In the studio, tap your picture, choose Account, then Delete my data. That removes your account and the data tied to it. The Privacy page explains exactly what goes: ${site}/privacy`,
    '',
    contactLine(site, replyTo),
    '',
    'Happy painting!',
    'The Drawesome team',
    '',
    `You are getting this one-time welcome because a Drawesome account was created with ${address}.`,
  ].join('\n');
  return { subject, html, text };
}

// ---- A note from the team (admin composer) ---------------------------------------------------------------

// Plain text in, paragraphs out: blank lines split paragraphs, single newlines become <br>, and bare https
// links become links. Everything is escaped first, so a quote can never leave an attribute.
export function plainTextToHtml(body) {
  const paragraphs = String(body ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return paragraphs.map((p) => {
    const escaped = escapeHtml(p).replace(/https:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<])+/g, (url) => {
      const trimmed = url.replace(/[.,;:!?)]+$/, '');
      const rest = url.slice(trimmed.length);
      return `${link(trimmed.replace(/&amp;/g, '&'), trimmed.replace(/&amp;/g, '&'))}${rest}`;
    }).replace(/\n/g, '<br>');
    return para(escaped);
  }).join('\n');
}

export function renderAdminEmail({ subject, body, name = '', replyTo = '', origin = DEFAULT_ORIGIN }) {
  const site = cleanOrigin(origin);
  const title = oneLine(subject, 150);
  const cleanBody = String(body ?? '').replace(/\r\n?/g, '\n').trim();
  const html = frame({
    origin: site,
    title,
    preheader: oneLine(cleanBody, 110),
    body: `<p style="margin:6px 0 6px;font-size:0;line-height:0;">${splatter()}</p>
<p class="dw-soft" style="margin:6px 0 4px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:800;letter-spacing:1.4px;color:${SOFT};">A NOTE FROM THE DRAWESOME TEAM</p>
<h1 class="dw-ink dw-h1" style="margin:4px 0 18px;font-family:${HEAD_FONT};font-size:28px;line-height:34px;font-weight:900;color:${INK};">${escapeHtml(title)}</h1>
${plainTextToHtml(cleanBody)}
${para(contactHtml(site, replyTo), 'margin:22px 0 0;font-size:14px;line-height:21px;')}`,
    footer: `${footerPara(name ? `Sent to ${escapeHtml(oneLine(name, 40))} by the Drawesome team.` : 'Sent by the Drawesome team.')}
${footerPara(`Drawesome · ${link(site, site.replace(/^https?:\/\//, ''))}`)}`,
  });
  const text = [title, '', cleanBody, '', contactLine(site, replyTo), '', `Drawesome · ${site}`].join('\n');
  return { subject: title, html, text };
}

// ---- Setup test -------------------------------------------------------------------------------------------

export function renderTestEmail({ from = '', welcomeFrom = '', replyTo = '', sentAt = Date.now(), usage = '', origin = DEFAULT_ORIGIN }) {
  const site = cleanOrigin(origin);
  const subject = 'Drawesome test email: sending works';
  const rows = [
    ['Sent', escapeHtml(formatJoined(sentAt))],
    ['From', escapeHtml(oneLine(from, 200))],
    ...(welcomeFrom ? [['Welcome emails from', escapeHtml(oneLine(welcomeFrom, 200))]] : []),
    ['Replies go to', escapeHtml(oneLine(replyTo, 254) || 'nobody set (EMAIL_REPLY_TO / CONTACT_EMAIL)')],
    ...(usage ? [['Used so far', escapeHtml(oneLine(usage, 200))]] : []),
  ];
  const html = frame({
    origin: site,
    title: subject,
    preheader: 'If you can read this, your Drawesome server can send email through Resend.',
    body: `<p style="margin:6px 0 6px;font-size:0;line-height:0;">${splatter()}</p>
<h1 class="dw-ink dw-h1" style="margin:8px 0 14px;font-family:${HEAD_FONT};font-size:30px;line-height:36px;font-weight:900;color:${INK};">Sending works! 🎉</h1>
${para('This is the test from the Email page in /admin. If it landed in your inbox (not spam), welcome emails will too.')}
${detailTable(rows)}
${para('If it went to spam, check that the domain shows as Verified in Resend and that all of its DNS records are in Cloudflare.', 'margin:14px 0 0;font-size:14px;line-height:21px;')}`,
    footer: footerPara(`Drawesome · ${link(site, site.replace(/^https?:\/\//, ''))}`),
  });
  const text = [
    'Sending works!',
    '',
    'This is the test from the Email page in /admin. If it landed in your inbox (not spam), welcome emails will too.',
    '',
    `Sent: ${formatJoined(sentAt)}`,
    `From: ${oneLine(from, 200)}`,
    ...(welcomeFrom ? [`Welcome emails from: ${oneLine(welcomeFrom, 200)}`] : []),
    `Replies go to: ${oneLine(replyTo, 254) || 'nobody set'}`,
    ...(usage ? [`Used so far: ${oneLine(usage, 200)}`] : []),
  ].join('\n');
  return { subject, html, text };
}
