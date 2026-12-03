# Architecture

Christmas Wish Board is a static HTML, CSS and vanilla JavaScript site on GitHub Pages, with a free Supabase project behind it. There is no build step, no paid API and no secret in the repo: `config.js` holds only the Project URL and the publishable key, and every table is protected by Row Level Security (RLS).

## Modes

`store.js` picks one of three modes when the page loads:

| Mode | When | What works |
| --- | --- | --- |
| `cloud` | Supabase is configured and `004_multi_family.sql` has been run | Private family boards, roles, community board |
| `legacy` | Supabase still has only the old single-board schema | Read-only view of the old board, plus a "run the update" notice |
| `local` | No config, Supabase unreachable, or the visitor chose "Use this device only" | Wishes in `localStorage` with the gentle on-device PIN |

## Files

- `index.html`, `styles.css`: markup and look. The page has three views: `#gate-main` (sign in, create, join), `#board-main` (the board) and `#community-main` (the public community board).
- `config.js`: Supabase Project URL and publishable key. These are public by design. Never put a `service_role` or `sb_secret_` key here.
- `validation.js`: field limits, first-name rules and the language filter. The same word list and normalising rules run on the server in `public._has_bad_words`.
- `board-ops.js`: pure list helpers for local edit, delete and clear.
- `links.js`: pure helpers for share links (`#join=CODE`), hash routes (`#community`, `#claim`, `#family`), magic-link redirect parameters and claim-code cleanup. Unit-tested in Node.
- `cloud.js`: data layer for family boards. Wraps Supabase Auth (magic link, email code, anonymous sign-in) and every RPC, and turns errors into kid-friendly text. No DOM access.
- `store.js`: facade that the UI calls. Chooses the mode, remembers the current board, and routes each action to `localStorage` or `cloud.js`.
- `family.js`: UI for the gate, board bar, family settings (share link, rotate, members, approvals, reports), claim dialog and community board.
- `app.js`: UI for the board itself: composer, cards, filters, grant, edit, delete, print, export. Role checks (`canPinWish`, `canGrantWish`, `isParentUnlocked`) decide which controls appear.
- `admin.js`: owner dashboard UI (`#admin`): totals, the Parents list (full emails and CSV), families table and a searchable, filterable wishes table. Pure helpers are unit-tested; rows are drawn with `textContent` only.
- `supabase/migrations/005_owner_dashboard.sql`: the owner dashboard database (see Owner dashboard). Run after 004.
- `supabase/migrations/006_admin_parents.sql`: the owner-only parents list. Run after 005. Reads emails from `auth.users` through an admin-checked RPC.
- `supabase/migrations/004_multi_family.sql`: the v2 database. Idempotent and self-contained, so it upgrades the old live schema (with or without 002 and 003) and also works on an empty project.
- `supabase/schema.sql`: generated from the bodies of 004, 005 and 006 by `npm run build:schema` (004's claim-code query is moved to the very end so it is the result the SQL Editor shows). A unit test fails if they drift.
- `supabase/migrations/002`, `003`: the old single-board files. They now refuse to run once 004 has been applied.
- `scripts/build-schema.mjs`: regenerates `schema.sql`.
- `tests/`: Node unit tests, SQL tests on throwaway Postgres, and two headless browser tests (see Testing).

## Data model (004)

- `boards`: id, name, `legacy_key` (only for the migrated "Carino Family" board), `created_by`.
- `board_members`: (board, user) with role `parent`, `kid` or `giver` and a first-name `display_name`. Kids and Secret Santas are Supabase anonymous users, so no email is stored for them.
- `board_secrets`: the share code for each board (128 random bits, 22 URL-safe characters). No client policy at all; parents read it through `board_get_share_code`.
- `board_claims`: SHA-256 hash of the one-time claim code for the migrated board, plus `used_at` and `used_by`.
- `wishes`: as before, plus `board_id`, `created_by`, `share_public`, `public_status` (`none`, `pending`, `approved`, `flagged`) and `report_count`.
- `grants`: as before, plus `board_id` and `granted_by_user`.
- `reports`: one row per reporter per wish, with an optional reason.
- `action_log`: per-user rate-limit log (rows older than 3 days are purged).
- `parent_settings`, `parent_sessions`, `pin_attempts`: legacy PIN tables. Kept with their data, RLS on, no grants, unused.

No column stores a surname, school, address, location or email. Email addresses live only in Supabase Auth (`auth.users`). The site never reads them except through `admin_parents`, which is limited to app admins and is used only by the owner dashboard Parents section.

## Security design

- **Who you are** comes from `auth.uid()`. Parents sign in with an email magic link (or the 6 digit code in the same email). Kids and Secret Santas use `signInAnonymously()`; their session stays in that browser.
- **What you can see** is decided by RLS on membership:
  - `boards`, `wishes`: members of that board only. Hidden wishes: parents only.
  - `board_members`: your own row, or every row if you are a parent of that board.
  - `grants`: parents of that board, or the Secret Santa who made the grant. Kids never match, so giver names and notes never reach a kid's browser, even through realtime.
  - `reports`: parents of that board.
  - `board_secrets`, `board_claims`, `action_log` and the legacy PIN tables have no client policy and no grants.
- **What you can change**: clients have `SELECT` only. Every write goes through a `SECURITY DEFINER` RPC with `set search_path = ''`, which checks the caller's role with `_require_role`, validates input on the server (first-name rules, length limits, language filter, no links or phone numbers in giver names and notes), and applies a per-user rate limit with `_rate_limit`.
- **Membership helpers** `is_board_member` and `is_board_parent` are `SECURITY DEFINER` so policies do not recurse.
- **Function privileges**: Supabase grants `EXECUTE` on new functions to `anon` and `authenticated` by default, so 004 revokes everything first and then grants each client RPC to `authenticated` only (`wishboard_version` and `public_wishes` also to `anon`). Internal `_` helpers are not callable from the API at all.
- **pgcrypto** is installed in `extensions`, and every call is written as `extensions.gen_random_bytes(...)` or `extensions.digest(...)`.
- **Joining** uses `join_board(code, role, first_name)`. Only `kid` or `giver` can be chosen; parents are made by `create_board`, `claim_board`, or a parent promoting a signed-in (non-anonymous) member. A wrong code returns `ok: false` instead of raising, so the attempt still counts towards the rate limit.
- **Rotating the share code** replaces it in `board_secrets`, so the old link stops working at once. Existing members keep their access; a parent can remove anyone from Family settings.
- **Community board**: a parent turns on "Share to community" (status `pending`), then approves it (`approved`). `public_wishes()` returns only the id, the first word of the name and the wish text, for approved, shared, not-hidden wishes. Editing an approved wish sends it back to `pending`. Each signed-in visitor can report a wish once; three open reports set it to `flagged`, which hides it until a parent reviews it.

### Rate limits (per user)

| Action | Limit |
| --- | --- |
| Create a board | 5 per day |
| Join a board | 10 per 10 minutes |
| Claim a board | 5 per 10 minutes |
| Pin a wish | 8 per 2 minutes, 60 per day |
| Grant a wish | 8 per 2 minutes |
| Report a wish | 5 per 10 minutes, 20 per day |

Supabase also limits anonymous sign-ins (30 per hour per IP by default) and auth emails.

## Owner dashboard (005)

A site-wide view for the site owner at `#admin`. It never uses a `service_role` key; it is ordinary RPCs that check an allowlist.

- `app_admins(user_id)` is the allowlist. RLS is on, there is no policy and no grant, so the API cannot read or change it. `admin_audit` (also RLS on, no policy) records moderation and Secret Santa reveals.
- `grant_app_admin(email)` and `revoke_app_admin(email)` are for the SQL Editor only (execute revoked from `public`, `anon`, `authenticated`). They look the email up in `auth.users` (non-anonymous accounts only) and are idempotent. The owner types their own email, so it is never in the repo.
- `admin_stats()`, `admin_boards(limit, offset, search)`, `admin_parents(limit, offset, search)` and `admin_wishes(limit, offset, search, board, status, community, hidden, reported, show_givers)` are `SECURITY DEFINER`, `set search_path = ''`, and call `_require_admin()` first, which raises "Not authorised." unless `auth.uid()` is in `app_admins`. Lists are limited to 200 rows per call and return `total_count` for paging. `anon` cannot execute them at all. `is_app_admin()` tells the site whether to show the dashboard link and reveals only the caller's own status.
- `admin_set_wish_hidden` and `admin_clear_reports` are the only writes. Both are admin-checked and logged. Clearing reports restores a wish that reports had hidden. Each `admin_parents` call is recorded in `admin_audit` as `list_parents`.
- What the dashboard shows and hides:
  - Kids: first name only (first word of the stored name).
  - Parent emails: the full address appears only in the Parents section (and its CSV), via `admin_parents`. That function is the only client-callable RPC that returns an unmasked email, and only after `_require_admin()` succeeds. The families table still shows abbreviated addresses (`d***@host`). Family settings, member lists, the community board, wishes, grants and realtime never include an email column or address.
  - Share codes, claim hashes and grant notes: never returned by any function.
  - Secret Santa names: hidden by default. The goal of the board is a surprise, and counts, status and moderation do not need names. A "Show Secret Santa names" toggle passes `p_show_givers = true` for support cases, and each such call is written to `admin_audit`.
- Admins get no special table access. They still cannot read a family's tables or share code through the normal API, and they cannot `SELECT` from `auth.users` directly.
- The page itself is only a client of those RPCs. The Parents section and its CSV button are inside `#owner-content`, which stays hidden until `is_app_admin()` is true. A non-admin, a signed-out visitor and an anonymous kid get a polite message and no data. The real check is on the server, so editing the page changes nothing. CSV values that start with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with a single quote so a spreadsheet will not treat them as a formula.

## Migrating the old board

004 creates one board named "Carino Family" with `legacy_key = 'carino-family-v1'`, moves every existing wish and grant into it and gives it a share code. It has no members until it is claimed:

- The last statement of 004 prints a one-time claim code in the SQL Editor. Only its SHA-256 hash is stored. Running 004 again before the board is claimed prints a fresh code and the previous one stops working. After the board is claimed, re-running prints no code.
- On the site, the grown-up signs in with their email, chooses "I have a claim code" and pastes it. `claim_board` locks the claim row, marks it used and makes the caller a parent. The code cannot be used again.
- Fallback: after signing in once, run `select public._assign_legacy_board_by_email('your email', 'YourFirstName');` in the SQL Editor. It is not callable from the website, and the email is typed only into the SQL Editor, never committed.

The old shared PIN is retired: email sign-in plus per-board roles replace it, and a 4 to 8 digit PIN shared by a public URL would be the weakest part of the new design. The PIN RPCs are dropped, but the PIN tables and their rows are kept, so nothing is lost. Device-only mode still uses its own on-device PIN.

## Auth redirects on GitHub Pages

The client uses supabase-js with `flowType: 'implicit'` and `detectSessionInUrl: true`, so a magic link that opens in a different browser or app still signs in (PKCE would need the same browser that asked for the link). `links.js` and `cloud.js` also handle `?code=` (PKCE) and `?token_hash=` links, and show a friendly message for `#error_code=otp_expired`. Share codes live in the URL hash so they are never sent to GitHub's servers. The redirect URL is the site root, which must be in Auth > URL Configuration.

## Patterns

- Keep UI (`app.js`, `family.js`), data (`store.js`, `cloud.js`) and rules (`validation.js`, `links.js`, SQL) apart. New features land in the matching file.
- New RPCs: `SECURITY DEFINER` only when needed, `set search_path = ''`, schema-qualified names, `_require_role` first, `_rate_limit` for anything a stranger could spam, then revoke from `public, anon` and grant to `authenticated`.
- Change the database by editing the relevant numbered migration (004, 005 or 006; each must stay idempotent), then run `npm run build:schema`. Add a new numbered file rather than changing a migration Don may already have run.

## Testing

- `npm test`: Node unit tests for validation, local list helpers, links, the cloud error mapping, the schema sync, pgcrypto pinning, admin CSV escaping, and a scan for secrets, personal emails and em-dashes.
- `npm run test:sql`: throwaway Postgres databases that mimic Supabase (anon and authenticated roles, Supabase-style default grants, `auth.uid()` from `request.jwt.claims`, pgcrypto only in `extensions`). Scenarios: the live v1 state (original + 002 + 003 + sample data) then 004 twice; original only then 004; fresh `schema.sql` twice; claim by email; the old v1 RPCs before 004; and 002 or 003 refusing to run after 004. `tests/sql/v2-assertions.sql` switches between users and roles to check isolation, hidden giver names, the public view, rotation, single-use claims, rate limits and that migrated data is unchanged.
- `tests/sql/admin-assertions.sql` (scenario A, 005 and 006 run twice on top of the migrated v1 data): anon and non-admins are denied everywhere, clients cannot call or read the admin helpers and tables, counts and masking are exact, `admin_parents` returns full emails only to an app admin, no email appears in any other admin RPC or in member lists or the community board, there is no email column on a public table, clients cannot `SELECT` from `auth.users`, share codes, claim hashes and notes never appear, the giver toggle is logged, moderation works and is logged, revoke and re-grant work.
- `npm run test:ui`: `ui-local.mjs` checks device-only mode. `ui-cloud.mjs` serves a stubbed Supabase client (`tests/fake-supabase.js`) whose RPCs run against a throwaway database built from the real SQL, then walks through legacy read-only mode, claim, join as kid and as Secret Santa, grant, community approval, report, rotation, a second family, and the owner dashboard (refusal for non-admins, no emails in the refused page, totals matching the database, full emails only in the Parents table, abbreviated emails in the families table, filters, hide and clear reports).
- CI runs all of these on every push. Nothing in the tests talks to the live project.

## Conventions

- Kid-safe copy. No em-dashes in UI text.
- No hardcoded secrets, no analytics, no paid APIs.
- Run the tests before committing.


## Secrets

This repository must never contain secret API keys, tokens, private keys or service-role credentials.

- `config.js` holds only the Supabase Project URL and the publishable (anon) key. Those values are public by design and are protected by Row Level Security. Never add a `service_role`, `sb_secret` or other secret key to this repo.
- Don's personal email must not appear in the source. Use a GitHub noreply author address for commits.
- Do not commit `.env`, `local.properties`, `*.pem`, `*.key`, `secrets.*` or `supabase/.temp/`. See `.gitignore`.
- CI runs gitleaks, and `npm test` also scans for secrets and personal emails. If a real secret is found in git history, rotate it; do not rewrite history without Don's confirmation.
