// Shared helpers for the headless UI tests.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function findChrome() {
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

export async function loadPuppeteer() {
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

