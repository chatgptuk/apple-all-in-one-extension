import assert from 'node:assert/strict';
import test from 'node:test';
import { contentMessageHandler, functionsFrom, read, runtimeMessageHandler } from './source-harness.mjs';
import { selectAccountCode } from '../src/passwords/core/account-identity.js';
import { SITE_PREFERENCES_KEY, sitePreferencesFor, validSiteHost } from '../src/passwords/site-preferences.js';
import { sameSite, siteOf } from '../src/passwords/site-identity.js';

test('same-site grouping covers subdomain login frames but not shared hosting or country suffixes', () => {
  for (const [a, b] of [
    ['mail.163.com', 'dl.reg.163.com'],
    ['mail.qq.com', 'xui.ptlogin2.qq.com'],
    ['www.bank.co.uk', 'login.bank.co.uk'],
    ['www.example.com.cn', 'passport.example.com.cn'],
    ['Example.COM.', 'auth.example.com'],
  ]) assert.equal(sameSite(a, b), true, `${a} ~ ${b}`);
  for (const [a, b] of [
    ['www.163.com', 'www.126.com'],
    ['shop.co.uk', 'bank.co.uk'],
    ['victim.github.io', 'attacker.github.io'],
    ['app.vercel.app', 'other.vercel.app'],
    ['10.0.0.1', '10.0.0.2'],
    ['', ''],
  ]) assert.equal(sameSite(a, b), false, `${a} !~ ${b}`);
  assert.equal(siteOf('[::1]'), '[::1]');
  assert.equal(siteOf('localhost'), 'localhost');
});

test('inline suggestions are not limited to a list of embedded sign-in providers', () => {
  assert.doesNotMatch(read('src/passwords/content.js'), /frameIsSafe|IFRAME_LOGIN_ALLOWLIST/);
});

const tabUrl = 'https://mail.163.com/';
const sameSiteFrameUrl = 'https://dl.reg.163.com/webzj/login';
const credential = { username: 'synthetic@163.com', password: 'SyntheticPassword1!' };
class Input {
  isConnected = true;
  disabled = false;
  readOnly = false;
  value = '';
}

function page(href, withField) {
  const anchor = withField ? new Input() : null;
  const fills = [];
  const content = contentMessageHandler({
    chrome: { runtime: { id: 'extension' } },
    documentToken: `token:${href}`,
    location: new URL(href),
    HTMLInputElement: Input,
    document: { querySelectorAll: () => [] },
    deepActiveElement: () => anchor,
    uiAnchor: null, fillAnchor: null, pendingFill: null, lastAutofill: null,
    isFillable: (field) => !!field?.isConnected && !field.disabled,
    isUsernameField: () => true,
    isPasswordField: () => false,
    isOtpField: () => true,
    firstVisibleOtpField: () => null,
    fillCredentials: (username, password, target) => { fills.push({ username, password, target }); return true; },
    fillOneTimeCode: (code, target) => { fills.push({ code, target }); return !!target; },
  });
  return { href, anchor, fills, content, prepared: 0 };
}

// Frame 5 is listed first, so the same-site preference cannot pass by ordering alone.
// Apple is modelled as returning secrets only for the site they were saved for.
function harness({ topField = false, siteFrameField = true, otherFrameUrl = 'https://ads.example.net/slot', savedSites = ['163.com'] } = {}) {
  const frames = {
    0: { documentId: 'doc-top', ...page(tabUrl, topField) },
    5: { documentId: 'doc-other', ...page(otherFrameUrl, true) },
    9: { documentId: 'doc-login', ...page(sameSiteFrameUrl, siteFrameField) },
  };
  const lookups = [];
  let enumerations = 0;
  const saved = (url) => savedSites.some((site) => sameSite(new URL(url).hostname, site));
  const chrome = {
    runtime: { id: 'extension', getURL: (path) => `chrome-extension://extension/${path}` },
    storage: { local: { get: async () => ({ [SITE_PREFERENCES_KEY]: {} }), set: async () => {} } },
    tabs: {
      query: async () => [{ id: 7, url: tabUrl }],
      sendMessage: async (tabId, message, options) => {
        const frame = Object.entries(frames).find(([id, value]) =>
          options.documentId ? value.documentId === options.documentId : Number(id) === options.frameId)?.[1];
        if (!frame) throw new Error('Could not establish connection. Receiving end does not exist.');
        if (message.type === 'prepareFill') frame.prepared++;
        let response;
        frame.content.listener(message, { id: 'extension' }, (value) => { response = value; });
        return response;
      },
    },
    scripting: {
      executeScript: async ({ target }) => {
        enumerations++;
        assert.deepEqual(JSON.parse(JSON.stringify(target)), { tabId: 7, allFrames: true });
        return [5, 0, 9].map((frameId) => ({ frameId, documentId: frames[frameId].documentId, result: frames[frameId].href }));
      },
    },
  };
  const helpers = functionsFrom('src/passwords/core/background.js', [
    'sendToPasswordContent', 'preparePasswordFill', 'preparePopupFill', 'fillableFrames', 'isMissingReceiverError',
    'isFromOwnUi', 'isFromHmeManager', 'activeTab', 'ensurePopupTarget', 'registrableHost', 'isLocalDevHost',
    'isPasswordFillAllowed',
  ], { chrome, SITE_PREFERENCES_KEY, sitePreferencesFor, sameSite });
  const client = {
    ready: true,
    getPasswordForLoginName: async (tabId, url, login) => {
      lookups.push({ url, login });
      return saved(url) ? credential : undefined;
    },
    getOneTimeCodeForURL: async (tabId, url) => {
      lookups.push({ url });
      return saved(url) ? [{ username: credential.username, code: '123456', domain: new URL(url).hostname }] : [];
    },
  };
  const background = runtimeMessageHandler('src/passwords/core/background.js', {
    ...helpers, chrome, client, SITE_PREFERENCES_KEY, sitePreferencesFor, validSiteHost, selectAccountCode,
    CONTENT_ALLOWED: new Set(['inlineFill', 'inlineFillOtp', 'resolveSave']),
    ensureConnected: async () => {},
    pwCacheGet: () => null, pwCacheSet: () => {}, pwCacheClear: () => {}, recordMru: () => {},
    lastFillByTab: new Map([[7, { host: 'mail.163.com', username: credential.username }]]),
  });
  const request = (type) => new Promise((resolve) => background.listener({
    type, loginName: { username: credential.username }, username: credential.username,
  }, { id: 'extension' }, resolve));
  return { frames, lookups, request, enumerations: () => enumerations };
}

for (const type of ['fillOnPage', 'fillOtpOnPage', 'refreshAndRefill']) {
  test(`${type}: a same-site sign-in frame receives this tab's login when the top page has no field`, async () => {
    const h = harness();
    const result = await h.request(type);
    assert.equal(result.filled ?? result.refilled, true, result.error);
    assert.equal(h.frames[9].fills.length, 1);
    assert.equal(h.frames[9].fills[0].target, h.frames[9].anchor);
    assert.equal(h.lookups[0].url, tabUrl, 'read with the tab URL the toolbar listed');
    assert.equal(h.frames[5].prepared, 0, 'same-site frames are tried first');
    assert.equal(h.frames[5].fills.length + h.frames[0].fills.length, 0);
  });
}

test('the top page keeps priority and frames are not enumerated when it has a field', async () => {
  const h = harness({ topField: true });
  const result = await h.request('fillOnPage');
  assert.equal(result.filled, true, result.error);
  assert.equal(h.frames[0].fills.length, 1);
  assert.equal(h.frames[9].fills.length, 0);
  assert.equal(h.enumerations(), 0);
  assert.equal(h.lookups[0].url, tabUrl);
});

for (const type of ['fillOnPage', 'fillOtpOnPage']) {
  test(`${type}: another site's frame is filled only with what Apple saved for that site`, async () => {
    const other = harness({ siteFrameField: false });
    const refused = await other.request(type);
    assert.notEqual(refused.filled, true);
    assert.equal(other.lookups[0].url, 'https://ads.example.net/slot', 'never read with the tab URL');
    for (const frame of Object.values(other.frames)) assert.equal(frame.fills.length, 0);

    const partner = harness({ siteFrameField: false, otherFrameUrl: 'https://login.partner.net/embed', savedSites: ['partner.net'] });
    const result = await partner.request(type);
    assert.equal(result.filled, true, result.error);
    assert.equal(partner.lookups[0].url, 'https://login.partner.net/embed');
    assert.equal(partner.frames[5].fills.length, 1);
  });
}

test('without a field in any frame, nothing is filled', async () => {
  const h = harness({ siteFrameField: false, otherFrameUrl: 'about:blank' });
  const result = await h.request('fillOnPage');
  assert.equal(result.filled, false);
  assert.equal(result.reason, 'no_login_field');
  for (const frame of Object.values(h.frames)) assert.equal(frame.fills.length, 0);
});
