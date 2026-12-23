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
for (const bellId of ['bellBtn', 'bellBadge', 'notifPanel', 'notifList', 'notifEmpty', 'notifClose', 'notifToAlerts']) {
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

if (!html.includes('id="pauseNotice"') || !/Life HQ sync is paused/i.test(html) || !/read-only/i.test(html)) problems.push('index.html: read-only paused notice missing');
const config = read('config.js');
for (const token of ['dataUrl', 'inboxRepo', 'inboxPublicKey', 'inboxKid']) {
  if (!config.includes(token)) problems.push(`config.js missing ${token}`);
}
if (!/syncPaused:\s*true/.test(config) || !/readOnly:\s*true/.test(config)) problems.push('config.js: syncPaused/readOnly flags must be true');
if (!/const SYNC_PAUSED = cfg\.syncPaused === true/.test(read('app.js')) || !/if \(SYNC_PAUSED\) return;/.test(read('app.js'))) problems.push('app.js: paused sync guards missing');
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

// v32: Health was removed completely (no 🩺 button, no #s-health page, no health.js, no Health to-do groups).
{
  const app = read('app.js'), logic = read('logic.js'), css = read('styles.css'), sw = read('sw.js');
  if (fs.existsSync(path.join(root, 'health.js'))) problems.push('health.js should be gone (v32)');
  if (/id="s-health"|id="healthBtn"|id="healthBox"|id="healthRoot"|src="health\.js"|🩺/.test(html)) problems.push('index.html: Health markup should be gone (v32)');
  if (sw.includes('health.js')) problems.push('sw.js: health.js should not be precached (v32)');
  if (/view-health|setHealthView|renderHealthView|renderHealthToday|renderHealthGroup|LifeHealth|healthBtn|'health\.day'|🩺/.test(app)) problems.push('app.js: Health code should be gone (v32)');
  if (/healthByDay|healthToday|healthEditable|mergeHealthPatch|healthLastDays|source === 'health'/.test(logic)) problems.push('logic.js: Health helpers should be gone (v32)');
  if (/#s-health|#healthBtn|view-health|\.health-|\.hcell|\.htoggle/.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) problems.push('styles.css: Health styles should be gone (v32)');
  // Old #s-health deep links (widget, bookmarks) must fall back to Today instead of doing nothing.
  const sts = /function scrollToSection\(id, smooth\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!sts || !/if \(!sec\) \{\s*id = 's-today'; sec = \$\(id\);/.test(sts[1])) problems.push('app.js: scrollToSection should fall back to Today for a missing section (v32)');
  // Edits still queued by the old Health page are dropped, never exported as health.day.
  if (!/k\.startsWith\('health:'\)\) \{ delete all\[k\]; await HQDB\.delLocal\(k\)/.test(app)) problems.push('app.js: loadOverrides should drop queued health: edits (v32)');
}

// v29 layout: Alerts right after Today (section + pill).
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
  for (const pill of pills) if (!secs.includes(pill)) problems.push(`index.html: pill #${pill} has no section`);
  const actM = /<div class="actions">([\s\S]*?)<\/div>/.exec(html);
  const actions = actM ? actM[1] : '';
  if (!actions.trimStart().startsWith('<button id="bellBtn"')) problems.push('index.html: 🔔 should be the first header button (v32)');
  const app = read('app.js');
  if (!/hashchange[\s\S]{0,120}scrollToSection\(location\.hash\.slice\(1\)/.test(app) || !/location\.hash\.startsWith\('#s-'\)\) scrollToSection/.test(app)) {
    problems.push('app.js: hash deep links should still go through scrollToSection');
  }
  const sw = read('sw.js');
  const v = /APP_VERSION = '([^']+)'/.exec(app), c = /const CACHE = '([^']+)'/.exec(sw);
  if (!v || !c || v[1] !== c[1]) problems.push(`APP_VERSION (${v && v[1]}) and sw.js CACHE (${c && c[1]}) must match`);
}

// v34: the Gym companion is gone. Workouts stay in the Momentum app. Old #s-gym links fall through
// to Today because the section no longer exists.
{
  if (html.includes('href="#s-gym"') || html.includes('id="gym-frame"') || html.includes('id="s-gym"')) problems.push('index.html: Gym tab should stay removed');
  const swg = read('sw.js'), appg = read('app.js');
  if (swg.includes('gym.enc.json') || swg.includes('./gym.html') || swg.includes('./gym-boot.js')) problems.push('sw.js should not precache the gym loader');
  if (appg.includes('loadGymCompanion') || appg.includes("id === 's-gym'") || appg.includes('function setGymView')) problems.push('app.js: Gym view should stay removed');
  if (read('config.js').includes('gymUrl')) problems.push('config.js should not point at gym.enc.json');
  for (const file of ['gym.html', 'gym-boot.js', 'gym.enc.json']) {
    if (fs.existsSync(path.join(root, file))) problems.push(file + ' should be removed');
  }
}

// The Life HQ logo scrolls to the top; no call to the removed Gym view may remain anywhere (it would throw).
{
  const app = read('app.js');
  if (/setGymView\s*\(/.test(app)) problems.push('app.js: calls the removed setGymView (breaks the 🔔 and logo taps)');
  if (!/\.topbar \.brand'\)[\s\S]{0,200}scrollTo\(\{ top: 0/.test(app)) problems.push('app.js: the logo tap should scroll to the top');
}

// v35: 🔔 opens the Notifications list (marks read); "Go to Alerts" scrolls to Alerts.
{
  const app = read('app.js');
  const fn = /async function goToAlerts\(\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!fn) problems.push('app.js: goToAlerts missing');
  else if (!fn[1].includes("$('s-alerts').scrollIntoView")) problems.push('app.js: goToAlerts should scroll to Alerts');
  else if (/setGymView/.test(fn[1])) problems.push('app.js: goToAlerts must not call the removed setGymView');
  const rn = /async function renderNotifs\(\) \{([\s\S]*?)\n  \}/.exec(app);
  if (!rn || !rn[1].includes('markNotifsRead') || !rn[1].includes('unlocked')) problems.push('app.js: renderNotifs should mark read only when unlocked');
  if (!app.includes("on('bellBtn', 'click', () => toggleNotifs())")) problems.push('app.js: 🔔 should open the Notifications list');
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


