#!/usr/bin/env node
/**
 * Headless-browser smoke test (Playwright + Chrome/Chromium).
 *   npm i -D playwright && npx playwright install chromium   # once
 *   npm run e2e
 * Env: CHROME_PATH=/path/to/chrome (optional), PLAYWRIGHT_PATH=/path/to/playwright (optional)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { SCENARIOS } from '../js/scenarios.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadPlaywright() {
  const tries = [process.env.PLAYWRIGHT_PATH, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs', 'playwright-core'].filter(Boolean);
  for (const t of tries) {
    try {
      return await import(t);
    } catch {
      /* next */
    }
  }
  throw new Error('Playwright not found. Run: npm i -D playwright');
}

/* ------------------------------------------------------- static server */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
function serve() {
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(root, u.endsWith('/') ? `${u}index.html` : u);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

/* ------------------------------------------------------ mock OpenAI API */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
const KEY = 'sk-test-e2e-0123456789abcdef';
function mockOpenAI(page, { fail401 = false } = {}) {
  const inv = SCENARIOS.find((s) => s.id === 'investment-note').text;
  const line = (start) => inv.split('\n').find((l) => l.startsWith(start));
  const calls = [];
  page.route('https://api.openai.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (fail401) return route.fulfill({ status: 401, headers: CORS, contentType: 'application/json', body: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }) });
    const body = JSON.parse(req.postData());
    const sys = body.messages[0].content;
    calls.push(sys.slice(0, 20));
    let out = {};
    if (sys.startsWith('You are SCOUT, an extraction')) {
      out = {
        findings: [
          { quote: line('Guaranteed monthly'), category: 'guaranteed-returns', severity: 5, confidence: 0.9, claim: 'Guaranteed returns claim.' },
          { quote: line('A management fee'), category: 'fee-stack', severity: 4, confidence: 0.8, claim: 'Stacked fees.' },
          { quote: 'Provider may terminate immediately without any notice to you.', category: 'unilateral-change', severity: 4, confidence: 0.8, claim: 'Hallucinated clause.' },
        ],
      };
    } else if (sys.includes('RED-TEAM CRITIC')) {
      out = { challenges: [{ finding_id: 'S1', verdict: 'upheld', reason: 'Verified.' }, { finding_id: 'S2', verdict: 'upheld', reason: 'Verified.' }, { finding_id: 'S3', verdict: 'upheld', reason: 'Looks real.' }], missed: [{ quote: line('Limited seats'), category: 'pressure-tactic', severity: 3, confidence: 0.8, claim: 'Artificial urgency.' }] };
    } else if (sys.includes('PRIVACY & CONSENT GUARD')) {
      out = { privacy_findings: [{ quote: line('We collect your income'), category: 'data-sharing', severity: 4, confidence: 0.8, claim: 'Shares financial data.' }], consent_checks: { third_party_disclosure: 'fail' } };
    } else {
      out = { summary: 'The brochure makes guarantees it cannot back up.' };
    }
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }) });
  });
  return calls;
}

/* --------------------------------------------------------------- runner */
const results = [];
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, e });
    console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').join('\n      ')}`);
  }
}

const pw = await loadPlaywright();
const chromium = pw.chromium || pw.default?.chromium;
const exe = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const { server, url } = await serve();
const browser = await chromium.launch({ headless: true, executablePath: exe, args: ['--no-sandbox', '--disable-gpu'] });
console.log(`NANDA-Shield E2E @ ${url} (browser: ${exe || 'playwright chromium'})`);

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(url);
  await page.waitForSelector('body[data-ready="1"]');
  return { ctx, page, errors, requests };
}
const runAndWait = async (page, timeout = 25000) => {
  await page.click('#btn-run');
  await page.waitForSelector('body[data-run="done"]', { timeout });
};

try {
  /* 1 */ let main;
  await step('page loads: no console errors, 4 agent nodes, manifest loaded', async () => {
    main = await newPage();
    assert.equal(await main.page.locator('#topology .node.agent').count(), 4);
    assert.equal(await main.page.locator('#topology .node.io').count(), 2);
    assert.match(await main.page.title(), /NANDA-Shield/);
    assert.equal(await main.page.locator('link[rel="agent-facts"]').count(), 1);
    assert.deepEqual(main.errors, []);
  });

  await step('Instant Demo: scenario 1 runs end-to-end (instant speed)', async () => {
    const { page } = main;
    await page.selectOption('#speed', '0');
    await runAndWait(page);
    assert.equal(await page.locator('#verdict-card').getAttribute('data-verdict'), 'AVOID');
    assert.ok((await page.locator('#findings .finding').count()) >= 8, 'findings rendered');
    assert.ok((await page.locator('#timeline .msg').count()) >= 15, 'timeline has many messages');
    assert.ok((await page.locator('#timeline .msg.dispute').count()) >= 2, 'rebuttal / challenge messages are highlighted');
    assert.ok((await page.locator('#docview mark.hl').count()) >= 5, 'quotes highlighted in the document');
    assert.ok((await page.locator('#delta .bar').count()) === 2, 'single-pass vs network comparison');
    assert.ok((await page.locator('#metrics .chip-big').count()) >= 3);
    assert.ok((await page.locator('#ledger li').count()) >= 4);
    assert.ok((await page.locator('#timeline details.json-d').count()) >= 5, 'structured JSON messages are inspectable');
    const bad = await page.locator('#timeline .msg.bad').count();
    assert.equal(bad, 0);
    assert.deepEqual(main.errors, []);
  });

  await step('Instant Demo makes zero external requests (no key, no server)', async () => {
    const external = main.requests.filter((u) => !u.startsWith(url) && !u.startsWith('data:'));
    assert.deepEqual(external, []);
  });

  await step('all three scenarios give verdicts; Fast mode animates states and packets', async () => {
    const { page } = main;
    await page.click('#scenarios .scn:nth-child(2)');
    await page.selectOption('#speed', '350');
    await page.click('#btn-run');
    await page.waitForSelector('#topology .node.state-working', { timeout: 8000 });
    await page.waitForSelector('#topology circle.packet', { timeout: 8000 });
    await page.waitForSelector('body[data-run="done"]', { timeout: 40000 });
    assert.equal(await page.locator('#verdict-card').getAttribute('data-verdict'), 'AVOID');
    assert.equal(await page.locator('#topology .node.agent.state-done').count(), 4, 'all agents finished');
    assert.ok((await page.locator('.finding[data-category="guaranteed-returns"]').count()) === 1);
    await page.selectOption('#speed', '0');
    await page.click('#scenarios .scn:nth-child(3)');
    await runAndWait(page);
    assert.ok(['AVOID', 'NEGOTIATE'].includes(await page.locator('#verdict-card').getAttribute('data-verdict')));
    assert.ok((await page.locator('#docview .redacted').count()) >= 1, 'redaction token visible');
    assert.ok(!(await page.locator('#docview').innerText()).includes('privacy@example.com'));
  });

  await step('JSON Inspector shows manifest, facts, trace (PII-free) and report', async () => {
    const { page } = main;
    await page.click('#btn-inspector');
    await page.waitForSelector('dialog[open]');
    let t = await page.locator('#insp-body').innerText();
    assert.ok(t.includes('"Red-Team Critic"') && t.includes('trust_policy'));
    await page.click('#inspector [data-tab="facts"]');
    await page.waitForFunction(() => document.getElementById('insp-body').textContent.includes('urn:agent:nanda-shield:scout'));
    await page.click('#inspector [data-tab="trace"]');
    await page.waitForFunction(() => document.getElementById('insp-body').textContent.includes('agent-runtime-trace/1'));
    t = await page.locator('#insp-body').innerText();
    assert.ok(!t.includes('privacy@example.com'), 'raw PII is not in the exported trace');
    assert.ok(t.includes('"kind": "reply"'));
    await page.click('#inspector [data-tab="report"]');
    await page.waitForFunction(() => document.getElementById('insp-body').textContent.includes('"negotiation_asks"'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  });

  await step('dark / light theme toggle', async () => {
    const { page } = main;
    const bgOf = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    const light = await bgOf();
    await page.click('#btn-theme');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.notEqual(await bgOf(), light);
    await page.click('#btn-theme');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  });

  await step('Stop button aborts a cinematic run cleanly; Reset clears the UI', async () => {
    const { page } = main;
    await page.selectOption('#speed', '900');
    await page.click('#btn-run');
    await page.waitForSelector('#topology .node.state-working');
    await page.click('#btn-stop');
    await page.waitForSelector('#alert:not([hidden])', { timeout: 8000 });
    assert.match(await page.locator('#alert').innerText(), /stopped/i);
    await page.waitForFunction(() => !document.getElementById('btn-run').disabled);
    await page.click('#btn-reset');
    assert.equal(await page.locator('#timeline .msg').count(), 0);
    assert.equal(await page.locator('#results').isHidden(), true);
  });

  await step('Live BYOK (mocked OpenAI): grounding rejects the hallucinated quote; key only goes to api.openai.com', async () => {
    const live = await newPage();
    const calls = mockOpenAI(live.page);
    const { page } = live;
    await page.selectOption('#speed', '0');
    await page.click('#scenarios .scn:nth-child(2)');
    await page.check('input[name="mode"][value="live"]');
    await page.waitForSelector('#byok:not([hidden])');
    await page.selectOption('#provider', 'openai');
    await page.fill('#apikey', KEY);
    await runAndWait(page, 30000);
    assert.ok(calls.length >= 4, `LLM calls were made (${calls.length})`);
    assert.equal(await page.locator('#verdict-card').getAttribute('data-verdict'), 'AVOID');
    await page.click('#withdrawn-wrap summary');
    assert.match(await page.locator('#withdrawn').innerText(), /terminate immediately/);
    assert.ok((await page.locator('.finding[data-category="pressure-tactic"]').count()) === 1, 'Critic addition kept');
    const hosts = new Set(live.requests.map((u) => new URL(u).host));
    assert.deepEqual([...hosts].sort(), [new URL(url).host, 'api.openai.com'].sort());
    await page.click('#btn-inspector');
    await page.click('#inspector [data-tab="trace"]');
    await page.waitForFunction(() => document.getElementById('insp-body').textContent.includes('agent-runtime-trace/1'));
    assert.ok(!(await page.locator('#insp-body').innerText()).includes(KEY), 'API key absent from trace');
    assert.equal(await page.evaluate(() => localStorage.getItem('nanda-shield:v1')?.includes('sk-test') ?? false), false, 'key is not persisted by default');
    assert.deepEqual(live.errors.filter((e) => !/Failed to load resource/.test(e)), []);
    await live.ctx.close();
  });

  await step('Live BYOK: rejected key shows a helpful error and never echoes the key', async () => {
    const bad = await newPage();
    mockOpenAI(bad.page, { fail401: true });
    const { page } = bad;
    await page.selectOption('#speed', '0');
    await page.check('input[name="mode"][value="live"]');
    await page.fill('#apikey', KEY);
    await page.click('#btn-run');
    await page.waitForSelector('body[data-run="error"]', { timeout: 20000 });
    const msg = await page.locator('#alert').innerText();
    assert.match(msg, /key/i);
    assert.ok(!msg.includes(KEY));
    await bad.ctx.close();
  });

  await step('Live mode without a key is refused locally', async () => {
    const p = await newPage();
    await p.page.check('input[name="mode"][value="live"]');
    await p.page.click('#btn-run');
    assert.match(await p.page.locator('#alert').innerText(), /API key/);
    assert.equal(await p.page.locator('body').getAttribute('data-run'), 'idle');
    await p.ctx.close();
  });

  await step('mobile portrait (390×844): no horizontal overflow, run works, topology visible', async () => {
    const m = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const { page } = m;
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok((await overflow()) <= 1, `overflow before run: ${await overflow()}`);
    const box = await page.locator('#topology').boundingBox();
    assert.ok(box.width >= 300 && box.width <= 390, `topology width ${box.width}`);
    await page.selectOption('#speed', '0');
    await page.click('#btn-run-hero');
    await page.waitForSelector('body[data-run="done"]', { timeout: 25000 });
    assert.ok((await overflow()) <= 1, `overflow after run: ${await overflow()}`);
    assert.ok(await page.locator('#verdict-card').isVisible());
    assert.deepEqual(m.errors, []);
    await page.screenshot({ path: path.join(root, 'docs', 'screenshot-mobile.png'), fullPage: false });
    await m.ctx.close();
  });

  await step('screenshots for the README / submission', async () => {
    const { page } = main;
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    await page.selectOption('#speed', '0');
    await page.click('#btn-reset');
    await page.click('#scenarios .scn:nth-child(1)');
    await runAndWait(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(root, 'docs', 'screenshot-desktop.png') });
    await page.evaluate(() => document.getElementById('res-h').scrollIntoView());
    await page.screenshot({ path: path.join(root, 'docs', 'screenshot-report.png') });
    assert.ok(fs.statSync(path.join(root, 'docs', 'screenshot-desktop.png')).size > 10000);
  });
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} E2E steps passed`);
process.exit(failed.length ? 1 : 0);
