'use strict';

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
};

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const names = [
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ];
  for (const name of names) {
    const found = spawnSync('which', [name], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  }
  const guesses = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return guesses.find(Boolean);
}

async function loadPuppeteer() {
  const require = createRequire(import.meta.url);
  try {
    return require('puppeteer-core');
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err;
    console.log('Installing puppeteer-core for the UI test (not committed)...');
    const install = spawnSync(
      'npm',
      ['install', '--no-save', '--no-fund', '--no-audit', 'puppeteer-core@24.31.0'],
      { cwd: root, stdio: 'inherit' },
    );
    if (install.status !== 0) {
      throw new Error('Could not install puppeteer-core. Run npm install puppeteer-core and retry.');
    }
    return require('puppeteer-core');
  }
}

function startServer() {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        let pathname = decodeURIComponent(url.pathname);
        if (pathname === '/') pathname = '/index.html';
        if (pathname.includes('..')) {
          res.writeHead(400);
          res.end('Bad path');
          return;
        }
        const file = join(root, pathname.slice(1));
        const body = await readFile(file);
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
        res.end(body);
      } catch (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500);
        res.end(String(err));
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
    server.on('error', reject);
  });
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log('SKIP: no Chrome or Chromium found; UI tests were not run.');
    return;
  }
  const puppeteer = await loadPuppeteer();
  const { server, port } = await startServer();
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });

  const failures = [];
  const check = (name, ok, detail) => {
    if (ok) console.log('ok - ' + name);
    else {
      console.error('not ok - ' + name + (detail ? ': ' + detail : ''));
      failures.push(name);
    }
  };

  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (url.endsWith('/config.js') || url.endsWith('config.js')) {
        req.respond({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: "window.WISHBOARD_CONFIG = { supabaseUrl: '', supabaseAnonKey: '' };",
        });
        return;
      }
      req.continue();
    });

    await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.WishboardStore && window.Wishboard, { timeout: 15000 });

    const mode = await page.evaluate(() => {
      Wishboard.disableCooldowns();
      return WishboardStore.mode;
    });
    check('forces device-only mode', mode === 'local', 'mode was ' + mode);

    await page.click('#btn-parent');
    await page.waitForSelector('#parent-dialog[open], #parent-dialog[open=""]');
    await page.type('#parent-pin', '2468');
    await page.type('#parent-pin-confirm', '2468');
    await page.click('#parent-submit');
    await page.waitForFunction(() => window.Wishboard.getState().parent === true, { timeout: 8000 });

    await page.type('#kid-name', 'Alex');
    await page.type('#kid-age', '8');
    await page.type('#wish-text', 'a paper kite');
    await page.type('#wish-why', 'to fly in the park');
    await page.click('#wish-form button[type="submit"]');
    await page.waitForFunction(() => (window.Wishboard.getState().wishes || []).length === 1, { timeout: 8000 });

    const added = await page.evaluate(() => window.Wishboard.getState().wishes[0]);
    check('pins a wish on the board', added && added.name === 'Alex' && added.wish === 'a paper kite', JSON.stringify(added));

    const cards = await page.$$('.wish-card');
    check('renders the new card', cards.length === 1, 'card count ' + cards.length);

    await page.evaluate(() => {
      const id = window.Wishboard.getState().wishes[0].id;
      window.Wishboard.openEdit(id);
    });
    await page.waitForSelector('#edit-dialog[open], #edit-dialog[open=""]');
    await page.click('#edit-kid-name', { clickCount: 3 });
    await page.type('#edit-kid-name', 'Alexa');
    await page.click('#edit-kid-age', { clickCount: 3 });
    await page.type('#edit-kid-age', '9');
    await page.click('#edit-wish-text', { clickCount: 3 });
    await page.type('#edit-wish-text', 'a red kite');
    await page.click('#edit-wish-why', { clickCount: 3 });
    await page.type('#edit-wish-why', 'I lost the last one');
    await page.click('#edit-form button[type="submit"]');
    await page.waitForFunction(() => {
      const wish = (window.Wishboard.getState().wishes || [])[0];
      return wish && wish.name === 'Alexa' && wish.wish === 'a red kite' && wish.age === 9;
    }, { timeout: 8000 });

    const edited = await page.evaluate(() => window.Wishboard.getState().wishes[0]);
    check('edits name, age, wish, and why', edited.name === 'Alexa' && edited.age === 9 && edited.wish === 'a red kite' && edited.why === 'I lost the last one');

    const storedAfterEdit = await page.evaluate((key) => localStorage.getItem(key), 'xmas-wishboard-wishes-v1');
    check('persists the edit in localStorage', storedAfterEdit && storedAfterEdit.includes('a red kite'), storedAfterEdit);

    // Add a second wish so delete can leave one behind, then clear all.
    await page.evaluate(() => { document.getElementById('kid-name').value = ''; document.getElementById('kid-age').value = ''; document.getElementById('wish-text').value = ''; document.getElementById('wish-why').value = ''; });
    await page.type('#kid-name', 'Bea');
    await page.type('#wish-text', 'paints');
    await page.click('#wish-form button[type="submit"]');
    await page.waitForFunction(() => (window.Wishboard.getState().wishes || []).length === 2, { timeout: 8000 });

    const deletedOk = await page.evaluate(async () => {
      const bea = window.Wishboard.getState().wishes.find((w) => w.name === 'Bea');
      const next = await WishboardStore.deleteWish(bea.id, WishboardStore.getParentToken(), window.Wishboard.getState().wishes);
      return next.length === 1 && next[0].name === 'Alexa';
    });
    await page.evaluate(() => window.Wishboard.refreshWishes());
    await page.waitForFunction(() => (window.Wishboard.getState().wishes || []).length === 1, { timeout: 8000 });
    check('deletes a single wish', deletedOk);

    await page.click('#btn-clear-all');
    await page.waitForSelector('#confirm-dialog[open], #confirm-dialog[open=""]');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => {
      const lead = document.getElementById('confirm-lead');
      return lead && /type CLEAR/i.test(lead.textContent || '');
    }, { timeout: 8000 });
    await page.type('#confirm-type', 'CLEAR');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => (window.Wishboard.getState().wishes || []).length === 0, { timeout: 8000 });

    const storedAfterClear = await page.evaluate((key) => localStorage.getItem(key), 'xmas-wishboard-wishes-v1');
    check('clears every wish after typing CLEAR', storedAfterClear === '[]' || storedAfterClear === '[]\n', storedAfterClear);
    const emptyVisible = await page.$eval('#empty-state', (el) => !el.hidden);
    check('shows the empty board message', emptyVisible);
  } finally {
    await browser.close();
    server.close();
  }

  if (failures.length) {
    console.error('UI tests failed: ' + failures.join(', '));
    process.exit(1);
  }
  console.log('UI localStorage tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
