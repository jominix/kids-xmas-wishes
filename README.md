# Christmas Wish Board

A festive, kid-friendly place for children to pin Christmas gift wishes. It is a single-page site (HTML, CSS, and vanilla JavaScript) with no build step, no paid APIs, and no backend. Wishes are stored in the browser on the device you are using.

Live site (GitHub Pages): https://jominix.github.io/kids-xmas-wishes/

## Features

- Pin a wish with a first name or nickname only, an optional age, the gift, an optional festive icon, and an optional "why I want it".
- Colourful note cards on a Christmas board, falling snow, twinkling lights, and a live countdown to Christmas in Australia/Sydney time.
- Filter the board by child, still-open wishes, Secret Santa grants, or received gifts.
- Anyone can press **Grant this wish**, enter their name (or "Secret Santa") and an optional note, and leave a public badge that says "Being granted by a Secret Santa" so others do not double up.
- The granter's name and note stay hidden on the kid view, and are visible only in parent mode, so the surprise is kept.
- The granter (from the same browser) or a parent can undo a grant. Parents can also mark a wish as received, delete it, export or import the list, and change the PIN.
- Parent mode is locked with a 4 to 8 digit PIN, stored as a salted PBKDF2 hash in `localStorage` (never as plain text).
- Export and import the wish list as JSON, plus a print / share list view (print the page or copy it as text).
- A basic language filter, and checks that discourage surnames, addresses, and school names.
- Works on mobile, including Android phones, and works offline once the page has loaded (fonts from Google Fonts need a network on first visit).

## Privacy

This board is meant for a family, not a public internet noticeboard.

- Ask for a first name or nickname only. The form warns kids not to enter a surname, address, or school, and it blocks some of those details.
- Wishes live in `localStorage` on this browser and this device. Opening the GitHub Pages URL does not publish anyone's wishes. Other people who visit the site see their own empty (or their own) board.
- There are no accounts, analytics, or server keys.
- The parent PIN is a gentle lock so kids do not delete wishes or peek at Secret Santa names. It is not strong security. If you forget the PIN, parent tools stay locked unless you clear this site's data, which also clears wishes unless you already exported a backup.

## Storage and the one-device limit

Because everything is saved in `localStorage`, a wish (and a Secret Santa grant) only appears on the device and browser where it was entered. A grant made on the living-room tablet will not show up on a parent's phone by itself. That matters most for the Secret Santa feature, which only helps people avoid doubling up if they are looking at the same board.

Use **Export JSON** in parent mode, then **Import JSON** on another device, if you need to move the list. The print / share view is handy for sending a snapshot to family.

## Optional future step: shared multi-device posting

This project does not include a backend, and you should not put API keys in the site.

If you later want kids and Secret Santas to post from different phones onto one shared board, you could add a free-tier data store such as [Firebase](https://firebase.google.com/) Cloud Firestore or [Supabase](https://supabase.com/), then:

1. Create a project on the free tier and a simple `wishes` collection or table (id, name, age, wish, why, avatar, timestamps, grant, received).
2. Turn on security rules so the public can add a wish or update a grant, but only a parent (signed in, or holding a secret you do not put in the frontend) can delete wishes or read granter names.
3. Keep granter names out of the public client read path, just as this local version hides them outside parent mode.
4. Store any project keys in environment config or a small private admin tool, never hardcoded in this repo.

Until that is added, treat export/import as the way to sync devices. Shared multi-device posting is especially useful for Secret Santa grants, because a grant only prevents a double-up if everyone is looking at the same live board.

## How to use

1. Open `index.html` in a browser, or visit the GitHub Pages URL.
2. Kids fill in the Pin a wish form. First name or nickname only.
3. Anyone who wants to give a gift taps **Grant this wish** and leaves a name or "Secret Santa". The card then shows the Secret Santa badge.
4. A parent chooses **Set parent PIN** the first time, then **Parent mode** after that, to see granter names, mark gifts as received, delete wishes, or export the list.

## Run locally

No install or build is required. You can open `index.html` directly, or serve the folder:

```bash
python3 -m http.server 8080 --directory .
```

Then visit http://localhost:8080/

## Deploy on GitHub Pages

This repo is set up to publish from the `main` branch root. After you push:

```bash
gh api repos/jominix/kids-xmas-wishes/pages -X POST -f "source[branch]=main" -f "source[path]=/"
```

The site is served at https://jominix.github.io/kids-xmas-wishes/

## Limitations

- Wishes and Secret Santa grants stay on one device unless you export/import them, or later add a shared store.
- The language filter is basic and English-only. It can miss creative spellings and may occasionally be too strict.
- Clearing site data, using a private window, or switching browsers will look like an empty board.
- A determined child could still inspect browser storage. The PIN is a courtesy lock, not encryption of the wish list.

## License

Personal / family use. Feel free to fork and adapt.
