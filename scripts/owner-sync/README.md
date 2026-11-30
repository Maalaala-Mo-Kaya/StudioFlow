# Owner Online — setup and running

The owner checks the studio from home on a private website: the **Analytics figures** (today,
this month, all time), each **cashier's day close** (what they counted beside what the system says),
and **every Excel export** (Audit, Overall, MUA, day close, ledger CSV), plus files for any dates
they choose.

StudioFlow stays on the studio network. The **owner sync** on the studio PC sends the figures and
files to Firebase whenever the PC has internet, even slow:

```
Studio PC (offline network)                     Firebase                         Owner at home
  StudioFlow ◀── owner sync, every minute ──▶  figures, day close, files  ◀──  website (sign-in)
                 builds with StudioFlow's code   requests for other dates   ──▶  "Ask the studio PC"
```

- Nothing online can change StudioFlow: the sync only reads it.
- Only what changed is sent. Files go up in 700 KB pieces; a piece that got through is never sent
  again, so a weak connection still finishes over a few minutes. The owner keeps the previous copy
  until the new one is complete.
- No internet: nothing breaks. The website shows "studio last in touch 2 h ago" and catches up by
  itself when the PC is back online.
- The figures are made by the same code as Admin → Analytics, so they match to the centavo.

## Cashier day close

At the end of the day each cashier presses **Close my day** (Cashier station, top right) and counts:
the cash in the drawer (with the change fund they started with) and the GCash / Maya / card totals.
StudioFlow compares the count with the payments that cashier recorded, minus refunds, and shows the
result at once ("Matches", or "Short ₱200"). A count that is off needs a note. A recount is saved as
a new count; the earlier ones stay. A payment recorded or voided after the count shows as **Changed
after count** until the cashier counts again. The admin sees all of it in Admin → Analytics →
Cashier Day Close, and the owner sees exactly the same online.

## One-time setup

The Firebase project `studioflow-hilight` already exists (free Spark plan). On the studio PC:

1. **Sign in to Firebase** (opens the browser): `firebase login`
   (install the tool first if needed: `npm install -g firebase-tools`).
2. **Website settings:** `.env.owner` (repo root) holds the project's public web config. To see it
   again: `firebase apps:sdkconfig WEB --project studioflow-hilight`.
3. **Accounts** (Firebase console → Authentication → Users → Add user; Email/Password sign-in on):
   - the **studio sync account** (an address only the studio uses, a long password), and
   - one account per **owner** (their email, a password they choose).
   Copy each account's **User UID**.
4. **A StudioFlow admin account for the sync:** Admin → Staff Accounts → add `owner-sync` with the
   Admin role and a long password. (It only reads.)
5. **Rules and website:**
   ```
   node scripts/owner-sync/setup-rules.mjs <studio sync UID> <owner UID> [<another owner UID> …]
   npm run build:owner
   cd owner && firebase deploy --only firestore,hosting --project studioflow-hilight
   ```
   The website is then at `https://studioflow-hilight.web.app`. Run `setup-rules.mjs` and deploy
   again whenever an owner account is added or removed.
6. **Sync settings:** `scripts/owner-sync/owner-sync.config.json` (never committed):
   ```json
   {
     "studioflow": "http://127.0.0.1:8091",
     "staffUser": "owner-sync",
     "staffPassword": "the StudioFlow account's password",
     "firebase": { "apiKey": "…", "authDomain": "studioflow-hilight.firebaseapp.com", "projectId": "studioflow-hilight", "appId": "…" },
     "firebaseEmail": "the studio sync account's email",
     "firebasePassword": "its password",
     "everySeconds": 60,
     "filesEveryMinutes": 15
   }
   ```
7. **Run it:** `run.bat` starts it with the server (window "StudioFlow Owner Sync"), or by hand:
   `npm run owner-sync`. Admin → Owner Online shows whether it is running and reaching Firebase.

## What is online

| Firestore | What |
|---|---|
| `owner/summary` | the figures and the last 62 days of day close (totals only, no client details) |
| `owner/status` | the sync's heartbeat |
| `ownerFiles/*`, `ownerChunks/*` | the Excel / CSV files (these hold client names and numbers) |
| `ownerRequests/*` | files the owner asked for; removed with their file after 3 days |

Only the studio sync account can write, and only the owner accounts can read (`owner/firestore.rules`).

## Tests

`npm run test:owner` runs StudioFlow and the Firebase Emulator Suite together on this PC (needs
Java 21): the rules, the figures, every file, sending only what changed, the day close, an owner's
request, the status report and a round without internet.
