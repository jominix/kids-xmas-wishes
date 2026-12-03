'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Links = require('../links.js');
const Cloud = require('../cloud.js');
const AdminLogic = require('../admin.js');

const root = join(__dirname, '..');
const CODE = 'Ab3_-xYz0123456789abcd';

test('parseRoute reads join, community, claim and family hashes', () => {
  assert.deepEqual(Links.parseRoute({ hash: '#join=' + CODE, search: '' }), { view: 'join', joinCode: CODE });
  assert.equal(Links.parseRoute({ hash: '#community', search: '' }).view, 'community');
  assert.equal(Links.parseRoute({ hash: '#claim', search: '' }).view, 'claim');
  assert.equal(Links.parseRoute({ hash: '#family', search: '' }).view, 'gate');
  assert.equal(Links.parseRoute({ hash: '', search: '' }).view, 'board');
});

test('parseRoute spots magic link redirects (implicit, PKCE, token hash)', () => {
  assert.equal(Links.parseRoute({ hash: '#access_token=a&refresh_token=b&type=magiclink', search: '' }).authTokens, true);
  assert.equal(Links.parseRoute({ hash: '', search: '?code=abc' }).authCode, 'abc');
  const th = Links.parseRoute({ hash: '', search: '?token_hash=xyz&type=email' });
  assert.equal(th.tokenHash, 'xyz');
  assert.equal(th.tokenType, 'email');
});

test('parseRoute turns auth errors into friendly text', () => {
  const r = Links.parseRoute({ hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired', search: '' });
  assert.match(r.authError, /expired or was already used/);
  assert.doesNotMatch(r.authError, /\u2014/);
});

test('normalizeShareCode accepts bare codes and full links, rejects junk', () => {
  assert.equal(Links.normalizeShareCode(CODE), CODE);
  assert.equal(Links.normalizeShareCode('  ' + CODE + ' '), CODE);
  assert.equal(Links.normalizeShareCode('https://jominix.github.io/kids-xmas-wishes/#join=' + CODE), CODE);
  assert.equal(Links.normalizeShareCode('short'), '');
  assert.equal(Links.normalizeShareCode('<script>alert(1)</script>'), '');
  assert.equal(Links.normalizeShareCode(''), '');
});

test('normalizeClaimCode strips dashes and spaces and needs 32 hex chars', () => {
  const raw = '0394-0308-be1f-904e-53a5-3cf6-7a5e-73d8';
  assert.equal(Links.normalizeClaimCode(raw), '03940308BE1F904E53A53CF67A5E73D8');
  assert.equal(Links.normalizeClaimCode('0394 0308'), '');
});

test('buildShareLink keeps the code in the hash on GitHub Pages paths', () => {
  const loc = { origin: 'https://jominix.github.io', pathname: '/kids-xmas-wishes/index.html' };
  assert.equal(Links.buildShareLink(loc, CODE), 'https://jominix.github.io/kids-xmas-wishes/#join=' + CODE);
  assert.equal(Links.siteBase({ origin: 'https://jominix.github.io', pathname: '/kids-xmas-wishes/' }), 'https://jominix.github.io/kids-xmas-wishes/');
});

test('isValidEmail is a light sanity check', () => {
  assert.equal(Links.isValidEmail('a@b.co'), true);
  assert.equal(Links.isValidEmail('nope'), false);
});

test('cloud errorMessage maps setup and auth problems to friendly text', () => {
  assert.equal(Cloud.errorMessage({ code: 'PGRST202', message: 'Could not find the function public.board_wishes' }), Cloud.UPDATE_NEEDED);
  assert.match(Cloud.errorMessage({ message: 'Anonymous sign-ins are disabled' }), /anonymous sign-ins/);
  assert.match(Cloud.errorMessage({ message: 'Email address not authorized' }), /email sending/);
  assert.match(Cloud.errorMessage({ status: 429, message: 'email rate limit exceeded' }), /wait a minute/);
  assert.equal(Cloud.errorMessage({ message: 'Slow down a little. Please wait a few minutes and try again.' }), 'Slow down a little. Please wait a few minutes and try again.');
  assert.match(Cloud.errorMessage({ message: 'permission denied for function board_wishes' }), /do not have access/);
});

test('normalizeBoardWish hides nothing extra and keeps giver fields null for kids', () => {
  const kidView = Cloud.normalizeBoardWish({
    id: '1', name: 'Mia', age: 6, wish: 'a puppy', why: '', avatar: '🐻', created_at: 'x',
    received: false, hidden: false, is_granted: true, share_public: true, public_status: 'pending',
    report_count: 0, grant_id: null, granted_by: null, grant_note: null, grant_mine: false,
  });
  assert.equal(kidView.grant.grantedBy, '');
  assert.equal(kidView.grant.mine, false);
  assert.equal(kidView.publicStatus, 'pending');
  const open = Cloud.normalizeBoardWish({ id: '2', name: 'Al', wish: 'kite', is_granted: false });
  assert.equal(open.grant, null);
  assert.equal(open.publicStatus, 'none');
});

test('createCloud wraps RPC errors and join failures', async () => {
  const calls = [];
  const client = {
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === 'join_board') return { data: { ok: false, message: 'That board code did not work.' }, error: null };
      if (name === 'board_wishes') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      return { data: [], error: null };
    },
    auth: { async getSession() { return { data: { session: null } }; } },
  };
  const cloud = Cloud.createCloud(client);
  await assert.rejects(cloud.joinBoard(CODE, 'kid', 'Mia'), /did not work/);
  await assert.rejects(cloud.wishes('b'), (err) => err.updateNeeded === true);
  await cloud.addWish('b', { name: ' Mia ', age: '', wish: ' kite ', why: '', avatar: '⭐' });
  const add = calls.find((c) => c[0] === 'board_add_wish')[1];
  assert.deepEqual(add, { p_board: 'b', p_wish: 'kite', p_name: 'Mia', p_age: null, p_why: '', p_avatar: '⭐' });
});

test('schema.sql is generated from 004, 005 and 006 (same bodies)', async () => {
  const { buildSchema } = await import('../scripts/build-schema.mjs');
  assert.equal(readFileSync(join(root, 'supabase/schema.sql'), 'utf8'), buildSchema());
});

test('every pgcrypto call in 004 is pinned to extensions', () => {
  let total = 0;
  ['004_multi_family.sql', '005_owner_dashboard.sql', '006_admin_parents.sql'].forEach((f) => {
    const sql = readFileSync(join(root, 'supabase/migrations/' + f), 'utf8');
    const calls = sql.match(/[\w.]*\b(gen_random_bytes|digest|crypt|gen_salt|hmac)\s*\(/g) || [];
    calls.forEach((c) => assert.match(c, /^extensions\./, f + ': ' + c));
    total += calls.length;
  });
  assert.ok(total > 0);
});

test('no secrets, owner email or em-dashes in shipped files', () => {
  const files = ['index.html', 'app.js', 'family.js', 'cloud.js', 'links.js', 'store.js', 'admin.js', 'config.js',
    'supabase/schema.sql', 'supabase/migrations/004_multi_family.sql', 'supabase/migrations/005_owner_dashboard.sql',
    'supabase/migrations/006_admin_parents.sql', 'README.md', 'ARCHITECTURE.md'];
  files.forEach((f) => {
    const text = readFileSync(join(root, f), 'utf8');
    assert.doesNotMatch(text, /service_role\s*[:=]|sb_secret_[A-Za-z0-9]/, f + ' has a secret');
    assert.doesNotMatch(text, /@(gmail|outlook|hotmail|yahoo|icloud)\./i, f + ' mentions a personal email');
  });
  ['index.html', 'app.js', 'family.js', 'cloud.js', 'links.js', 'store.js', 'admin.js'].forEach((f) => {
    assert.doesNotMatch(readFileSync(join(root, f), 'utf8'), /\u2014/, f + ' has an em-dash');
  });
});

test('parseRoute knows the owner dashboard hash', () => {
  assert.equal(Links.parseRoute({ hash: '#admin', search: '' }).view, 'admin');
});

test('adminWishArgs maps dashboard filters to RPC arguments', () => {
  assert.deepEqual(Cloud.adminWishArgs({}), {
    p_limit: 50, p_offset: 0, p_search: null, p_board: null, p_status: null,
    p_community: null, p_hidden: null, p_reported: null, p_show_givers: false,
  });
  const args = Cloud.adminWishArgs({
    limit: 25, offset: 50, search: '  kite ', board: 'b1', status: 'granted', community: 'flagged',
    hidden: 'visible', reportedOnly: true, showGivers: true,
  });
  assert.equal(args.p_search, 'kite');
  assert.equal(args.p_hidden, false);
  assert.equal(Cloud.adminWishArgs({ hidden: 'hidden' }).p_hidden, true);
  assert.equal(args.p_reported, true);
  assert.equal(args.p_show_givers, true);
  assert.equal(args.p_offset, 50);
});

test('admin calls return rows with the total and surface refusals politely', async () => {
  const client = {
    async rpc(name) {
      if (name === 'admin_boards') return { data: [{ total_count: '7', name: 'A' }], error: null };
      if (name === 'admin_wishes') return { data: [], error: null };
      if (name === 'admin_parents') return { data: [{ total_count: '2', email: 'a@example.test' }], error: null };
      if (name === 'is_app_admin') return { data: null, error: { message: 'Not authorised.' } };
      return { data: null, error: null };
    },
    auth: {},
  };
  const cloud = Cloud.createCloud(client);
  assert.deepEqual(await cloud.adminBoards(25, 0, ''), { rows: [{ total_count: '7', name: 'A' }], total: 7 });
  assert.deepEqual(await cloud.adminWishes({}), { rows: [], total: 0 });
  assert.deepEqual(await cloud.adminParents(25, 0, ''), { rows: [{ total_count: '2', email: 'a@example.test' }], total: 2 });
  await assert.rejects(cloud.isAdmin(), /not authorised to view this page/);
});

test('admin page helpers', () => {
  assert.equal(AdminLogic.pageRange(0, 0, 25), 'Nothing to show');
  assert.equal(AdminLogic.pageRange(60, 25, 25), '26 to 50 of 60');
  assert.equal(AdminLogic.pageRange(30, 25, 25), '26 to 30 of 30');
  assert.equal(AdminLogic.statusLabel('granted'), 'Being granted');
  assert.equal(AdminLogic.communityLabel('flagged', true), 'Reported and hidden');
  assert.equal(AdminLogic.communityLabel('none', false), 'Not shared');
  const cards = AdminLogic.statCards({ total_users: 8, anonymous_users: 6, parents_with_email: 2 });
  assert.equal(cards.find((c) => c.label === 'Total users').value, 8);
  assert.equal(cards.find((c) => c.label === 'Parents with email').value, 2);
  assert.equal(cards.find((c) => c.label === 'Kids and Secret Santas').value, 6);
});

test('005 never returns share codes, claim hashes or grant notes', () => {
  const sql = readFileSync(join(root, 'supabase/migrations/005_owner_dashboard.sql'), 'utf8');
  assert.doesNotMatch(sql, /share_code|code_hash|\.note\b/);
  assert.match(sql, /_require_admin\(\)/);
});

test('006 parents list is admin-gated and does not touch share codes or notes', () => {
  const sql = readFileSync(join(root, 'supabase/migrations/006_admin_parents.sql'), 'utf8');
  assert.match(sql, /_require_admin\(\)/);
  assert.match(sql, /security definer/i);
  assert.match(sql, /search_path = ''/);
  assert.match(sql, /revoke all on function public\.admin_parents/);
  assert.match(sql, /grant execute on function public\.admin_parents[^;]+ to authenticated/);
  assert.doesNotMatch(sql, /share_code|code_hash|grant_note|\.note\b/);
});

test('admin page helpers format roles and escape CSV formula injection', () => {
  assert.equal(AdminLogic.roleSummary([]), 'No board yet');
  assert.equal(AdminLogic.roleSummary([{ role: 'parent', board_name: 'Carino Family' }]), 'Parent on Carino Family');
  assert.equal(
    AdminLogic.roleSummary([
      { role: 'parent', board_name: 'Carino Family' },
      { role: 'giver', board_name: 'Other Family' },
    ]),
    'Parent on Carino Family; Secret Santa on Other Family',
  );
  assert.equal(AdminLogic.csvEscape(null), '""');
  assert.equal(AdminLogic.csvEscape('ok'), '"ok"');
  assert.equal(AdminLogic.csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(AdminLogic.csvEscape('=CMD()'), '"\'=CMD()"');
  assert.equal(AdminLogic.csvEscape('+1+1'), '"\'+1+1"');
  assert.equal(AdminLogic.csvEscape('-1+1'), '"\'-1+1"');
  assert.equal(AdminLogic.csvEscape('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(AdminLogic.csvEscape('\t=CMD()'), '"\'\t=CMD()"');
  const csv = AdminLogic.parentsToCsv([
    {
      email: '=1+1@evil.test',
      display_name: 'Pat',
      first_seen_at: '2026-12-01T00:00:00+11:00',
      last_sign_in_at: '2026-12-04T08:00:00+11:00',
      boards: [{ role: 'parent', board_name: 'Other Family' }],
    },
  ]);
  assert.match(csv, /^"Email","Name","First seen","Last sign-in","Board role"\r\n/);
  assert.match(csv, /"'=1\+1@evil\.test"/);
  assert.match(csv, /"Pat"/);
  assert.match(csv, /"Parent on Other Family"/);
  assert.doesNotMatch(csv, /(?<=^|,)=/m);
  assert.equal(AdminLogic.csvFileName(new Date('2026-12-03T14:00:00Z')), 'wishboard-parents-2026-12-04.csv');
  assert.equal(AdminLogic.formatDateTime('not-a-date'), '');
  assert.match(AdminLogic.formatDateTime('2026-12-04T08:00:00+11:00'), /4 Dec 2026/);
});
