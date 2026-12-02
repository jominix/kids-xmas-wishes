# Christmas Wish Board

A festive, kid-friendly place for children to pin Christmas gift wishes. It is a single-page site (HTML, CSS, and vanilla JavaScript) with no build step and no paid APIs.

Live site (GitHub Pages): https://jominix.github.io/kids-xmas-wishes/

A free Supabase project is connected in `config.js` (Project URL and publishable key only). After `supabase/schema.sql` is run in the Supabase SQL Editor, wishes and Secret Santa grants sync across every phone, tablet, and computer that opens the site. Later parent-mode features ship as additive files in `supabase/migrations/`. Run any new migration in the SQL Editor as well. If a new function has not been applied yet, the site stays up and asks a grown-up to run the update, rather than crashing.

## Features

- Pin a wish with a first name or nickname only, an optional age, the gift, an optional festive icon, and an optional "why I want it".
- Colourful note cards on a Christmas board, falling snow, twinkling lights, and a live countdown to Christmas in Australia/Sydney time.
- Filter the board by child, still-open wishes, Secret Santa grants, received gifts, or (in parent mode) hidden wishes.
- Anyone can press **Grant this wish**, enter their name (or "Secret Santa") and an optional note, and leave a public badge that says "Being granted by a Secret Santa" so others do not double up.
- The granter's name and note stay hidden on the kid view, and are visible only in parent mode, so the surprise is kept. On the shared board they are stored in a separate table with no public read access, not just hidden in the page.
- The granter (from the same browser) or a parent can undo a grant. In parent mode, a parent can edit any wish (name, age, gift, icon, and why), hide it from the public board, delete one wish, or clear the whole list after a two-step confirmation (including typing CLEAR). Parents can also mark a wish as received, export or import the list, and change the PIN.
- Parent mode is locked with a 4 to 8 digit PIN. On this device only, the PIN is stored as a salted PBKDF2 hash in `localStorage`. On the shared board, it is stored as a bcrypt hash in the database, and a short-lived session token is used after unlock.
- Export and import the wish list as JSON, plus a print / share list view (print the page or copy it as text). On the shared board, import can merge wishes; replacing the whole board is disabled so a file cannot wipe the family list.
- A basic language filter, first-name checks, length limits, and a short per-browser cooldown between posts. The shared board also has simple server-side rate limits.
- Works on mobile, including Android phones. Device-only mode still works offline once the page has loaded (fonts from Google Fonts need a network on first visit). The shared board needs a network.

## How to use

1. Open `index.html` in a browser, or visit the GitHub Pages URL.
2. Kids fill in the Pin a wish form. First name or nickname only.
3. Anyone who wants to give a gift taps **Grant this wish** and leaves a name or "Secret Santa". The card then shows the Secret Santa badge.
4. A parent chooses **Set parent PIN** the first time, then **Parent mode** after that, to see granter names, edit or delete wishes, clear the whole list, mark gifts as received, or export the list.

## Privacy

This board is meant for a family, not a public internet noticeboard.

- Ask for a first name or nickname only. The form warns kids not to enter a surname, address, or school, and it blocks some of those details.
- Until a shared board is connected, wishes live in `localStorage` on this browser and this device. Opening the GitHub Pages URL does not publish anyone's wishes.
- After a shared board is connected, wish text is stored in your Supabase project so it can appear on every device. Secret Santa names and notes are stored in a separate `grants` table. The public API and realtime feed only see that a wish "is granted", not who granted it. Parents read those names through a PIN-protected function.
- The parent PIN is a gentle lock so kids do not delete wishes or peek at Secret Santa names. A 4 to 8 digit PIN is not strong security.
- There are no analytics. The only optional public values in the site are a Supabase Project URL and the anon public key, which are designed to be public and are protected by Row Level Security. Never add the `service_role` key to this repo or to `config.js`.

## Storage modes

**This device only.** If `config.js` has empty Supabase values, or the shared board cannot be reached, the site uses `localStorage`. A grant made on one phone will not show up on another unless you export and import the list. Parent edit, delete, and clear-all work the same way on this path.

**Shared board (ready to switch on).** When `config.js` has a Project URL and anon key, the site uses Supabase with realtime updates. Kids and Secret Santas on different devices see the same board. If the config is missing or the shared board cannot be reached, the site falls back to this-device-only storage so the page keeps working.

## Turn on the shared board (what Don needs to do)

No Supabase or Firebase account is signed in on the project machine, and this work does not create one. To make the live site sync across devices, Don needs a free Supabase project and two public values.

1. Open [https://supabase.com](https://supabase.com) and create a free account (email sign-up is fine).
2. Click **New project**. Pick an organisation, a project name such as `kids-xmas-wishes`, a strong database password (keep this private, it is not used by the website), and a region close to Australia if you can (Singapore or Sydney if it is offered). Use the Free plan. Wait until the project finishes setting up.
3. In the project, open **SQL Editor**, start a new query, paste the whole contents of [`supabase/schema.sql`](supabase/schema.sql), and press **Run**. This creates the tables, Row Level Security policies, and the parent-PIN functions. If the project already has the original schema, do not paste `schema.sql` again. Run [`supabase/migrations/003_fix_pgcrypto_schema.sql`](supabase/migrations/003_fix_pgcrypto_schema.sql) in the SQL Editor instead. That one file fixes Set parent PIN (pgcrypto lives in the `extensions` schema on Supabase) and adds parent edit, delete, and clear-all. You do not also need to run `002_parent_edit_delete.sql` if you run 003, even if 002 was never applied.
4. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key. Do not copy the `service_role` key, and do not send that key in chat or commit it.
5. Send those two values, or paste them into `config.js` like this and push to `main`:

```javascript
window.WISHBOARD_CONFIG = {
  supabaseUrl: 'https://YOUR_PROJECT.supabase.co',
  supabaseAnonKey: 'YOUR_ANON_KEY',
};
```

6. After GitHub Pages updates, open the live site on two devices (or two browsers). Pin a wish in one, grant it, and check that the other shows the new card and the "Being granted by a Secret Santa" badge. Then unlock parent mode and confirm the granter name appears only there.

The first parent who uses **Set parent PIN** on the shared board sets the PIN for the whole family, on every device.

## Abuse safeguards

- Length limits on names, wishes, reasons, and notes, in the form and in the database.
- The existing language filter, plus first-name checks that reject addresses, schools, and extra words.
- A short per-browser cooldown (about 15 seconds between wishes, 8 seconds between grants).
- On the shared board, extra server-side caps (for example a handful of wishes or grants every couple of minutes, and a daily ceiling) so a public URL is harder to flood.
- Parents can edit a wish, hide it from the public board, delete one wish, or clear the whole list.

## Run locally

No install or build is required. You can open `index.html` directly, or serve the folder:

```bash
python3 -m http.server 8080 --directory .
```

Then visit http://localhost:8080/

## Deploy on GitHub Pages

This repo is set up to publish from the `main` branch root. The site is served at https://jominix.github.io/kids-xmas-wishes/

## Limitations

- Until a shared Supabase project is connected, wishes and Secret Santa grants stay on one device unless you export or import them.
- The GitHub Pages URL is public. Once the shared board is on, anyone who finds the link can pin or grant a wish. The safeguards above help, and parents can hide or delete anything unwanted. This is still a family board, not a locked-down private network.
- The language filter is basic and English-only. It can miss creative spellings and may occasionally be too strict.
- In device-only mode, clearing site data, using a private window, or switching browsers will look like an empty board.
- A determined person could still inspect a public wish, or try to guess a short PIN. The PIN is a courtesy lock, not encryption.


## Tests

```bash
npm test
npm run test:sql    # needs a local Postgres (or DATABASE_URL)
npm run test:ui     # needs Google Chrome or Chromium
```

`npm test` is a small Node test runner for validation and the local list helpers. The SQL script uses throwaway databases that install pgcrypto only in the `extensions` schema, like Supabase. It reproduces the missing `gen_salt` error on the original schema, applies `003_fix_pgcrypto_schema.sql` twice, and also checks a fresh install from `schema.sql`. It covers PIN set, verify, and change, plus add, update, hide, delete, and clear-all. The UI script opens the site in a headless browser, forces device-only mode, and checks parent edit, delete, and clear-all against `localStorage`. GitHub Actions runs the Node tests, the SQL tests (Postgres service), and the UI tests on each push.

## License

Personal / family use. Feel free to fork and adapt.
