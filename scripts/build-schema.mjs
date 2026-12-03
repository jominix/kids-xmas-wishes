// Regenerates supabase/schema.sql from the shared bodies of the migrations
// (004, then 005, then 006). The claim-code query that ends 004 is moved to the
// very end so it is the result the SQL Editor shows.
// Usage: node scripts/build-schema.mjs        (write)
//        node scripts/build-schema.mjs --check (exit 1 if out of date)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '-- ==== SHARED BODY';
const END_MARKER = '-- ==== END SHARED BODY';
const CLAIM_QUERY = /\n-- Last result: the one-time claim code[^\n]*\nselect \* from public\._issue_legacy_claim_code\(\);\n?/;
const HEADER = `-- Wish Board v2: full setup for a NEW Supabase project.
--
-- Run this whole file once in the Supabase SQL Editor. It is generated from
-- supabase/migrations/004_multi_family.sql, 005_owner_dashboard.sql and
-- 006_admin_parents.sql (same bodies, in order), so it is also safe to run on an
-- existing board. Do not edit below the marker by hand: edit the migrations and
-- run "npm run build:schema".
--
-- After running it, to use the owner dashboard: sign in on the site once, then
-- run  select public.grant_app_admin('your email');  and open the site with #admin.
--
-- Privacy: no email address, surname, school or location is stored in wish board
-- tables. Parent emails live only in auth.users and are returned only by
-- admin_parents, which is limited to app admins.
`;

export function sharedBody(sql) {
  const i = sql.indexOf(MARKER);
  if (i < 0) throw new Error('Shared body marker not found');
  const j = sql.indexOf(END_MARKER);
  return j < 0 ? sql.slice(i) : sql.slice(i, j);
}

export function buildSchema() {
  const read = (f) => readFileSync(join(root, 'supabase/migrations/' + f), 'utf8');
  const first = sharedBody(read('004_multi_family.sql'));
  if (!CLAIM_QUERY.test(first)) throw new Error('Claim-code query not found at the end of 004');
  const second = sharedBody(read('005_owner_dashboard.sql'));
  const third = sharedBody(read('006_admin_parents.sql'));
  const claim = '\n-- Last result: the one-time claim code for the migrated board (if any).\nselect * from public._issue_legacy_claim_code();\n';
  return HEADER + first.replace(CLAIM_QUERY, '\n') + '\n' + second.replace(/\s+$/, '\n') + '\n' + third.replace(/\s+$/, '\n') + claim;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = join(root, 'supabase/schema.sql');
  const next = buildSchema();
  if (process.argv.includes('--check')) {
    const current = readFileSync(target, 'utf8');
    if (current !== next) {
      console.error('supabase/schema.sql is out of date. Run: npm run build:schema');
      process.exit(1);
    }
    console.log('schema.sql matches migrations 004, 005 and 006');
  } else {
    writeFileSync(target, next);
    console.log('Wrote supabase/schema.sql');
  }
}
