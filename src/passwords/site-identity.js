// Approximate "same site" (registrable domain) without shipping the Public Suffix List.
// It only decides whether a sign-in frame belongs to the tab's own site, for example
// dl.reg.163.com inside mail.163.com. Apple's matching against that frame's own URL
// still decides which saved login, if any, the frame may receive.

// Shared hosting where every subdomain belongs to a different owner.
const SHARED_SUFFIXES = new Set([
  'amazonaws.com', 'appspot.com', 'azurestaticapps.net', 'azurewebsites.net', 'blogspot.com',
  'cloudapp.net', 'cloudfront.net', 'deno.dev', 'elasticbeanstalk.com', 'firebaseapp.com',
  'fly.dev', 'github.io', 'gitlab.io', 'glitch.me', 'herokuapp.com', 'myshopify.com',
  'netlify.app', 'ngrok-free.app', 'ngrok.io', 'notion.site', 'onrender.com', 'pages.dev',
  'r2.dev', 'readthedocs.io', 'replit.app', 'repl.co', 'surge.sh', 'trycloudflare.com',
  'tumblr.com', 'vercel.app', 'web.app', 'webflow.io', 'weebly.com', 'wixsite.com',
  'wordpress.com', 'workers.dev',
]);
// Second-level labels that form a public suffix under a two-letter country code
// (co.uk, com.cn, ne.jp, gov.au …).
const COUNTRY_SECOND_LEVEL = new Set([
  'ac', 'biz', 'co', 'com', 'edu', 'gen', 'go', 'gob', 'gov', 'info', 'ltd', 'mil',
  'ne', 'net', 'nic', 'or', 'org', 'plc', 'sch',
]);

/** @param {string} hostname @returns {string} */
export function siteOf(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  // IP literals and single-label hosts have no parent site.
  if (!host || host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host)) return host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join('.');
  const suffixHasTwoLabels = SHARED_SUFFIXES.has(lastTwo) ||
    (labels[labels.length - 1].length === 2 && COUNTRY_SECOND_LEVEL.has(labels[labels.length - 2]));
  return suffixHasTwoLabels ? labels.slice(-3).join('.') : lastTwo;
}

/** @param {string} a @param {string} b */
export function sameSite(a, b) {
  const site = siteOf(a);
  return !!site && site === siteOf(b);
}
