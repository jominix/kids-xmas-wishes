# Architecture

Christmas Wish Board is a static HTML, CSS, and vanilla JavaScript site. There is no build step and no paid APIs. The live site is GitHub Pages. A free Supabase project holds the shared board. If that project is missing, or a required function is not in the database yet, the page keeps working with `localStorage` on this device.

## Folder structure

- `index.html`, `styles.css`: page markup and look.
- `config.js`: public Supabase Project URL and publishable (anon) key only. Never put a `service_role` or other secret here.
- `validation.js`: shared field limits, name checks, and the language filter. Used by the form, parent edits, import sanitising, and tests.
- `board-ops.js`: pure list helpers for edit, delete, and clear-all. The localStorage path uses these so device-only mode matches the shared board.
- `store.js`: data layer. Chooses shared Supabase RPCs or the localStorage fallback, handles parent session tokens, cooldowns, and realtime refresh.
- `app.js`: UI only. Renders the board, dialogs, and parent mode controls, then calls `WishboardStore`.
- `supabase/schema.sql`: full schema for a fresh project (tables, RLS, grants, and RPCs). pgcrypto is created in the `extensions` schema, and PIN functions call `extensions.crypt` / `extensions.gen_salt`.
- `supabase/migrations/`: additive, idempotent SQL for projects that already ran an earlier schema. Run new files in the Supabase SQL Editor. This repo cannot apply them, because there is no `service_role` key. On an existing project, `003_fix_pgcrypto_schema.sql` is the one file to run: it fixes the PIN functions and includes the parent edit, delete, and clear-all RPCs from 002, so 002 does not also need to be run.
- `tests/`: Node unit tests for validation and local list helpers, a headless-browser check of the localStorage UI, and a SQL script that exercises parent RPCs on a throwaway Postgres database.

## Patterns

- Keep UI, domain rules, and storage separate. New features should land in the matching file rather than growing `app.js` with storage or validation logic.
- Parent actions on the shared board go through PIN-gated `SECURITY DEFINER` RPCs. Each of those functions checks a short-lived parent session with `public._require_parent`. New parent RPCs use `set search_path = ''` and schema-qualify every relation. Grant `EXECUTE` only to `anon` and `authenticated`. Revoke it from `PUBLIC` on new helper functions.
- Wish validation on the server lives in `public._prepare_wish` and is shared by `add_wish` and `parent_update_wish`, so insert and edit stay in sync. The browser also runs the language filter before calling the RPC.
- The `grants` table has no public `SELECT` policy. Deleting a wish also deletes its grant row (`ON DELETE CASCADE`, and the parent delete/clear RPCs remove grant rows first).
- If `parent_update_wish` or `parent_clear_wishes` is missing from the schema cache, the UI shows a plain message asking a grown-up to run the update in Supabase, and does not crash.

## Conventions

- Kid-safe copy. Do not use em-dashes in UI text.
- No hardcoded secrets, no analytics, no paid APIs.
- Run `npm test` (and `npm run test:sql` plus `npm run test:ui` when Postgres or Chrome is available) before committing.
