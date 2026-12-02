// Regenerates supabase/schema.sql from the shared body of 004_multi_family.sql.
// Usage: node scripts/build-schema.mjs        (write)
//        node scripts/build-schema.mjs --check (exit 1 if out of date)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '-- ==== SHARED BODY';
const HEADER = `-- Wish Board v2: full setup for a NEW Supabase project.
--
-- Run this whole file once in the Supabase SQL Editor. It is generated from
-- supabase/migrations/004_multi_family.sql (same body), so it is also safe to
-- run on an existing board. Do not edit below the marker by hand: edit 004 and
-- run "npm run build:schema".
--
-- Privacy: no email address, surname, school or location is stored by this file.
`;

export function sharedBody(sql) {
  const i = sql.indexOf(MARKER);
  if (i < 0) throw new Error('Shared body marker not found');
  return sql.slice(i);
}

export function buildSchema() {
  const migration = readFileSync(join(root, 'supabase/migrations/004_multi_family.sql'), 'utf8');
  return HEADER + sharedBody(migration);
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
    console.log('schema.sql matches 004_multi_family.sql');
  } else {
    writeFileSync(target, next);
    console.log('Wrote supabase/schema.sql');
  }
}
