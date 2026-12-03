// Headless UI smoke test for family boards. The browser uses a stubbed
// Supabase client (tests/fake-supabase.js); its RPCs run against a throwaway
// local Postgres database built from the real SQL files. Never the live project.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findChrome, loadPuppeteer } from './ui-helpers.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DB = 'wishboard_ui_cloud';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function dbTarget(name) {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    u.pathname = '/' + name;
    return u.toString();
  }
  return name;
}

function psql(args, input, db = DB) {
  const target = dbTarget(db);
  const base = ['--no-psqlrc', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  const conn = process.env.DATABASE_URL ? [target] : ['-d', target];
  return spawnSync('psql', base.concat(conn, args), { input, encoding: 'utf8' });
}

function havePostgres() {
  if (spawnSync('which', ['psql']).status !== 0) return false;
  return psql(['-c', 'select 1'], undefined, process.env.DATABASE_URL ? 'postgres' : 'postgres').status === 0;
}

function mustPsql(args, input, db) {
  const out = psql(args, input, db);
  if (out.status !== 0) throw new Error('psql failed: ' + out.stderr);
  return out.stdout;
}

function createDb() {
  mustPsql(['-c', `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DB}' and pid <> pg_backend_pid()`], undefined, 'postgres');
  mustPsql(['-c', `drop database if exists ${DB}`], undefined, 'postgres');
  mustPsql(['-c', `create database ${DB}`], undefined, 'postgres');
  for (const file of ['tests/sql/supabase-mimic.sql', 'tests/fixtures/schema-original-unqualified.sql',
    'supabase/migrations/003_fix_pgcrypto_schema.sql', 'tests/sql/legacy-seed.sql']) {
    mustPsql(['-f', join(root, file)]);
  }
}

function run004() {
  const out = mustPsql(['-At', '-F', '|', '-f', join(root, 'supabase/migrations/004_multi_family.sql')]);
  const last = out.trim().split('\n').pop();
  return last.split('|')[1];
}

function run005() {
  const out = mustPsql(['-At', '-f', join(root, 'supabase/migrations/005_owner_dashboard.sql')]);
  return out.trim().split('\n').pop();
}

function run006() {
  const out = mustPsql(['-At', '-f', join(root, 'supabase/migrations/006_admin_parents.sql')]);
  return out.trim().split('\n').pop();
}

function scalar(sql) {
  return mustPsql(['-At', '-c', sql]).trim();
}

function lit(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return "'" + String(value).replace(/'/g, "''") + "'";
}

let setReturning = null;
function loadFunctionShapes() {
  const out = mustPsql(['-At', '-c', "select p.proname || '|' || p.proretset from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'"]);
  setReturning = new Map(out.trim().split('\n').filter(Boolean).map((line) => {
    const [name, flag] = line.split('|');
    return [name, flag === 't' || flag === 'true'];
  }));
}

// Runs one RPC the way PostgREST would: as anon or authenticated with JWT claims.
function runRpc(name, args, uid, anon) {
  if (!/^[a-z_]+$/.test(name)) return { data: null, error: { message: 'bad name' } };
  if (!setReturning || !setReturning.has(name)) loadFunctionShapes();
  if (!setReturning.has(name)) {
    return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name } };
  }
  const named = Object.entries(args || {}).map(([k, v]) => `${k} => ${lit(v)}`).join(', ');
  const call = `public.${name}(${named})`;
  const query = setReturning.get(name)
    ? `select coalesce(jsonb_agg(t), '[]'::jsonb) from ${call} t`
    : `select to_jsonb(${call})`;
  const claims = uid
    ? JSON.stringify({ sub: uid, role: 'authenticated', is_anonymous: anon })
    : JSON.stringify({ role: 'anon' });
  const sql = `begin;
select set_config('request.jwt.claims', ${lit(claims)}, true) \\g /dev/null
set local role ${uid ? 'authenticated' : 'anon'};
${query};
commit;`;
  const out = psql(['-At'], sql);
  if (out.status !== 0) {
    const m = /ERROR:\s+(.*)/.exec(out.stderr || '');
    return { data: null, error: { message: m ? m[1] : out.stderr } };
  }
  const lines = out.stdout.trim().split('\n').filter((l) => l && l !== 'BEGIN' && l !== 'SET' && l !== 'COMMIT');
  return { data: JSON.parse(lines.pop() || 'null'), error: null };
}

function addUser(email, anon) {
  const id = randomUUID();
  mustPsql(['-c', `insert into auth.users (id, email, is_anonymous) values (${lit(id)}, ${lit(email)}, ${anon})`]);
  return { id, email, is_anonymous: anon };
}

const usersByEmail = new Map();

async function handleFake(path, body, headers) {
  if (path === 'otp') return { data: {}, error: null };
  if (path === 'verify') {
    if (body.token !== '123456') return { data: null, error: { message: 'Token has expired or is invalid' } };
    if (!usersByEmail.has(body.email)) usersByEmail.set(body.email, addUser(body.email, false));
    return { data: { user: usersByEmail.get(body.email) }, error: null };
  }
  if (path === 'anon') return { data: { user: addUser(null, true) }, error: null };
  if (path.startsWith('rpc/')) {
    return runRpc(path.slice(4), body, headers['x-test-uid'] || null, headers['x-test-anon'] === '1');
  }
  return { data: null, error: { message: 'unknown fake path' } };
}

function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname.startsWith('/fake/')) {
          let raw = '';
          for await (const chunk of req) raw += chunk;
          const out = await handleFake(url.pathname.slice(6), JSON.parse(raw || '{}'), req.headers);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(out));
          return;
        }
        let pathname = decodeURIComponent(url.pathname);
        if (pathname === '/') pathname = '/index.html';
        if (pathname.includes('..')) throw Object.assign(new Error('bad'), { code: 'ENOENT' });
        const file = join(root, pathname.slice(1));
        const body = await readFile(file);
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
        res.end(body);
      } catch (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500);
        res.end(String(err));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function newPage(browser, port, hash) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  const fake = await readFile(join(root, 'tests/fake-supabase.js'), 'utf8');
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('supabase-js')) {
      req.respond({ status: 200, contentType: 'application/javascript', body: fake });
      return;
    }
    if (url.endsWith('/config.js')) {
      req.respond({
        status: 200,
        contentType: 'application/javascript',
        body: "window.WISHBOARD_CONFIG = { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'sb_publishable_test_key_for_ui_only' };",
      });
      return;
    }
    if (!url.startsWith('http://127.0.0.1')) {
      req.respond({ status: 200, contentType: 'text/css', body: '' });
      return;
    }
    req.continue();
  });
  page.on('pageerror', (err) => console.error('page error:', err.message));
  await page.goto('http://127.0.0.1:' + port + '/' + (hash || ''), { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction(() => window.WishboardStore && window.Wishboard && document.body.dataset.view, { timeout: 15000 });
  await page.evaluate(() => Wishboard.disableCooldowns());
  return page;
}

const SHOTS = process.env.UI_SCREENSHOTS || '';
async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true });
}

const visible = (page, sel) => page.$eval(sel, (n) => !n.closest('[hidden]') && n.offsetParent !== null).catch(() => false);
const text = (page, sel) => page.$eval(sel, (n) => n.innerText).catch(() => '');

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log('SKIP: no Chrome or Chromium found; cloud UI tests were not run.');
    return;
  }
  if (!havePostgres()) {
    console.log('SKIP: no local Postgres; cloud UI tests were not run.');
    return;
  }
  createDb();
  const puppeteer = await loadPuppeteer();
  const { server, port } = await startServer();
  const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
  const failures = [];
  const check = (name, ok, detail) => {
    if (ok) console.log('ok - ' + name);
    else {
      console.error('not ok - ' + name + (detail ? ': ' + detail : ''));
      failures.push(name);
    }
  };

  try {
    // Before 004: the site shows the old board read-only.
    const legacy = await newPage(browser, port);
    check('before 004 the site is read-only legacy mode', await legacy.evaluate(() => WishboardStore.mode) === 'legacy');
    check('legacy mode asks for the update', /run the update in Supabase/.test(await text(legacy, '#sync-status')));
    check('legacy mode hides the composer', !(await visible(legacy, '#composer')));
    const legacyCards = (await legacy.$$('.wish-card')).length;
    check('legacy mode lists visible wishes only', legacyCards === 2, 'cards ' + legacyCards);
    await legacy.close();

    // Before 004 the dashboard route just explains that an update is needed.
    const legacyAdmin = await newPage(browser, port, '#admin');
    check('dashboard before 004 asks for the update', /run the update in Supabase/.test(await text(legacyAdmin, '#gate-notice')));
    await legacyAdmin.close();

    const claimCode = run004();
    run005();
    run005();
    run006();
    run006();
    loadFunctionShapes();
    check('004 printed a claim code', /^[0-9A-F]{4}(-[0-9A-F]{4}){7}$/.test(claimCode || ''), claimCode);

    // Parent signs in with an email code and claims the migrated board.
    const parent = await newPage(browser, port);
    check('signed-out visitor sees the gate', await parent.evaluate(() => document.body.dataset.view) === 'gate');
    await shot(parent, '1-gate');
    await parent.type('#signin-email', 'parent@example.test');
    await parent.click('#signin-submit');
    await parent.waitForSelector('#code-form:not([hidden])');
    await parent.type('#code-input', '123456');
    await parent.click('#code-form button[type="submit"]');
    await parent.waitForSelector('#gate-signed-in:not([hidden])');
    await parent.click('#btn-open-claim');
    await parent.waitForSelector('#claim-dialog[open]');
    await parent.type('#claim-code', claimCode.toLowerCase());
    await parent.type('#claim-name', 'Don');
    await parent.click('#claim-form button[type="submit"]');
    await parent.waitForFunction(() => document.body.dataset.view === 'board' && WishboardStore.role() === 'parent', { timeout: 10000 })
      .catch(async (err) => { console.error('claim state:', await text(parent, '#claim-error')); throw err; });
    check('claim opens Carino Family as parent', /Carino Family/.test(await text(parent, '#board-bar')));
    await parent.waitForFunction(() => Wishboard.getState().wishes.length === 3);
    check('parent loads all migrated wishes incl hidden', await parent.evaluate(() => Wishboard.getState().wishes.filter((w) => w.hidden).length === 1));
    check('parent gets a Hidden filter', /Hidden/.test(await text(parent, '#filters')));
    check('parent sees the migrated giver name', /Uncle Sam/.test(await text(parent, '#board')));

    await parent.click('#btn-family-settings');
    await parent.waitForFunction(() => /#join=/.test(document.getElementById('share-link').value));
    const shareLink = await parent.$eval('#share-link', (n) => n.value);
    await shot(parent, '3-admin');
    const code = shareLink.split('#join=')[1];
    check('share link uses the hash', code && code.length === 22, shareLink);
    await parent.click('#admin-close');

    // Kid joins from the link.
    const kid = await newPage(browser, port, '#join=' + code);
    check('join link opens the join form prefilled', await kid.$eval('#join-code', (n) => n.value) === code);
    await kid.type('#join-name', 'Mia');
    await kid.click('#join-form button[type="submit"]');
    await kid.waitForFunction(() => document.body.dataset.view === 'board' && WishboardStore.role() === 'kid', { timeout: 10000 });
    check('kid sees composer', await visible(kid, '#composer'));
    check('kid does not receive the hidden wish', await kid.evaluate(() => Wishboard.getState().wishes.length === 2));
    check('kid never sees giver names', !/Uncle Sam/.test(await text(kid, 'body')));
    check('kid has no grant buttons', !/Grant this wish/.test(await text(kid, '#board')));
    await kid.$eval('#kid-name', (n) => { n.value = ''; });
    await kid.type('#kid-name', 'Mia');
    await kid.type('#wish-text', 'a puppy plush');
    await kid.click('#wish-form button[type="submit"]');
    await kid.waitForFunction(() => document.querySelectorAll('.wish-card').length === 3, { timeout: 10000 });
    check('kid pins a wish', /a puppy plush/.test(await text(kid, '#board')));

    // Secret Santa joins and grants it.
    const giver = await newPage(browser, port, '#join=' + code);
    await giver.type('#join-name', 'Aunty');
    await giver.click('input[name="join-role"][value="giver"]');
    await giver.click('#join-form button[type="submit"]');
    await giver.waitForFunction(() => WishboardStore.role() === 'giver', { timeout: 10000 });
    check('giver has no composer', !(await visible(giver, '#composer')));
    const grantBtn = await giver.evaluateHandle(() => [...document.querySelectorAll('.wish-card')]
      .find((c) => /a puppy plush/.test(c.innerText)).querySelector('.btn-primary'));
    await grantBtn.click();
    await giver.waitForSelector('#grant-dialog[open]');
    await giver.type('#granter-name', 'Aunty Jo');
    await giver.click('#grant-form button[type="submit"]');
    await giver.waitForFunction(() => /Undo my grant/.test(document.getElementById('board').innerText), { timeout: 10000 });
    check('giver can undo own grant', true);

    await kid.evaluate(() => Wishboard.refreshWishes());
    check('kid sees Secret Santa badge only', /Being granted by a Secret Santa/.test(await text(kid, '#board')) && !/Aunty Jo/.test(await text(kid, 'body')));

    // Parent shares the wish to the community board and approves it.
    await parent.evaluate(() => Wishboard.refreshWishes());
    check('parent sees the giver name', /Aunty Jo/.test(await text(parent, '#board')));
    await shot(parent, '2-parent-board');
    await shot(kid, '4-kid-board');
    const shareBtn = await parent.evaluateHandle(() => [...document.querySelectorAll('.wish-card')]
      .find((c) => /a puppy plush/.test(c.innerText)).querySelectorAll('button')
      .values().find((b) => b.textContent === 'Share to community'));
    await shareBtn.click();
    await parent.waitForSelector('#confirm-dialog[open]');
    await parent.click('#confirm-ok');
    await parent.waitForFunction(() => /waiting for approval/.test(document.getElementById('board').innerText), { timeout: 10000 });
    check('shared wish waits for approval', true);

    const visitor = await newPage(browser, port, '#community');
    check('community is empty before approval', (await visitor.$$('#community-board .wish-card')).length === 0);

    const approveBtn = await parent.evaluateHandle(() => [...document.querySelectorAll('#board button')]
      .find((b) => b.textContent === 'Approve for community'));
    await approveBtn.click();
    await parent.waitForFunction(() => /On the community board/.test(document.getElementById('board').innerText), { timeout: 10000 });

    await visitor.reload({ waitUntil: 'networkidle0' });
    await visitor.waitForFunction(() => document.querySelectorAll('#community-board .wish-card').length === 1, { timeout: 10000 });
    const communityText = await text(visitor, '#community-board');
    await shot(visitor, '5-community');
    check('community shows first name and wish only', /Mia/.test(communityText) && /a puppy plush/.test(communityText) && !/Aunty/.test(communityText));
    await visitor.click('#community-board .btn-report');
    await visitor.waitForSelector('#report-dialog[open]');
    await visitor.type('#report-reason', 'testing the report button');
    await visitor.click('#report-form button[type="submit"]');
    await visitor.waitForFunction(() => /Thanks/.test(document.getElementById('community-count').innerText), { timeout: 10000 });
    check('report is accepted', true);

    // Rotate the share link; the old one stops working.
    await parent.click('#btn-family-settings');
    await parent.waitForFunction(() => /#join=/.test(document.getElementById('share-link').value));
    check('parent sees the report', /testing the report button/.test(await text(parent, '#admin-reports')));
    check('members list has three people', (await parent.$$('#admin-members .admin-row')).length === 3);
    await parent.click('#share-rotate');
    await parent.click('#share-rotate');
    await parent.waitForFunction((old) => !document.getElementById('share-link').value.endsWith(old), {}, code);
    const newCode = (await parent.$eval('#share-link', (n) => n.value)).split('#join=')[1];
    check('rotation makes a new code', newCode && newCode !== code);

    const late = await newPage(browser, port, '#join=' + code);
    await late.type('#join-name', 'Bob');
    await late.click('#join-form button[type="submit"]');
    await late.waitForFunction(() => !document.getElementById('join-error').hidden, { timeout: 10000 });
    check('old link no longer works', /did not work/.test(await text(late, '#join-error')));

    // The claim code is single use.
    const second = await newPage(browser, port, '#claim');
    await second.type('#signin-email', 'someone@example.test');
    await second.click('#signin-submit');
    await second.waitForSelector('#code-form:not([hidden])');
    await second.type('#code-input', '123456');
    await second.click('#code-form button[type="submit"]');
    await second.waitForSelector('#claim-dialog[open]');
    await second.type('#claim-code', claimCode);
    await second.type('#claim-name', 'Sam');
    await second.click('#claim-form button[type="submit"]');
    await second.waitForFunction(() => !document.getElementById('claim-error').hidden, { timeout: 10000 });
    check('claim code works only once', /already been used/.test(await text(second, '#claim-error')));

    // A second family stays separate.
    await second.click('#claim-cancel');
    await second.type('#create-name', 'Other Family');
    await second.type('#create-parent-name', 'Sam');
    await second.click('#create-form button[type="submit"]');
    await second.waitForFunction(() => WishboardStore.board && WishboardStore.board.name === 'Other Family', { timeout: 10000 });
    await second.click('#admin-close');
    check('new family board starts empty', (await second.$$('.wish-card')).length === 0);

    // ---------------- owner dashboard ----------------
    const goAdmin = async (page) => {
      await page.evaluate(() => { location.hash = '#admin'; });
      await page.waitForFunction(() => ['admin', 'gate'].includes(document.body.dataset.view));
    };

    // A signed-in parent who is not on the allowlist gets a polite refusal and no data.
    await goAdmin(second);
    await second.waitForFunction(() => !document.getElementById('owner-denied').hidden, { timeout: 10000 });
    check('non-admin sees not authorised', /not authorised/.test(await text(second, '#owner-denied')));
    check('non-admin sees no dashboard content', await second.$eval('#owner-content', (n) => n.hidden));
    check('non-admin page holds no family data', !/Carino|Uncle Sam|puppy/.test(await text(second, '#owner-main')));
    check('non-admin markup holds no parent emails', !/@example\.test/.test(await second.$eval('#owner-main', (n) => n.textContent)));
    check('non-admin sees no dashboard link', await second.$eval('#link-admin', (n) => n.hidden));

    // A kid (anonymous) is asked to sign in with email instead.
    await goAdmin(kid);
    check('anonymous visitor is sent to sign in', await kid.evaluate(() => document.body.dataset.view) === 'gate'
      && /sign in with your email/.test(await text(kid, '#gate-notice')));

    // Don's equivalent: the SQL Editor line, typed by the owner.
    check('grant_app_admin works from the SQL Editor', /^Done/.test(scalar("select public.grant_app_admin('parent@example.test')")));
    await parent.reload({ waitUntil: 'networkidle0' });
    await parent.waitForFunction(() => document.body.dataset.view === 'board' && WishboardStore.role() === 'parent', { timeout: 10000 });
    check('admin sees the dashboard link', await visible(parent, '#link-admin'));
    await parent.click('#link-admin');
    await parent.waitForFunction(() => document.body.dataset.view === 'admin' && document.querySelectorAll('#owner-boards tbody tr').length > 0 && document.querySelectorAll('#owner-wishes tbody tr').length > 0 && document.querySelectorAll('#owner-parents tbody tr').length > 0, { timeout: 10000 });
    await shot(parent, '6-owner');

    const cards = await parent.$$eval('#owner-stats .stat-card', (ns) => Object.fromEntries(ns.map((n) => [n.querySelector('.stat-label').textContent, Number(n.querySelector('.stat-value').textContent)])));
    check('total users matches the database', cards['Total users'] === Number(scalar('select count(*) from auth.users')), JSON.stringify(cards));
    check('parents with email counted', cards['Parents with email'] === 2, JSON.stringify(cards));
    check('anonymous users counted', cards['Kids and Secret Santas'] === Number(scalar('select count(*) from auth.users where is_anonymous')), JSON.stringify(cards));
    check('family boards counted', cards['Family boards'] === 2);
    check('wishes counted', cards.Wishes === Number(scalar('select count(*) from public.wishes')));
    check('open reports counted', cards['Open reports'] === 1);

    const rows = await parent.$$eval('#owner-boards tbody tr', (trs) => trs.map((tr) => tr.innerText));
    check('boards table lists both families', rows.length === 2 && rows.some((r) => /Carino Family/.test(r)) && rows.some((r) => /Other Family/.test(r)), rows.join(' | '));
    const boardsText = await text(parent, '#owner-boards');
    const parentsText = await text(parent, '#owner-parents');
    const pageText = await text(parent, '#owner-main');
    check('families table still masks emails', /p\*\*\*@example\.test/.test(boardsText) && !/parent@example\.test|someone@example\.test/.test(boardsText));
    check('parents table shows full emails', /parent@example\.test/.test(parentsText) && /someone@example\.test/.test(parentsText), parentsText);
    check('parents table shows board roles', /Parent on Carino Family/.test(parentsText) && /Parent on Other Family/.test(parentsText), parentsText);
    check('download CSV is available', await visible(parent, '#owner-parents-csv'));
    const csv = await parent.evaluate(() => WishboardAdminLogic.parentsToCsv([
      { email: '=CMD()', display_name: 'Pat', first_seen_at: '', last_sign_in_at: '', boards: [{ role: 'parent', board_name: 'Carino Family' }] },
    ]));
    check('CSV escapes formula values', csv.startsWith('"Email"') && csv.includes('"\'=CMD()"') && /Parent on Carino Family/.test(csv));
    check('no share codes on the page', !pageText.includes(code) && !pageText.includes(newCode));
    check('giver names are hidden by default', !/Uncle Sam|Aunty Jo/.test(pageText) && await parent.$eval('#owner-giver-head', (n) => n.hidden));
    check('kids shown by first name', /Mia/.test(await text(parent, '#owner-wishes')) && !/Mia /.test(await text(parent, '#owner-wishes tbody tr:first-child td:first-child')));

    await parent.click('#owner-givers');
    await parent.waitForFunction(() => /Uncle Sam/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });
    check('toggle reveals giver names and logs it', Number(scalar("select count(*) from public.admin_audit where action = 'reveal_givers'")) >= 1);
    check('grant notes are never shown', !/I will wrap it/.test(await text(parent, '#owner-wishes')));
    await parent.click('#owner-givers');
    await parent.waitForFunction(() => !/Uncle Sam/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });

    await parent.select('#owner-status', 'granted');
    await parent.waitForFunction(() => document.querySelectorAll('#owner-wishes tbody tr').length === 2, { timeout: 10000 });
    check('status filter works', true);
    await parent.select('#owner-status', '');
    await parent.type('#owner-search', 'kite');
    await parent.waitForFunction(() => document.querySelectorAll('#owner-wishes tbody tr').length === 1 && /kite/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });
    check('search works', true);

    const hideBtn = await parent.evaluateHandle(() => [...document.querySelectorAll('#owner-wishes tbody button')].find((b) => b.textContent === 'Hide'));
    await hideBtn.click();
    await parent.waitForFunction(() => /Hidden/.test(document.querySelector('#owner-wishes tbody tr').innerText) && document.querySelector('#owner-wishes tbody button').textContent === 'Unhide', { timeout: 10000 });
    check('admin can hide a wish', scalar("select hidden from public.wishes where wish = 'a paper kite'") === 't');
    await parent.click('#owner-wishes tbody button');
    await parent.waitForFunction(() => document.querySelector('#owner-wishes tbody button').textContent === 'Hide', { timeout: 10000 });
    check('admin can unhide it', scalar("select hidden from public.wishes where wish = 'a paper kite'") === 'f');

    await parent.$eval('#owner-search', (n) => { n.value = ''; });
    await parent.click('#owner-reported');
    await parent.waitForFunction(() => document.querySelectorAll('#owner-wishes tbody tr').length === 1 && /puppy/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });
    const clearBtn = await parent.evaluateHandle(() => [...document.querySelectorAll('#owner-wishes tbody button')].find((b) => b.textContent === 'Clear reports'));
    await clearBtn.click();
    await parent.waitForFunction(() => /No wishes match/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });
    check('admin can clear reports', scalar('select count(*) from public.reports where resolved_at is null') === '0');
    await parent.click('#owner-reported');
    const viewBtn = await parent.evaluateHandle(() => [...document.querySelectorAll('#owner-boards tbody tr')].find((tr) => /Other Family/.test(tr.innerText)).querySelector('button'));
    await viewBtn.click();
    await parent.waitForFunction(() => /Showing wishes from Other Family/.test(document.getElementById('owner-board-filter').innerText) && /No wishes match/.test(document.getElementById('owner-wishes').innerText), { timeout: 10000 });
    check('board filter narrows the wishes table', true);
  } finally {
    await browser.close();
    server.close();
    psql(['-c', `drop database if exists ${DB}`], undefined, 'postgres');
  }

  if (failures.length) {
    console.error('Cloud UI tests failed: ' + failures.join(', '));
    process.exit(1);
  }
  console.log('Cloud UI tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
