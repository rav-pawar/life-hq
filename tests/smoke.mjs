#!/usr/bin/env node
'use strict';
/*
 Public-site smoke test. No browser and no dependencies.
   node tests/smoke.mjs [repoDir]
 Checks the CSP, manifest, required section anchors, the v2 envelope shape, the service worker,
 and that no private files were accidentally committed to the public repo.
*/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(here, '..');
const problems = [];
const read = file => {
  try { return fs.readFileSync(path.join(root, file), 'utf8'); }
  catch (e) { problems.push(`missing/unreadable ${file}: ${e.message}`); return ''; }
};
const exists = file => fs.existsSync(path.join(root, file));
const need = (file, bytes = 1) => {
  try { if (fs.statSync(path.join(root, file)).size >= bytes) return true; }
  catch (e) { /* handled below */ }
  problems.push(`missing/empty ${file}`);
  return false;
};

for (const file of ['index.html', 'styles.css', 'app.js', 'logic.js', 'crypto.js', 'db.js', 'sw.js',
  'config.js', 'manifest.webmanifest', 'data.enc.json', 'privacy.html', '.nojekyll',
  'icons/icon-192.png', 'icons/icon-512.png']) need(file, file === '.nojekyll' ? 0 : (file.endsWith('.html') ? 100 : 1));

const html = read('index.html');
for (const directive of [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self' https://api.github.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "worker-src 'self'"
]) if (!html.includes(directive)) problems.push(`index.html CSP missing: ${directive}`);
if (!/<link[^>]+rel="manifest"[^>]+manifest\.webmanifest/i.test(html)) problems.push('index.html missing manifest link');
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) problems.push('index.html has an inline <script> (CSP blocks it)');
for (const bellId of ['bellBtn', 'bellBadge']) {
  if (!html.includes(`id="${bellId}"`)) problems.push(`index.html missing #${bellId} (notifications bell)`);
}
for (const section of ['s-today', 's-money', 's-family', 's-charging', 's-home', 's-supplies', 's-alerts']) {
  if (!html.includes(`id="${section}"`)) problems.push(`index.html missing #${section} deep link`);
}

try {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  if (!manifest.name || !manifest.short_name) problems.push('manifest missing name/short_name');
  if (manifest.start_url == null || manifest.scope == null) problems.push('manifest missing start_url/scope');
  if (!['standalone', 'fullscreen', 'minimal-ui'].includes(manifest.display)) problems.push('manifest display must be standalone-like');
  const sizes = (manifest.icons || []).map(i => i.sizes);
  if (!sizes.includes('192x192') || !sizes.includes('512x512')) problems.push('manifest missing 192/512 icons');
} catch (e) { problems.push('manifest is not valid JSON: ' + e.message); }

const config = read('config.js');
for (const token of ['dataUrl', 'inboxRepo', 'inboxPublicKey', 'inboxKid']) {
  if (!config.includes(token)) problems.push(`config.js missing ${token}`);
}
if (/\bprivateKey\b/.test(config) || /["']d["']\s*:/.test(config)) problems.push('config.js looks like it contains a private key');

try {
  const env = JSON.parse(read('data.enc.json'));
  if (env.v !== 2) problems.push('data.enc.json is not v2');
  if ('kdf' in env || 'salt' in env || 'iter' in env || 'password' in env) problems.push('data.enc.json has a password/KDF field');
  if (!Array.isArray(env.recipients) || !env.recipients.length) problems.push('data.enc.json has no recipients');
  for (const [i, r] of (env.recipients || []).entries()) {
    if (Object.keys(r).sort().join() !== 'epk,iv,kid,salt,wrapped') problems.push(`recipient ${i} has unexpected fields`);
    if (!/^[A-Za-z0-9_-]{16}$/.test(r.kid || '')) problems.push(`recipient ${i} has a bad kid`);
    try {
      const n = b => Buffer.from(String(b || ''), 'base64').length;
      if (n(r.epk) !== 65) problems.push(`recipient ${i} epk is not 65 bytes`);
      if (n(r.salt) !== 16) problems.push(`recipient ${i} salt is not 16 bytes`);
      if (n(r.iv) !== 12) problems.push(`recipient ${i} iv is not 12 bytes`);
      if (n(r.wrapped) !== 48) problems.push(`recipient ${i} wrapped is not 48 bytes`);
    } catch (e) { problems.push(`recipient ${i} has bad base64`); }
  }
  if (Buffer.from(String(env.iv || ''), 'base64').length !== 12) problems.push('data.enc.json iv is not 12 bytes');
  if (Buffer.from(String(env.ct || ''), 'base64').length < 17) problems.push('data.enc.json ciphertext is too short');
} catch (e) { problems.push('data.enc.json is not valid JSON: ' + e.message); }

const sw = read('sw.js');
for (const token of ['CACHE', 'data.enc.json', "addEventListener('push'", "addEventListener('notificationclick'", 'HQDB.putAlert', 'HQDB.addNotif']) {
  if (!sw.includes(token)) problems.push(`sw.js missing ${token}`);
}

// Health page must be hidden on the normal dashboard and shown only in the full-page health view (v28 regression).
{
  const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), m[2]]);
  const hide = rules.findIndex(([sel, body]) => sel === 'body:not(.view-health) #s-health' && /display:\s*none/.test(body));
  const show = rules.findIndex(([sel, body]) => sel === 'body.view-health #s-health' && /display:\s*block/.test(body));
  if (hide < 0) problems.push('styles.css: #s-health is not hidden on the normal dashboard (body:not(.view-health) #s-health { display: none })');
  if (show < 0) problems.push('styles.css: the full-page health view rule is missing (body.view-health #s-health { display: block })');
  if (hide >= 0 && show >= 0 && hide > show) problems.push('styles.css: the hide rule for #s-health comes after the show rule and wins');
  // The health section must sit inside #dash, between the wiki and the sync section (no stray copy outside).
  const dashOpen = html.indexOf('id="dash"');
  const healths = [...html.matchAll(/id="s-health"/g)].length;
  if (healths !== 1) problems.push(`index.html: expected exactly one #s-health, found ${healths}`);
  if (dashOpen < 0 || html.indexOf('id="s-health"') < dashOpen) problems.push('index.html: #s-health is outside #dash');
}

// v29 layout: Alerts right after Today (section + pill); Health moved from the pill row to a header button next to the bell.
{
  const ids = re => [...re].map(m => m[1]);
  const dash = html.slice(html.indexOf('id="dash"'));
  const secs = ids(dash.matchAll(/<section id="(s-[a-z]+)"/g));
  if (secs[0] !== 's-today' || secs[1] !== 's-alerts' || secs[2] !== 's-todos') {
    problems.push(`index.html: sections should start Today, Alerts, To-do (got ${secs.slice(0, 3).join(', ')})`);
  }
  const navM = /<nav id="tabs"[\s\S]*?<\/nav>/.exec(html);
  const pills = navM ? ids(navM[0].matchAll(/<a href="#(s-[a-z]+)">/g)) : [];
  if (pills[0] !== 's-today' || pills[1] !== 's-alerts' || pills[2] !== 's-todos') {
    problems.push(`index.html: pills should start Today, Alerts, To-do (got ${pills.slice(0, 3).join(', ')})`);
  }
  if (pills.includes('s-health')) problems.push('index.html: the Health pill should be gone from #tabs (v29 header button)');
  for (const pill of pills) if (!secs.includes(pill)) problems.push(`index.html: pill #${pill} has no section`);
  const actM = /<div class="actions">([\s\S]*?)<\/div>/.exec(html);
  const actions = actM ? actM[1] : '';
  const hb = /<button id="healthBtn"[^>]*>/.exec(actions);
  if (!hb) problems.push('index.html: missing #healthBtn in .actions');
  else {
    for (const attr of ['class="icon-btn"', 'aria-label="Health"', 'title="Health"', 'aria-pressed="false"']) {
      if (!hb[0].includes(attr)) problems.push(`index.html: #healthBtn missing ${attr}`);
    }
    if (!actions.includes('🩺</button>')) problems.push('index.html: #healthBtn should show 🩺');
    const bell = actions.indexOf('id="bellBtn"');
    const between = actions.slice(actions.indexOf('id="healthBtn"'), bell);
    if (bell < 0 || actions.indexOf('id="healthBtn"') > bell || (between.match(/<button/g) || []).length !== 1) {
      problems.push('index.html: #healthBtn should sit directly before #bellBtn');
    }
  }
  const app = read('app.js');
  const wire = /\bon\('healthBtn', 'click', \(\) => \{([\s\S]*?)\n    \}\);/.exec(app);
  if (!wire) problems.push("app.js: #healthBtn is not wired");
  else {
    if (!/view-health'\) \? 's-today' : 's-health'/.test(wire[1])) problems.push('app.js: #healthBtn should toggle between the full-page view and Today');
    if (!wire[1].includes('history.replaceState') || !wire[1].includes('scrollToSection(id, true)')) problems.push('app.js: #healthBtn should update the hash and use scrollToSection like the pills');
  }
  const shv = /function setHealthView\(on\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!shv || !/healthBtn'\)[\s\S]*aria-pressed/.test(shv[1])) problems.push('app.js: setHealthView should keep #healthBtn aria-pressed in sync');
  const uap = /function updateActivePill\(\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!uap || !/view-health'\)\) \{ setActivePill\(null\); return; \}/.test(uap[1])) problems.push('app.js: updateActivePill should clear the pill highlights in the full-page view');
  if (!/hashchange[\s\S]{0,120}scrollToSection\(location\.hash\.slice\(1\)/.test(app) || !/location\.hash\.startsWith\('#s-'\)\) scrollToSection/.test(app)) {
    problems.push('app.js: hash deep links should still go through scrollToSection');
  }
  const css = read('styles.css');
  if (!/\.icon-btn\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--blue\)/.test(css)) problems.push('styles.css: active header button style missing');
  // v30: 🩺 button chip on the dark header; the pressed (open) state stays blue.
  const chip = /\n#healthBtn\s*\{([^}]*)\}/.exec(css);
  if (!chip || !/background:\s*rgba\(/.test(chip[1]) || !/border:\s*1px solid/.test(chip[1])) {
    problems.push('styles.css: #healthBtn should have a tinted background and a thin border (v30)');
  }
  if (!/#healthBtn\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--blue\)/.test(css)) {
    problems.push('styles.css: pressed #healthBtn should stay blue (v30)');
  }
  const sw = read('sw.js');
  const v = /APP_VERSION = '([^']+)'/.exec(app), c = /const CACHE = '([^']+)'/.exec(sw);
  if (!v || !c || v[1] !== c[1]) problems.push(`APP_VERSION (${v && v[1]}) and sw.js CACHE (${c && c[1]}) must match`);
}

// v30: 🔔 from the 🩺 full-page view leaves that view first (hash #s-alerts, like the pills), then scrolls to Alerts and marks read as before.
{
  const app = read('app.js');
  const fn = /async function goToAlerts\(\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!fn) problems.push('app.js: goToAlerts missing');
  else {
    const b = fn[1];
    const leave = /if \(document\.body\.classList\.contains\('view-health'\)\) \{\s*setHealthView\(false\);\s*history\.replaceState\(null, '', location\.pathname \+ location\.search \+ '#s-alerts'\);\s*\}/.exec(b);
    if (!leave) problems.push('app.js: goToAlerts should leave the 🩺 full-page view and set the hash to #s-alerts (v30)');
    else if (b.indexOf('scrollIntoView') < leave.index || b.indexOf('markNotifsRead') < leave.index) {
      problems.push('app.js: goToAlerts should leave the 🩺 full-page view before scrolling to Alerts / marking read (v30)');
    }
    if (!b.includes("$('s-alerts').scrollIntoView") || !b.includes('markNotifsRead')) problems.push('app.js: goToAlerts should still scroll to Alerts and mark read');
  }
}

const badName = /^(data\.json|box-key.*|inbox-token.*|devices.*\.json|kdf\.json|notify-state\.json|vapid.*|subscriptions.*|.*\.pem|\.env(\..*)?)$/i;
(function walk(dir, rel) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const r = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(path.join(dir, entry.name), r);
    else if (badName.test(entry.name)) problems.push(`private-looking file in public repo: ${r}`);
  }
})(root, '');

// v31: a stale cached index.html running new app.js (service worker swapped mid-load) must not abort startup.
// Regression for the v29 🩺 button: a bare $('healthBtn').addEventListener threw on the old HTML and left the app on the enrol screen.
{
  const app = read('app.js'), html = read('index.html'), sw = read('sw.js');
  if (/\$\((['"])[A-Za-z0-9_]+\1\)\.addEventListener\(/.test(app)) problems.push('app.js: use the null-safe on(id, event, fn) for element listeners, not $(id).addEventListener (a stale cached index.html would abort startup)');
  if (!/const on = \(id, ev, fn, opt\) => \{ const e = document\.getElementById\(id\); if \(e\) e\.addEventListener/.test(app)) problems.push('app.js: null-safe on() helper missing');
  if (/\$\(id\)\.addEventListener/.test(app)) problems.push('app.js: $(id).addEventListener must be on(id, ...)');
  const meta = /<meta name="app-version" content="([^"]+)">/.exec(html);
  const v = /APP_VERSION = '([^']+)'/.exec(app), c = /const CACHE = '([^']+)'/.exec(sw);
  if (!meta || !v || meta[1] !== v[1] || !c || c[1] !== v[1]) problems.push(`index.html <meta name="app-version"> (${meta && meta[1]}) must equal APP_VERSION and sw.js CACHE`);
  if (html.indexOf('name="app-version"') > 1024) problems.push('index.html: app-version meta should be near the top of <head>');
  if (!/function reloadOnShellSkew\(\)[\s\S]*?lhqShellSkew[\s\S]*?location\.reload\(\)/.test(app) || !/wire\(\);\s*if \(reloadOnShellSkew\(\)\) return;/.test(app)) problems.push('app.js: init() must reload once on a page/script version mismatch (reloadOnShellSkew)');
}

if (problems.length) {
  console.error('PUBLIC SMOKE FAILED:');
  for (const p of [...new Set(problems)]) console.error('  - ' + p);
  process.exit(1);
}
console.log(`PUBLIC SMOKE OK: ${root} (v2 envelope, CSP, manifest, sections, SW, no private files)`);


