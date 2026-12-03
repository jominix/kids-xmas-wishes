# Christmas Wish Board

A festive, kid-friendly place for children to pin Christmas gift wishes and for family Secret Santas to grant them. It is a single-page site (HTML, CSS and vanilla JavaScript) with no build step and no paid APIs.

Live site (GitHub Pages): https://jominix.github.io/kids-xmas-wishes/

## Features

- **Private family boards.** A grown-up signs in with an email link and creates a board. Each board has its own share link with a long random code. Only people with the link can join.
- **Roles.** Parents edit, hide, delete, mark received, approve, manage members and make a new share link. Kids join with the link and a first name (no email) and pin wishes. Secret Santas join the same way and grant wishes. Kids only ever see "Being granted by a Secret Santa"; giver names and notes are visible only to parents and to the giver.
- **Community board (optional).** A parent can share a single wish. It appears on the public community board only after the parent approves it, and shows only the first name and the wish. Anyone can report a wish; after three reports it is hidden until its family reviews it.
- Colourful note cards, falling snow, twinkling lights and a live countdown to Christmas in Sydney time.
- Filters by child, still open, Secret Santa, received and (for parents) hidden.
- Print or copy the list, and export it as JSON.
- First-name checks, length limits, a language filter in the browser and on the server, and per-user rate limits on the server.
- **This device only** mode still works without any account: wishes stay in this browser, with a gentle on-device PIN for parent mode.

## How to use

1. A grown-up opens the site, enters their email under **Grown-ups**, and taps the sign-in link in the email (or types the code, if the email shows one).
2. They create a board, then open **Family settings** and copy the share link.
3. Kids open the link, type a first name, choose **A kid who wants to pin wishes**, and pin their wishes.
4. Secret Santas open the same link, choose **A Secret Santa who grants wishes**, and grant a wish.
5. Parents use the buttons on each card, and **Family settings** for members, the share link, community approvals and reports.

## Setup for the live board (Don)

The steps are in the order to do them. Everything is free.

1. **URL settings.** Supabase dashboard > Authentication > URL Configuration. Set **Site URL** to `https://jominix.github.io/kids-xmas-wishes/` and add the same address under **Redirect URLs**.
2. **Anonymous sign-ins.** Authentication > Sign In / Providers. Turn on **Allow anonymous sign-ins** (kids and Secret Santas join this way, with no email). Leave CAPTCHA off; the site does not send CAPTCHA tokens.
3. **Email.** Authentication > Sign In / Providers > Email should be on (it is by default).
   - The built-in email service only sends to people in your Supabase organization, and only about 2 emails an hour. That is fine for you, but other parents will see "Email address not authorized".
   - To let other parents sign in, add free custom SMTP under Authentication > Emails > SMTP Settings, for example Resend or Brevo (both have free tiers).
   - Optional: in Authentication > Emails > Templates > Magic Link, add `Your code: {{ .Token }}` to the email so people can type the 6 digit code instead of tapping the link.
4. **Run the update.** Open the SQL Editor, paste the whole of [`supabase/migrations/004_multi_family.sql`](supabase/migrations/004_multi_family.sql) and press **Run**. It is safe to run again. Do not run 002 or 003 after it.
5. **Copy the claim code.** The result panel shows one row: `Carino Family | XXXX-XXXX-... | Copy this code now...`. Copy the code. It is shown once, works once, and is stored only as a hash. If you lose it before using it, run the file again to get a new one.
6. **Claim the board.** Open the site, sign in with your email, tap **I have a claim code**, paste the code and your first name. You are now the parent of "Carino Family", with every existing wish and grant.
   - Alternative without a code: after signing in once, run `select public._assign_legacy_board_by_email('your email', 'YourFirstName');` in the SQL Editor.
7. **Share.** Open **Family settings**, copy the link and send it to the family.

The old shared parent PIN is retired. Parents are now whoever signed in with email and owns or was promoted on the board. The old PIN data is kept in the database, untouched, but nothing uses it.

Optional tidy-up: anonymous users who never come back can be deleted after a while, for example in the SQL Editor:
`delete from auth.users where is_anonymous and created_at < now() - interval '60 days';`
(This also removes them from boards.)

## Owner dashboard (Don)

A site-wide view of users, families and wishes, at https://jominix.github.io/kids-xmas-wishes/#admin

1. In the SQL Editor, run the whole of [`supabase/migrations/005_owner_dashboard.sql`](supabase/migrations/005_owner_dashboard.sql). It is safe to run again.
2. Sign in on the site once with your own email (the same one you use as a parent).
3. In the SQL Editor run `select public.grant_app_admin('your email');` typing your own email. It answers "Done." and is safe to run again. It only works from the SQL Editor.
4. To see parent email addresses, also run the whole of [`supabase/migrations/006_admin_parents.sql`](supabase/migrations/006_admin_parents.sql). It is safe to run again. Do this after 005. If the dashboard already works and you only need the parents list, this is the only new file to run.
5. Open the site and tap **Owner dashboard** (it appears for admins only), or go to the `#admin` address above.

It shows total users (parents with email and kids or Secret Santas without), a Parents list with each registered parent's email, name, first-seen time, last sign-in and board role (with a CSV download), every family with member counts, and every wish with status, visibility, community status and report counts, with search and filters. Kids appear by first name. Full parent emails appear only in the Parents section, and only after the server confirms you are an admin; the families table still shows abbreviated emails. Share codes and Secret Santa notes are never shown. Secret Santa names are off unless you tick the toggle, and each look is logged. You can hide a wish or clear its reports. Anyone else who opens the page sees "You are not authorised to view this page."

## Privacy

- Only first names. No surname, school, address, location or email is stored in the wish board tables. Parent emails live only in Supabase Auth and are visible only to an app admin, in the owner dashboard Parents section (and its CSV). They never appear on public pages, in Family settings, to other parents, or in any other view.
- Boards are private. Every table has Row Level Security; people can read only boards they joined. Kids cannot read Secret Santa names at all, not even through the API.
- Share links keep the code after `#`, so it is never sent to GitHub's servers.
- Nothing is public unless a parent shares and approves a wish, and then only the first name and the wish text.
- No analytics. `config.js` contains only the Supabase Project URL and publishable key, which are public by design. Never add a `service_role` or secret key to this repo.

## Storage modes

- **Family boards** (default when Supabase is set up): private boards on Supabase with live updates.
- **Read-only** (before step 4 above is done): the old board is shown, changes are paused, and the page asks a grown-up to run the update.
- **This device only**: tap **Use this device only** on the start page, or use the site without Supabase config. Wishes stay in `localStorage`. Tap **Family boards** at the bottom to switch back.

## Run locally

```bash
python3 -m http.server 8080 --directory .
```

Then visit http://localhost:8080/

## Tests

```bash
npm test             # unit tests
npm run test:sql     # needs a local Postgres (or DATABASE_URL)
npm run test:ui      # needs Chrome or Chromium; the family-board part also needs Postgres
npm run build:schema # regenerate supabase/schema.sql from 004, 005 and 006
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and what each test covers. Tests use throwaway local databases and never touch the live project.

## Limitations

- The language filter is basic and English-only.
- Anyone with a board link can join until a parent makes a new link and removes them.
- Kids and Secret Santas are tied to their browser. If they clear site data, they join again with the link.
- The built-in Supabase email service only reaches your own organization's members; other parents need custom SMTP (step 3).

## License

Personal / family use. Feel free to fork and adapt.
