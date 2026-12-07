'use strict';

// This entry point receives an immutable projection over IPC. It does not load app config or DB modules.
const path = require('node:path');
const { chromium } = require('playwright');
const { PLAYWRIGHT_VERSION, BROWSER_VERSION, BROWSER_REVISION } = require('./exportSnapshot');
const { htmlFor, inspectPdf, MAX_SNAPSHOT_BYTES } = require('./pdfDocument');

let browser;
let closing = false;
let busy = false;
let launches = 0;

async function launch() {
  const core = path.dirname(require.resolve('playwright-core/package.json'));
  const pinned = require(path.join(core, 'browsers.json')).browsers.find(item => item.name === 'chromium-headless-shell');
  if (require('playwright/package.json').version !== PLAYWRIGHT_VERSION ||
    require('playwright-core/package.json').version !== PLAYWRIGHT_VERSION ||
    pinned?.revision !== BROWSER_REVISION || pinned.browserVersion !== BROWSER_VERSION) throw new Error('Renderer version');
  const instance = await chromium.launch({ headless: true, chromiumSandbox: true, timeout: 12000,
    args: ['--enable-automation', '--disable-background-networking', '--disable-component-update'] });
  if (closing) {
    await instance.close();
    throw new Error('Renderer closing');
  }
  browser = instance;
  const cdp = await browser.newBrowserCDPSession();
  try {
    const flags = (await cdp.send('Browser.getBrowserCommandLine')).arguments;
    if (browser.version() !== BROWSER_VERSION || flags.some(flag => /^--no-sandbox(?:=|$)/.test(flag))) {
      throw new Error('Browser pin or sandbox validation');
    }
  } finally { await cdp.detach(); }
  launches++;
}

async function render(snapshot, diagnostics) {
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_BYTES) throw new Error('IPC bound');
  const start = performance.now();
  const cold = !browser;
  if (cold) await launch();
  const context = await browser.newContext({ locale: 'vi-VN', javaScriptEnabled: false, serviceWorkers: 'block',
    acceptDownloads: false, offline: true });
  let blockedRequests = 0;
  let browserProcesses;
  let measured;
  let result;
  try {
    await context.route('**/*', route => {
      blockedRequests++;
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.setContent(htmlFor(snapshot), { waitUntil: 'load' });
    await page.evaluate(async () => { await document.fonts.ready; });
    const loaded = await page.evaluate(() =>
      [400, 700].every(weight => document.fonts.check(weight + ' 12px CV', 'Tiếng Việt')));
    if (!loaded) throw new Error('Bundled font unavailable');
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true, timeout: 12000 });
    const metadata = await inspectPdf(pdf);
    if (diagnostics) {
      const cdp = await browser.newBrowserCDPSession();
      try { browserProcesses = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p => p.id); }
      finally { await cdp.detach(); }
      const markupIsText = await page.evaluate(() => !document.querySelector('main img, main a, main script, main iframe'));
      const canaryDenied = await page.goto('https://renderer-canary.invalid/blocked', { timeout: 1500 }).then(() => false, () => true);
      measured = { markupIsText, canaryDenied, browserProcesses };
    }
    result = { pdf, ...metadata, cold, launches, blockedRequests, ...measured };
  } finally { await context.close(); }
  return { ...result, elapsedMs: performance.now() - start,
    contextsAfter: browser.contexts().length, workerRssBytes: process.memoryUsage().rss };
}

async function shutdown() {
  if (closing) return;
  closing = true;
  try { await browser?.close(); } finally { process.exit(0); }
}

process.on('disconnect', shutdown);
process.on('message', async message => {
  if (message?.type === 'shutdown') return shutdown();
  if (closing || busy || message?.type !== 'render' || !Number.isInteger(message.id)) return shutdown();
  busy = true;
  try {
    const result = await render(message.snapshot, message.diagnostics === true);
    if (!closing && process.connected) process.send({ id: message.id, result });
  } catch (error) {
    const known = ['PDF_PAGE_LIMIT', 'PDF_TOO_LARGE', 'ARTIFACT_INTEGRITY_FAILURE'].includes(error.code)
      ? error.code : 'RENDERER_UNAVAILABLE';
    if (!closing && process.connected) process.send({ id: message.id, code: known,
      ...(message.diagnostics === true && known === 'PDF_PAGE_LIMIT' && { pageCount: error.details.pageCount }) });
  } finally { busy = false; }
});
