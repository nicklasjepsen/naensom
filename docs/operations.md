# Operations

How to run Nænsom in production: the first space, the one alert, rolling back, changing the
Dexcom login and importing a Clarity export. It assumes the Azure setup in `infra/README.md` ("What the owner does once") is done.
Spec §7 and §9; plan `docs/superpowers/plans/2026-10-14-v0.1.0-foundation.md` §7, §9 and task 10.

Everything below uses the Azure CLI signed in as you (`az login`) and the resource group `frejsi`.
The Key Vault is the only `kv-frejsi-<suffix>` in it; find its name once with:

```sh
VAULT=$(az keyvault list -g frejsi --query '[0].name' -o tsv)
```

## Bootstrap the first space

Run this once, after the first release is green. `POST /api/bootstrap` creates the space, makes you
its owner and returns a single-use invitation link for your first device. The route answers `404`
once any space exists, so it does nothing after this.

1. Give yourself **Key Vault Secrets User** on the vault, or read the secret on the portal's Secrets
   page instead (`infra/README.md`, step 8).
2. Read the token into a shell variable. It is never printed, never in your shell history and never
   in a file:

   ```sh
   TOKEN=$(az keyvault secret show --vault-name "$VAULT" -n bootstrap-token --query value -o tsv)
   ```

3. Send the one request. Replace the space name and your name. The timezone is an IANA name: it has
   no default, so nothing Danish is built in.

   ```sh
   curl -fsS -X POST https://frejsi.jepsen.ninja/api/bootstrap \
     -H "content-type: application/json" \
     -H "x-bootstrap-token: $TOKEN" \
     -d '{"spaceName":"<space name>","ownerName":"<your name>","timezone":"Europe/Copenhagen"}'
   unset TOKEN
   ```

   The answer is `{ "spaceId", "inviteUrl", "expiresAt" }`. Before the custom domain is in place, use
   the Static Web App's default hostname instead (`az staticwebapp list -g frejsi --query '[0].defaultHostname' -o tsv`).

4. Open `inviteUrl` on your phone and create the passkey. The link can be used once and expires after
   seven days. Nobody logs it, including Nænsom, so it exists only in your terminal: clear the
   scrollback when you are done.
5. Invite everyone else from **Personer** (owners only): an invitation link or a QR code per person,
   with the role they get. An extra device for someone who is already in the space is "Tilføj en
   enhed" on their row.

What the answers mean:

| Status           | Meaning                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `200`            | The space exists; the link is in the body.                                                                            |
| `401 forbidden`  | The token is wrong. It changes on every infra deploy, so read it again; the app gets the new one on the next release. |
| `400 validation` | The body is wrong: an empty name, or a timezone that is not an IANA name.                                             |
| `404 not-found`  | A space exists already. Bootstrap is over; use invitations from Personer.                                             |

## The 35-minute alert

**"Nænsom: no glucose reading stored for 35 minutes"** goes to `ALERT_EMAIL` when the poller has not
stored a single reading for 35 minutes. It counts the `reading.stored` event the poller sends for
every new row, so it measures the whole chain: Dexcom Share, the poller, the database. A sensor change
gives a gap of about 30 minutes, which is why the limit is 35. The alert resolves itself with the
next stored reading.

A space whose source is **Manuelt** has no poller: its readings are finger-pricks typed in on Nu
(`POST /api/spaces/:id/readings`, owners and carers, never a simpleMode session). The route sends the
same `reading.stored` event, so on a deployment whose only space is Manuelt this alert fires whenever
nobody has measured for 35 minutes. That is true, not a fault; it resolves with the next typed value.
Typing a value at a time that already holds a manual reading replaces it, which is how a typo is
corrected; a time that holds a sensor reading is refused (`reading-exists`).

Check in this order and stop at the first thing that is wrong:

1. **The sensor and the Dexcom app.** If the Dexcom app shows no values either (a sensor change, the
   warm-up, the phone out of range or Share switched off in the app), Nænsom has nothing to fetch.
   Wait for the app to show values again; the poller fills the gap by itself (it reaches back to the
   last stored reading, up to a day).
2. **Settings → Glukosekilde.** "Ingen forbindelse" means three cycles in a row failed against the
   source. Owners and carers also see the banner "Ingen forbindelse til Dexcom Share siden ..." on Nu.
   If the Dexcom password changed, or the Share account was locked or removed, change the login (next
   section).
3. **`https://frejsi.jepsen.ninja/api/health`.** `db: "error"` means the app cannot reach Azure SQL;
   look at the SQL database in the portal. `readings: "stale"` agrees with the alert; `readings:
"fresh"` means a reading did arrive and the alert will resolve itself.
4. **The poller's log.** Application Insights → Logs:

   ```kusto
   traces
   | where timestamp > ago(1h)
   | where message contains "poll."
   | project timestamp, message
   | order by timestamp desc
   ```

   Every cycle writes one `poll.space` line per space and a `poll.cycle` summary. A failing space writes
   `poll.space-failed` with the stage and the cause in `code`:
   - `fetch-failed:SSO_AuthenticatePasswordInvalid` (or another `SSO_...` code): Dexcom refused the
     login. Change it in Settings. A refused login is not tried again for an hour, so the Dexcom
     account is not locked by retries; the new one is tried on the next cycle.
   - `fetch-failed:Timeout` or a network error: Dexcom Share did not answer in 30 seconds. Usually
     theirs and temporary; nothing to do unless it lasts.
   - `source-unavailable:secret-missing` or `secret-invalid`: the credential in Key Vault is missing
     or unreadable. Connect the source again from Settings.
   - `store-failed:...` or `status-update-failed:...`: the database. See step 3.

5. **The Function App.** If there are no `poll.` lines at all, the timer is not running. Portal →
   Function App → `poll` → Invocations. A release that failed half way can leave an old package; the
   deploy job checks `WEBSITE_RUN_FROM_PACKAGE`, and redeploying the current tag (next section but one)
   puts it right.

## Change the Dexcom login

The Dexcom Share credential is entered on the site and nowhere else. It goes from the browser to the
Function App's `source-connect` endpoint, which tries it against Dexcom and only then writes it to Key
Vault as a new version of `glucose-<spaceId>`. The database holds the source type, the region and a
reference to that one version (`glucose-<spaceId>/<version>`), never the login; the poller reads
exactly the version the space refers to, so the space switches login only when Settings has saved
the new reference, and a saved login is never paired with a region from another request (#78).
Every connect leaves the previous version behind in Key Vault. Nothing deletes old versions yet: a
later housekeeping sweep will disable the versions no space refers to. Until then, a version that
should stop working now (a login that was changed because it leaked) is disabled by hand: in the
portal, Key Vault → Secrets → `glucose-<spaceId>` → that version → Enabled: No, or
`az keyvault secret set-attributes --vault-name <vault> --name glucose-<spaceId> --version <version> --enabled false`.
Key Vault has no per-version delete, and deleting the secret removes every version including the
one the space refers to. Nænsom only reads with that login: it never uploads readings or changes followers,
invitations or alert settings on the Dexcom account, and the adapter refuses any such call in code.

1. Sign in as an **owner** and open **Indstillinger → Glukosekilde → Skift login** (on the phone,
   Indstillinger is the Mere tab).
2. Enter the username and password of the Dexcom account that **shares** the data (the one on the
   phone running the Dexcom app, not a follower's), and the server region: EU for accounts outside
   the US.
3. **Forbind.** Nænsom asks Dexcom right away, and on a working login also reads the last day:
   - accepted: the status turns "Forbundet" and the next cycle (within five minutes) fetches.
   - accepted, but "der kom ingen målinger for det sidste døgn": the login works and is saved, but
     the account returned no readings for the last day. Almost always a follower's login instead of
     the sharer's (a follower's Dexcom account logs in fine and has nothing to read), or sharing
     turned off in the Dexcom app. Enter the sharer's login, or go on to Settings and watch the
     status; the poller keeps asking every five minutes.
   - "Brugernavn eller kodeord passer ikke." (`source-bad-credentials`): nothing was saved; the old
     login stays. Check the username, the password and the region. A dependent's (child's) Dexcom
     login is its username, never the email on the account.
   - "Vi kunne ikke få forbindelse til kilden lige nu." (`source-unreachable`): nothing was saved; try
     again later.

In App Insights, the poller's `source-connect.ok` line carries the day's readings as `count`, and a zero also
writes `source-connect.no-recent-readings`. A refused login writes `dexcom.probe-failed` with
Dexcom's own code before `source-connect.failed`: `SSO_AuthenticatePasswordInvalid` is a wrong
password, `SSO_AuthenticateAccountNotFound` a wrong username or region, and
`SSO_AuthenticateMaxAttemptsExceeded` an account Dexcom has locked after repeated failures (wait
an hour before trying again; the poller never retries a refused login within the hour).

Carers see the source and its status but cannot change it; viewers do not see it.

## Import a Dexcom Clarity export

An owner can load glucose history from a Dexcom Clarity CSV export (Clarity → Export; a parent's
Clarity account can export a dependent's profile). No Dexcom login is involved. The file is read in
the browser and sent to the server as text; the server keeps its readings and its carb entries,
answers with counts, and logs counts and ids only. Nothing else in the file is stored, shown or
logged.

1. Sign in as an **owner** and open **Indstillinger → Data og eksport → Importér fra Dexcom
   Clarity** (on the phone, Indstillinger is the Mere tab). Carers and viewers do not see the row,
   and the route refuses them.
2. Choose the CSV file. Leave **"Opret måltider af kulhydraterne i filen"** on to turn the file's
   carb entries into meals: one manual line each with the grams as they were entered in the Dexcom
   app, the note "Fra Dexcom-appen", no linked food, so a carer corrects them like any typed entry.
   Switch it off for readings only.
3. **Importér.** The result card says how many readings were new and how many were there already,
   the range they cover, the same for meals, and how many rows of other kinds the file held.

What the import does:

- **Readings** (`EGV` rows) are stored with source `import:clarity`, once: a reading within a minute
  of one the space already has (from Dexcom Share before, or delivered by Share later) is skipped,
  so importing the same file twice, or importing a period Share already covers, adds nothing.
  `Low` and `High` become 2.2 and 22.2 mmol/L, the ends of the sensor's range; the rate-of-change
  column becomes the arrow, and no rate means no arrow. mmol/L and mg/dL exports both work, as do
  locales that write `;` between columns and `,` as the decimal. English and Danish Clarity exports
  are both read: the columns are found by their header in either language, a Danish
  `Estimeret glukoseværdi` is a reading and `Kulhydrater` a carb entry, and fields may be quoted.
  Another language needs its header starts and event names added to `COLUMNS` and
  `EVENT_TYPES` in `shared/src/glucose/import/clarity.ts`, taken from a real export in it.
- **Times** in a Clarity export are wall-clock times with no offset. They are read in the space's
  timezone, which the import screen names; an export made in another timezone shifts by the
  difference.
- **One event** (`readings.imported`, counts and range) is emitted per import, in the glucose group:
  owners' and carers' screens reload their window, a viewer never receives it. Meals emit
  `meal.created` as usual.
- **Everything else** in the file (the patient, device and alert rows, calibrations, exercise,
  health and the dosing rows) is counted and otherwise left unread; a test on the fixture proves no
  value or word of those rows survives the parse, the rows, the events, the answer or the log.
- **Refusals**, each a stable code the screen translates: "Det ligner ikke en eksportfil, Nænsom
  kender." (`import-unrecognised`, no Clarity header or no unit in the glucose column), "Der var
  ingen målinger eller kulhydrater i filen." (`import-empty`), and `validation` for a file over
  20 MB of text.

### From the command line

Use the script when the screen is not an option: a fork owner without a browser session handy, an
export older than Clarity's 90-day window, or importing on an owner's behalf. It runs the same
service as the screen against the database `DATABASE_URL` names:

```sh
pnpm --filter ./web run import -- <file> --space <spaceId> --user <userId> [--no-meals]
```

The user must be an **owner** of the space; anyone else is refused before the file is read. It
prints the space id and counts only (format, readings added and skipped with their range, meals,
other rows), and on a refusal exits non-zero with the code (`import-unrecognised`, `import-empty`,
`validation`, `forbidden`, `not-found`). `--no-meals` imports readings only. Without Web PubSub
configured the event row is still written and open screens catch up by polling.

For the production database, `DATABASE_URL` comes from Key Vault. Set it for that one command, so
it is never printed, exported to your shell or saved:

```sh
DATABASE_URL="$(az keyvault secret show --subscription <id> --vault-name $VAULT -n database-url --query value -o tsv)" \
  pnpm --filter ./web run import -- <file> --space <spaceId> --user <userId>
```

Other export formats (LibreView, a Nightscout dump) implement `GlucoseImportSource` under
`shared/src/glucose/import/` and add a name to `GlucoseImportFormat`; nothing else changes.
Fixtures with the layout, fictional throughout, are under `fixtures/clarity/`.

## Roll back to an earlier version

A release is a tag. To put an earlier tag back into production:

1. GitHub → Actions → **release** → **Run workflow**.
2. **Tag:** the tag to deploy, for example `v0.1.0`. Leave **infra** unticked unless a repository
   variable changed since that tag was built (`CUSTOM_DOMAIN`, for instance); ticking it asks for the
   owner's approval on `production-infra`.
3. Run it. The workflow checks out that tag, runs the full suite against it, builds it with
   `NEXT_PUBLIC_APP_VERSION` set to the tag, deploys it and smoke-tests `/api/health` until it reports
   that version. A redeploy creates no GitHub release and does not touch the milestone.

Database migrations only go forward: `prisma migrate deploy` from an older tag applies nothing and
removes nothing. Rolling back across a release that changed the schema needs the older code to work
on the newer schema; check the PRs between the two tags before you roll back. v0.1.0 has one
migration, `0001_foundation`.

## Run the release suites locally

`release.yml` runs two suites that `ci.yml` does not: the Prisma integration tests and the Playwright
flows. Both need a SQL Server; the e2e also needs a production build and Chromium.

```sh
docker run -d --name frejsi-sql -e ACCEPT_EULA=Y \
  -e MSSQL_SA_PASSWORD='<a strong password>' -p 14330:1433 mcr.microsoft.com/mssql/server:2025-latest
export DATABASE_URL="sqlserver://localhost:14330;database=frejsi_test;user=sa;password=<the same password>;encrypt=true;trustServerCertificate=true"

pnpm --filter ./shared test:integration      # its own database per run, dropped afterwards
NEXT_PUBLIC_APP_VERSION=v0.1.0 pnpm -r build
pnpm --filter ./web test:e2e                 # drops and recreates <database>_e2e, then migrates and seeds
```

Neither suite writes to the database `DATABASE_URL` names: the integration tests create and drop
`frejsi_it_<random>`, and the e2e recreates `<database>_e2e` on every run. The e2e installs Chromium
when it is missing and writes the server's log to `web/e2e/.output/server.log`, which its last test
checks for the seeded names.

Stop the container when the run is done: `docker stop frejsi-sql`. An idle SQL Server holds about
a gigabyte of RAM on the claude-agents VM, which shares its memory with every other session there,
and left running it ends up in swap. `docker start frejsi-sql` brings it back, with the databases it
had, for the next run. Do not give it `--restart unless-stopped`: it must not come back on its own
after a reboot. Any extra container you create for a one-off (another SQL Server version, a second
instance for a parallel lane) is removed when the run ends: `docker rm -f <name>`.

For development, `pnpm --filter ./web seed` fills an empty database with the fictional space of the
artboards ("Almas rum": Jonas and Mette as owners, Birthe as a carer, Alma as a carer in simpleMode,
Lærke as a viewer, fourteen local dates of fake readings) and a second space, "Arnes rum" (Arne, a
grandfather without a sensor, as owner; Mette as a carer; source Manuelt with three finger-prick
readings from the last day, written through `addManualReading`), and prints one add-a-device link
per person. Since v0.6.0 the space also holds a category on every food, four symptoms over the two
days before the seed clock (Alma's through her simpleMode picker, one of Jonas's resolved later;
none on the clock's own day, so the e2e logs today's first), and "Lasagne", a dish of six portions
saved through `saveRecipe` with its lines resolved to the family's own ingredient foods. Since
v0.7.0 Almas rum also has a pump record: a connection whose reference names a `pump-<spaceId>`
secret that does not exist, and one pump cycle over a fixed fictional source with seven boluses
from yesterday noon to 13:45 today: three standard ones on seeded meals (yesterday's lunch, Mette's
breakfast, Alma's apple), one extended with carbs that nobody logged, which becomes the one
untouched pump meal, and three automatic ones. Today's lunch keeps its tapped 11:58. Today stops
at the seed clock. The fake returns at most 24 hours per daily cycle, so a
25-hour autumn date can have an uncovered hour. It refuses to run with `NODE_ENV=production` and on a database that already has a space.

## The app opens slowly or blank

A slow open has had three causes. The first two are on the server and were found in the load reports and App Insights in November 2026; the third is on the phone.

- **The first open after an hour away.** Signing in a request touches `Session.lastSeenAt` and `User.lastSeen` once an hour and emits `member.updated` to each of the user's spaces. That touch is two writes and a transaction per space, each a round trip from West Europe to the database in Sweden Central, and it fell on exactly the request that opens the app (the locale index, `/da` or `/en`), which then took 1.5–7 s. Since v0.8.7 the touch runs after the response (`after()` in `web/src/lib/auth/session.ts`), once per session even when several requests find it due, and the session, its user and its memberships are read in one round trip instead of three.
- **A cold server.** Static Web Apps recycles the web app's server after a while without requests, and pooled database connections go stale. Since v0.8.7 the poller's `web-warm` timer asks `/api/health` every five minutes (`WEB_HEALTH_URL`, set by Bicep), which keeps the server and a database connection in use. Its runs are `web-warm.done` lines in the poller's traces, with the time each took; a `web-warm.failed` line names the status or the error.
- **The phone.** Until v0.7.6 the service worker answered every page load, as below.

Two things help on the phone's side:

- **No fetch handler.** The service worker (`web/public/sw.js`) is there for push notifications only. Until v0.7.6 it also answered every page load to show an offline page; the load reports showed that cost 2.5–4 s on an iPhone before the request even left the phone, and much longer when iOS had put the worker to sleep, so v0.7.7 removed it. Offline, the browser shows its own error page.
- **The load report.** Every page load (and every restore from the back-forward cache) asks `GET /api/diag/load/<fields>` (fields as `key:value`, comma-separated, in the path, because App Insights drops the query of a static route) with the browser's navigation timings in whole milliseconds since the open began, from `web/src/components/shell/LoadTiming.tsx`. Nothing is stored: the request is the report, kept by App Insights under its path. It carries only numbers and fixed words (`v` version, `os` ios/android/other, `pwa`, `sw` controlled, `online`, `type`, then `worker`, `fetch`, `dns`, `connect`, `request`, `firstByte`, `response`, `interactive`, `loaded`, `redirects`, `at`; `slept` for a restore). Read them with:

```
az monitor log-analytics query --subscription <sub> -w <workspace customerId> --analytics-query \
  "AppRequests | where Name startswith 'GET /api/diag/load/' | project TimeGenerated, Name | order by TimeGenerated desc | take 20" -o table
```

A large `worker` means the service worker was slow to start (there should be none since v0.7.7); a large `fetch` means the app's own start was slow, or, with `redirects:1`, that the redirect from `/` to `/da` or `/en` was (the installed app starts at `/`, and that hop is a server request too); a large `dns` or `connect` means the network; a large gap between `request` and `firstByte` means the server. To see what the server did during one open, list the web app's requests in the 30 seconds before the report:

```
az monitor log-analytics query --subscription <sub> -w <workspace customerId> --analytics-query \
  "let t = toscalar(AppRequests | where Name has '<a field from the report, e.g. fetch:11841>' | project TimeGenerated | take 1); AppRequests | where TimeGenerated between ((t - 30s) .. t) and AppRoleName startswith 'staticwebapps' | project TimeGenerated, Name, DurationMs | order by TimeGenerated asc" -o table
```

## Dependency alerts

Dependabot opens pull requests for direct dependencies; a transitive package with a patched version
is pinned in the root `package.json` under `pnpm.overrides` (postcss, deepmerge-ts, and mssql 12 with
tedious 20, which dropped sprintf-js, under `@prisma/adapter-mssql`). After changing an override, run
the suites above locally, including the Prisma integration tests and the e2e, before tagging: the
database driver is exercised only there. An alert with no patched version is dismissed on GitHub
with the reason written out (why the code path is unreachable, which issue records it) and comes
back on its own when a fix is published; braces, reached only through the ESLint plugin at lint
time, is the one such case (#193).

## Food sources and refreshing Frida

`FOOD_SOURCES=off,frida` enables the registered plugins in that order. Empty or missing means no
external sources; the space library and shared cache still work. `OFF_COUNTRY` selects the country
boost, `OFF_LANGUAGE` the barcode language, and text search uses the session locale. These settings
belong to the web app. Results are unverified until a carer checks the space copy; the shared cache
is never verified.

The OFF adapter shares process-wide token buckets: **10 search HTTP requests and 15 product reads
per minute**, refilling continuously. Country/world search fallback uses two search tokens. Errors
consume their tokens too. Multiple web processes sharing an outbound IP still share OFF's upstream
budget; `rate-limited`/HTTP 429 is a source-status notice, not an empty verified result. Remote text
search runs on submit; typing searches the library, cache and local plugins. OFF images are neither
fetched nor stored. See `shared/src/food/off/README.md` for the adapter contract and limits.

Frida is a bundled JSON dataset, not a runtime download or database import. To refresh it:

1. Follow `shared/src/food/frida/data/README.md` to download the pinned DTU workbook (or document a
   newer release), recheck its licence/hash, and project the named sheets to a UTF-8 CSV.
2. Use **available carbohydrate, excluding fibre** (parameter 172 in the pinned workbook), not
   carbohydrate by difference. Recheck the column headers for a new version; do not subtract fibre
   again. Keep the workbook and CSV outside the repository.
3. Run `pnpm --filter ./shared frida:import /tmp/naensom-frida.csv`, then import to
   `/tmp/frida-check.json` as the optional second argument and compare the two outputs. Run
   `pnpm --filter ./shared test src/food/frida`.
4. Commit the generated `shared/src/food/frida/data/frida.json` and its updated provenance,
   attribution and licence together. Release the app normally to replace the bundled data. Tests
   use the fictional excerpt and never download DTU or call OFF.

## Private photos and local storage

The private `photos` container contains paired JPEGs at
`spaces/<spaceId>/foods/<foodId>/<random>/original.jpg` and `thumb.jpg`, or the equivalent
`meals/<mealId>` paths. Originals are at most 1600 px on the long edge; thumbnails are 320×320.
The server applies orientation and strips EXIF, GPS and ICC metadata. The API issues read-only SAS
URLs expiring at the next full hour plus one hour. Treat signed URLs as credentials: do not log or
share them. Nothing is uploaded on preview; saving the food or meal triggers upload.

Deleting a food commits its database deletion and `food.deleted` event, nulling meal-item links
while preserving their name/carbs snapshots, then deletes both blobs. Replacing/removing a photo
also cleans the displaced pair after commit; meal deletion behaves the same way. Cleanup is best
effort. `photo.cleanup-failed` or `meal.photo-delete-failed` with `photo-unavailable` means the
record change succeeded but storage cleanup failed. There is no automatic retry queue: inspect
orphaned pairs against remaining Food/Meal `photoKey` references and remove only unreferenced
pairs, without logging keys or signed URLs. Production blob soft delete retains deleted blobs for
seven days; deletion is not an immediate physical purge.

For local development, run Azurite's Blob service on localhost:10000 (for example
`docker run --rm -p 10000:10000 mcr.microsoft.com/azure-storage/azurite azurite-blob --blobHost 0.0.0.0`).
Set `BLOB_CONNECTION_STRING=UseDevelopmentStorage=true` in the local web environment and create the
`photos` container in that emulator using Storage Explorer. The same `BlobPhotoStore` adapter is
used locally and in production. Without the setting, photo routes return `503 photo-unavailable`;
food lookup and meal logging continue. The fictional seed stores no photos and needs no emulator.

## Release checks for food and meals

Run `pnpm --filter ./shared test:integration` against a local SQL Server before release. It creates
and drops random sibling databases, tests the foundation-to-food migration, lookup precedence,
ten concurrent candidate picks, deletion snapshots, the viewer's SQL projection and seed events.
The food integration client reserves 12 connections so ten transactions can race on any runner;
Prisma's CPU-derived default pool can be smaller than the test's concurrency. Timeouts and service
retries are unchanged.
The seed adds nine fictional foods (two unverified imports, seven explicitly verified family foods)
and today's three meals totalling 102 g, plus four earlier occurrences of the lunch dish with
varied portions and recorded times. It refuses production and nonempty databases.

Build with `NEXT_PUBLIC_APP_VERSION=<tag> pnpm -r build`, then run
`pnpm --filter ./web test:e2e` with the same version and `DATABASE_URL`. The harness recreates only
the URL's `_e2e` sibling, registers passkeys through Chromium's virtual authenticator, and checks
360/1280 px flows. It disables food plugins and telemetry and uses a loopback Blob HTTP fake, so
no vendor API or Azure call runs. A fixed afternoon wall clock keeps the artboard meals in the past even on morning runs. The viewer's total is checked before the desktop verification
changes the library; meals created by the picker are deleted through the API after each flow.
The final check scans the entire standalone server log for seeded names, food names and barcode.
These suites stay in `release.yml`, never PR CI.

The web build runs `scripts/prepare-standalone.ts` after Next.js. It adds the generated Prisma
client/engine that pnpm's file trace misses and puts the static assets beside the server. It also
writes the root `server.js` that Static Web Apps starts (`node server.js`), because the monorepo
trace nests the app under `web/`; `deploy.sh` refuses a bundle without it. The script also writes
the bundle's root `package.json` (CommonJS, `start: node server.js`), because the trace copies a
different one depending on the machine. That entry copies the
upload's warm-up probe file (`/.swa/health.html`, which must read exactly `healthy`) from the root
`public/` into `web/public/`, where the nested server serves from, and listens on every interface,
since App Service sets `HOSTNAME` to the container's name and Next binds to it. Any of these
missing ends the deploy in "Web app warm up timed out" after ten minutes with no log from the
app; the browser suite checks the probe file. The bundle must contain no symlinks: the GitHub artifact between release jobs drops
them, and a copied pnpm link cannot find its package's dependencies (the server then dies on start
with "Cannot find module", which Static Web Apps also reports as a warm-up timeout). `.npmrc` sets
`node-linker=hoisted` for a flat `node_modules`, and the script fails the build if a link appears.
The browser suite copies the bundle with links dereferenced, as the deploy job receives it, into a
temporary directory outside the workspace and runs that root `server.js`, preventing missing
dependencies or assets from resolving through the checkout. Its photo check uploads generated pixels
through the real food-photo route, which runs `processPhoto` with the bundled native `sharp`, reads
both JPEGs from the Blob fake, asserts orientation, 1200×1600 and 320×320 dimensions and removal of injected EXIF/ICC, then verifies
food deletion removes both. **No photo fallback is enabled**: a missing native binary fails release.
This proves the Linux standalone artifact locally; the deployed Static Web Apps smoke remains the
release pipeline's responsibility.

## Meal curves and history statistics

Definitions live in [the v0.3.0 plan §5](superpowers/plans/2026-10-15-v0.3.0-meals-on-the-curve.md#5-the-statistics-spec-54-deterministic-and-in-code)
and the pure functions in `shared/src/stats/`. A meal chart spans one hour before to four hours
after; its peak (earliest on a tie) and time in range use only the three hours after the meal.
Time in range is time-weighted: a reading covers the interval to its successor only when that gap
is at most 15 minutes, clipped to the window and now. Longer gaps and a final reading without a
successor cover nothing. Week percentages divide by covered minutes; they are absent with no
coverage. Weeks start Monday in the space's timezone. Earlier dishes match the set of item names,
regardless of portions, retaining deleted foods' name snapshots.

For **“Ingen målinger i dette tidsrum”**, first check the meal's date/time and the space timezone:
the meal may predate the connected source or have no readings yet. Check the sensor and Dexcom app
for a sensor change or warm-up, then follow [the 35-minute alert checks](#the-35-minute-alert).
A sensor-change gap is uncovered time, never inferred time in range. Do not fill it with invented
readings. The existing alert concerns new readings across the poller, not whether an old meal's
window contains readings.

`release.yml` is unchanged in v0.3.0. Its existing commands discover the extended SQL integration
and browser suites; neither suite runs in PR CI. The seed checks fourteen local reading dates,
gap-free events and one event per reading/meal. SQL checks inclusive windows, dish matches after
food deletion and the week's two reading queries. At 360/1280 px, Playwright checks meal curves,
previous curves/table, portion editing with `meal.updated`, deletion, simpleMode detail, day/week
history and the viewer's meal-only responses and 403s. Edits and deletion are restored through the
API so the earlier release assertions retain their original data.

## Pump record from Nightscout (v0.7.0)

What the pump delivered, imported read-only and shown as pump history: the time and delivered units
of each bolus the pump recorded, shown to owners and carers outside simpleMode, never to a viewer,
never to an AI model. Nænsom never takes a dose and never works out or suggests a dose to give
now; the pump record changes none of that. (The advisory review in the iPhone app does not read this
record: see "Advisory review" below.) Migration `0006_pump` adds the `PumpBolus` table, the four pump columns on
`Space` (`pumpSource`, `pumpStatus`, `pumpFailures`, `lastPumpAt`) and `Meal.pumpBolusId` and
`Meal.source`.

**Connecting.** Nænsom reads the pump from a Nightscout site that something else fills; for a
Tandem pump that is tconnectsync, which copies the t:connect upload to Nightscout as `Combo Bolus`
treatments. An owner opens Indstillinger → Pumpehistorik (desktop: the card under the glucose
source; phone: the row that opens `settings/pump`), enters the site's address and a read-only token
or the API secret, and presses Forbind. The pump record is its own connection: it may be the same
site as the glucose source or another, and it has its own status and failure count. The web app
forwards the credential to the poller's `source-connect` with `purpose: "pump"`, which checks
`verifyauth`, reads the last day of boluses and writes the credential as a new version of the Key
Vault secret `pump-<spaceId>`; the database keeps `{ type, secretRef, connectedBy }` and nothing
else. "Adgangen virker, men pumpen har ikke sendt noget det sidste døgn" means the token works and
the site has no bolus from the last day: tconnectsync is not running, or it writes to another site.
Carers see the status and the newest record's time; only an owner connects and disconnects.

**The timer, the lag and the window.** `pump-poll` runs at second 0 of every fifteenth minute
(`0 */15 * * * *`) with a 0–20 s random wait, in the same Function App as the glucose poll and
apart from it, so a slow site never delays a reading. Tandem uploads the pump's history about
hourly and not in real time, so a bolus can reach Nænsom up to an hour after it was given; the
curve says how far the record reaches ("Pumpe til 11:58") so the gap is never read as "no bolus".
Each run reads `since = max(now − 14 d, min(now − 24 h, lastPumpAt − 3 h))`: a full day every time,
three hours behind the newest stored bolus, and two weeks on the first run after connecting. A
record is stored once on `(spaceId, sourceId)` (Nightscout's `pump_event_id`), so reading the same
day again adds nothing.

**What happens to a bolus.** A standard or extended bolus from 45 minutes before to 30 minutes
after a meal becomes that meal's bolus time (`Meal.pumpBolusId` and `bolusTs`), the nearest first,
one bolus per meal. A standard or extended bolus with carbs and no meal gets a pump meal once it is
two hours old: one manual line, "Kulhydrater fra pumpen", unverified ("Fra pumpen · ikke tjekket")
until an owner or carer ticks "Det passer" or edits it; when someone logs the meal later, the
logged meal takes the bolus and the untouched pump meal goes; a pump meal deleted by hand is never
made again. Automatic boluses (Control-IQ's own) are drawn on the curve and never attached to a
meal. Every change goes out as `pump.imported`, `pump.meals`, `pump.status` or `pump.changes`, all
in the glucose group, so a viewer's socket and event page never carry them.

A multi-day first run commits one day at a time, and only the last commit carries the cycle's
`pump.imported` (with the whole run's count and range), as the glucose import does; each commit
emits its own `pump.meals`. An open screen that missed the earlier days' rows reads them on that
last event. This is known and accepted.

**What is never stored.** Temp Basal, basal rates, Sleep, IOB and every other treatment type are
filtered out in the query and never reach Nænsom. Of a bolus record only five fields are read
(`pump_event_id`, `created_at`, `insulin` as `units`, `notes` as the kind, `carbs`); `glucose`,
`enteredBy`, `utcOffset`, `_id` and the rest are dropped at the parse. The site's address and the
token live in Key Vault only, never in the database, a log line or an error. Of a change record only
its type, `pump_event_id` (or `_id`), `created_at` and the words in `notes` or `reason` are read,
and only the newest time of each part is kept. Nænsom never writes to the pump, to t:connect or to
the Nightscout site: the adapter's allow-list holds `GET treatments.json` and nothing else for the
pump.

**Reservoir and site countdown.** Nu shows owners and carers outside simpleMode a "Skift"
card: when the reservoir (cartridge), the site (infusion set, cannula) and the sensor are next due, in plain
words ("Skiftes om 1 dag", "Skulle skiftes for 3 timer siden"); tapping a part shows when the pump
recorded the last change, when the next is due, and a choice of how many days the part lasts (1–15;
3 by default for the reservoir and the site, 10 for the sensor; `PATCH /api/spaces/:id/pump/changes`). The change times are never typed:
each pump run also reads the newest `Site Change` and `Insulin Change` treatments of the last 14
days. tconnectsync writes every fill as `Site Change` with `notes` "Cartridge Filled …", "Cannula
Filled …" or "Tubing Filled …" (its `PUMP_EVENTS` feature must be on); the cartridge fill is the
reservoir, the cannula fill the site, and a tubing fill is skipped. A `Site Change` without those
words (careportal, other uploaders) counts as the site, and `Insulin Change` as the reservoir. A new
sensor is `Sensor Start` (tconnectsync writes it when the pump starts or joins a CGM session, so a
pump that re-joins a running sensor restarts the countdown) or careportal's `Sensor Change` (migration
`0009_sensor` adds `pumpSensorAt` and `pumpSensorDays`). **The pump's own record wins**: for a part
the pump has reported in those 14 days (a record with a `pump_event_id`), a hand-typed careportal
record of that part is not counted, whatever its date. A "sensor change" typed into a follower app
is dated to a round hour, or to a day it was only planned for, and would otherwise move the
countdown by hours; a typed record counts only for a part the pump reports nothing about. The
newest of each is stored in `Space.pumpCartridgeAt`, `pumpCannulaAt` or `pumpSensorAt` (migration
`0008_pump_changes`, which also adds `pumpCartridgeDays` and `pumpCannulaDays`) and emits
`pump.changes` in the glucose group. The stored time follows the source back as well as forward, so
a wrong record deleted in Nightscout stops counting at the next pump run; a part the source gives
nothing for keeps its stored time.

**The sensor's grace period.** A sensor can keep working some hours after its days are over: a
Dexcom G7 gives twelve. `Space.pumpSensorGraceHours` (migration `0010_sensor_grace`, default 12,
0–24) holds it, set under the sensor's row as "Ekstra tid efter udløb" ("Ingen" or "12 timer";
`sensorGraceHours` on the same `PATCH`). From the sensor's due time until the grace is over the row
reads "Udløbet, stopper om 11 timer" and its detail "Virker til …"; after that, "Stoppede for 2
timer siden". With no grace period the sensor reads like the other parts ("Skulle skiftes for …").
Set it to "Ingen" for a sensor that stops at once (a Dexcom G6, a Libre). A failure reading the changes logs `pump.changes-failed` and
leaves the bolus run and the connection status alone. When the card says "Intet skift fra pumpen
endnu", check that tconnectsync runs with `PUMP_EVENTS` and that the site holds `Site Change`
treatments.

**Troubleshooting.** Each run writes one `pump.cycle` line (`count` new boluses, `code` `ok` or
`<n>-failed`), one `pump.space` line per space that worked, and `pump.space-failed` with
`code: <step>:<cause>` for one that did not. The lines carry space ids, counts and codes only,
never an address, a token, units or carbs.

| What you see                                     | What it means                                                                                                                                  | What to do                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pump.space-failed` with `fetch-failed:401`      | The site refused the token (a new `API_SECRET`, a deleted subject). Three failed runs in a row set the card to "Forbindelsen svigter siden …". | An owner opens Pumpehistorik → "Skift adgang" and enters the current token. The next good run sets it back to "Forbundet".   |
| `fetch-failed:Timeout` or `fetch-failed:Network` | The site did not answer in time (a sleeping free host, DNS, a lapsed certificate).                                                             | Open the site in a browser; the pump record reconnects by itself when the site answers.                                      |
| `source-unavailable:…`                           | The poller could not read `pump-<spaceId>` from Key Vault (the version named by the reference is gone, or the identity lost its role).         | Check the secret's versions and the poller's role on the vault (`infra/README.md`), or connect again from Pumpehistorik.     |
| `pump.cycle` `ok` with `count` 0 for hours       | The site holds no new bolus: tconnectsync has stopped, or the phone has not uploaded to t:connect.                                             | Check tconnectsync's log and the t:connect app. Nothing in Nænsom needs changing; the next run reads the day again.          |
| `pump.dropped` with a `count`                    | That many `Combo Bolus` records could not be read (no `pump_event_id`, an unparseable time, units outside 0–50) and were skipped.              | Look at the newest treatments on the site; a change in tconnectsync's output is the usual cause. The other records are kept. |
| `pump.page-cap`                                  | Five full pages came back (1000 records on a normal run, 5000 on a first run): far more than one pump's boluses. Older records were not read.  | Check that the site holds one pump's record and that the token belongs to the right subject.                                 |
| `pump.meals-skipped` with `owner-missing`        | The owner who connected the pump record is no longer a user, so no pump meal can be made in their name. Links still change.                    | An owner connects the pump record again ("Skift adgang"), which records them as `connectedBy`.                               |

**Disconnecting** ("Afbryd", owner only) clears `Space.pumpSource`, sets `not-configured` and stops
the reading; the stored boluses, their meal links and `lastPumpAt` stay. The secret `pump-<spaceId>`
stays in Key Vault, because the web app has no access to the vault; a later connect writes a new
version of it. To remove it after a disconnect:

```sh
az keyvault secret delete --vault-name $VAULT -n pump-<space id>
```

**The release e2e.** `pump-settings.spec.ts` and `pump.spec.ts` run at both widths. The global
setup starts a loopback stand-in for `source-connect` on `E2E_PORT + 2` (`web/e2e/global-setup.ts`;
`GET /calls` lists the shape of each call, never the address or the token), and `web/e2e/env.ts`
points `SOURCE_CONNECT_URL` and `SOURCE_CONNECT_KEY` at it for the run, so no function and no
Nightscout site is contacted. The seed connects Almas rum's pump record with a reference to a
secret that does not exist and runs one pump cycle over a fixed fictional source (below);
`pump-settings.spec.ts` disconnects and connects it again, and `pump.spec.ts` checks the boluses
on Now and in the history day, a meal's bolus with its minutes and units, ticking a pump meal, and
that a viewer and a simpleMode member get nothing from the pump and a 403 from `/pump`.

## iPhone push relay

The iPhone app's Live Activity is kept current by the poller's `live-poll`, `live-register` and
`live-unregister` functions (`poller/README.md`, "iPhone push relay"). Migration `0007_live` adds
the `LiveSubscription` table; it is not tied to a space and holds no readings, only the newest
reading's time, the push tokens, the thresholds and the subscription's state. Migration
`0011_trend_alerts` adds four nullable columns to it for the rising-fast and falling-fast
reminders: the level each applies from (`risingFastMgdl`, `fallingFastMgdl`; null is off, which is
what every existing row gets) and the last one sent (`lastTrendKind`, `lastTrendAt`). An app built
before them leaves the levels out and the relay keeps what it has, so the order of releasing the
poller and a new app build does not matter; the reminders start once both are out. Migration
`0012_range_alerts` adds `lowAlertsOn` and `highAlertsOn`, both on for every existing row, so the
low and the high reminder can each be turned off by itself while `alertsOn` is on. An app built
before them sends `alertsOn` alone and gets both. Here the order matters once: an app build with
the two switches needs the poller release that carries the migration, because an older relay reads
only `alertsOn` and would send both reminders to a phone that has turned one of them off.

- **What it needs.** The APNs key in Key Vault as `apns-key-p8` (`ios/README.md`). The Function
  App's identity already reads and writes the vault (Key Vault Secrets Officer), so `live-<id>`
  secrets need no new right. No app setting is added.
- **Is it running?** In App Insights, `live.poll` once a minute with `count` (subscriptions checked)
  and `code` (`pushed:3,unchanged:5`). `live.check` lines carry each subscription's `code`
  (`update:200`, `update:410:Unregistered`, `start:200`, `alert-low:200`, `alert-falling:200`). A run of
  `update:send-failed` means the key `apns-key-p8` is missing or Apple is
  unreachable; `update:403:InvalidProviderToken` means the key ID or team is wrong.
- **Remove a phone by hand.** Delete the `LiveSubscription` row and the Key Vault secret
  `live-<id>` (a secret left without its row is deleted by the hourly sweep anyway, once it is an
  hour old). The app then gets `401 bad-device-secret` on its next registration.
- **Cleanup.** A subscription goes when the app removes it, when Apple calls all its tokens
  invalid, when Apple rejects its push-to-start token and no activity token is left
  (`live.removed` with `push-to-start-invalid`, even with a device token left), or after 30 days
  without a delivered push or a registration (with its secret). A phone removed while the relay
  was unreachable keeps retrying the `DELETE` at launch and on every return to the foreground,
  so a run of `DELETE`s answered 401 or 404 from one address is the app clearing its list. A secret
  delete that fails twice logs `live.secret-delete-failed`; the run in minute 0 of each hour then
  deletes every `live-<id>` older than an hour without a row and logs `live.secret-orphan-removed`.
  Repeated `live.secret-sweep-failed` lines mean the identity cannot list or delete secrets.

## Advisory review (iPhone)

The iPhone app's **Gennemgang** button asks the poller's `live-review` function for a review of the
last 14 days (`poller/README.md`, "Advisory review"). It is the one place Nænsom proposes anything
about insulin: changes to pump settings, inside bounds the code enforces, for the family to go
through with the diabetes team. It writes nothing to a pump or a site.

- **It is off until you turn it on.** Two app settings on the Function App, set by hand (they
  survive a release: `appsettings.bicep` merges the live settings):
  `LIVE_REVIEW_PROVIDER` (`anthropic` or `azure-openai`; the provider must already be set up for the
  poller, see "AI foundation") and `LIVE_REVIEW_HOSTS` (the Nightscout host names it is open to,
  comma-separated, exactly as `LiveSubscription.nightscoutHost` holds them). With the provider
  unset nobody sees the button. With a provider and no hosts, only the demo does, and the demo's
  review is made up: no site read, no model call.
- **Turning it off.** Delete `LIVE_REVIEW_PROVIDER` and restart the Function App. The app hides the
  button the next time it registers (at launch and on every return to the foreground); a request
  from a phone that has not noticed yet gets `404 off`.
- **Release order.** The server first, then the app. An app build with the button needs the poller
  release with migration `0013_live_review` (the `LiveReviewCall` table) and the `reviewOn` field in
  the register answer; an older relay leaves the field out, which the app reads as off.
- **What the model is given.** The computed figures and the pump's settings (`ReviewInput`), and,
  only when the request carries `records: true`, the fourteen days' records themselves, a day at a
  time (`ReviewInput.data`): glucose in five-minute steps, each bolus with its time of day, units,
  carbs and whether the pump gave it by itself, the delivered basal rate, and which period's
  settings the pump ran on. The app sends `records: true` (TestFlight build 25 on) only after the
  user has agreed, on the consent screen before the first review, that the 14 days themselves go to
  the AI service; everyone who agreed to the earlier text (figures only) is shown the screen once
  more. A request without it (an older build) gets a review from the figures alone, as before
  v0.8.14. No name, no site address and no token goes to the model either way, and the records are
  read, used and dropped: nothing of them is stored or logged. With the records in the input, the
  text check for a figure that is not in the input catches much less, because almost every
  plausible glucose value is then in the input; the bounds on proposals and the check for an
  amount of units or a dose to give now are unchanged. No other AI feature gets a reading.
- **Before the first real review.** Run `pnpm --filter ./poller review-figures` against the site
  (`poller/README.md`, "Review figures") and hold the figures against the pump's own report for the
  same fortnight: time in target, the programmed basal, the carb ratios and correction factors per
  time of day. A profile on the site that is behind the pump makes every proposal start from the
  wrong value; the app shows the value "today" beside each proposal for that reason.
- **When the pump's profile changed inside the 14 days.** The figures are counted separately for
  each set of settings the pump ran on (another profile picked on the pump, or a value edited),
  and a proposal rests only on the days under the settings today. With fewer than seven whole days
  on them the review still describes the period and makes no proposal. `review-figures` prints the
  `periods` it found: hold their settings and day counts against what the family remembers
  changing.
- **Is it working?** `live.review` in App Insights with `code` `ok` (a review from the figures
  alone) or `ok-records` (the model was also given the records) and `count` (proposals kept),
  or `too-little-data` / `no-profile`. `live.review-unread` is a site that refused or could not be
  reached, `live.review-failed` a model call that failed (`ai-unavailable`, `ai-rejected`,
  `cap-reached`), `live.review-denied` a wrong device secret. No line carries a figure, a setting,
  a reading or a word of a review.
- **What it costs.** One model call a review, two when the first answer had to be thrown away, on
  the provider's insight model, asked at high effort (on Anthropic, Claude Fable 5.2). The cap is three reviews per phone and six per Nightscout host in a
  UTC day; `LiveReviewCall` holds one row per review (subscription id, host, provider, model,
  outcome, time) for seven days and nothing else.
- **What the evals cover.** The review's evals run on recorded answers on every push and against the live model only at release scope. Before turning the review on for a real site, look at a release run's `live evals (release)` line: `reviewCount` 5 and no `review-` case among the misses (the v0.8.12 run, 2026-12-14: `reviewAccuracy` 1). The cases are made-up fortnights; they say nothing about how good a review of a real fortnight is.

## Symptoms, food categories and the meal symbol (v0.6.0)

Migration `0005_feel` adds the `Symptom` table (kind, time, severity, note; indexed by space and
time; never a glucose value, so viewers may read symptoms), `Space.symptomKinds` (a JSON list of
custom kinds, `[]` by default), `Food.category` and `Food.recipe`, and `Meal.symbol`. The symbol is
decided once when a meal is saved (`mealSymbol()` in `shared/src/meals/symbol.ts`) and stored, so a
later library edit never rewrites a past day; a row from before 0005 has `NULL` and is shown as the
apple (`unknown`). The snapshot `shared/prisma/theme.prisma` freezes the schema as of 0004 for
`prisma:check`, and `shared/test/integration/database.test.ts` applies 0005 to a database at 0004
and checks that every row survives.

**The share target.** The phone's share sheet posts a page, text or image to `POST /api/share`
(`share_target` in the manifest). The route keeps the share in the web process's memory for ten
minutes under a random id bound to the session that posted it (`web/src/lib/recipes/share-store.ts`,
at most 200 entries, the oldest dropped first) and redirects to `/{locale}/recipe/new?share=<id>`,
where the form fetches it once. Nothing is written to the database or the blob store; a restart or a
second web instance loses the share, and the person shares again. A signed-out share goes to the
welcome page and keeps nothing. The log carries the id, never the content.

**The category pass.** The `enrich-foods` timer has a third pass after normalisation and
embeddings: up to 50 foods per run with no category and an origin other than `recipe`, shared cache
first, go to the provider's small role one name at a time (`categoriseFood`), and the answer is
written to the row and to every space copy of the same source reference, under the same daily cap
as normalisation. A space's own foods are placed only by the chip row in the food form, never by
the timer. The pass changes nothing about verification: a food stays `verified: false` as it was.
`enrich-foods` logs `categorised` with the count and no name.

**Symptoms on the curve and in the push.** A symptom marker is a diamond in the text colour on
desktop Now, history day and the meal curve; the viewer reads kinds, times and names, never the
readings around them. The push for a child's symptom is described under browser push below.

**The release e2e.** `symptoms.spec.ts` (two taps on the phone, the entry on a second screen's
feed, Fortryd, Mere…, Alma's tiles-only picker), `recipe.spec.ts` (pasted text against the fake
provider, a changed match, Gem, the recalc, "Gem som opskrift" from a logged meal, the share
receiver driven directly) and `symbols.spec.ts` (the bread symbol on a rugbrød meal, the chip row,
a past meal keeping its symbol) run at both widths with `FAKE_AI_PROVIDER=1` and
`FAKE_GLUCOSE_SOURCE=1` like the other flows; nothing contacts a provider, a recipe site or Dexcom.

## AI foundation (v0.4.0)

The shared AI contracts and migration `0003_ai` reserve food vectors (1024 dimensions), cached
insights and device push subscriptions. Applying the vector migration requires Azure SQL Database
or SQL Server 2025. Release wiring and database compatibility checks belong to the adapter and
release lanes; this foundation makes no Azure calls and enables no provider in production.

`aiProviders({})` returns no adapters. `FAKE_AI_PROVIDER=1` registers a scripted `FakeAiProvider`
under all three provider identifiers for local development and tests. It has no network transport;
its default script repeats fictional meal, photo, normalisation and insight outputs and supplies
1024-dimensional fixture vectors. These exercise the flows, not language or image accuracy. Tests
can inject `aiProviders(env, { fakeScript })` with an answer queue or responder; an exhausted queue
or an unknown output schema returns `ai-unavailable`. Settings exposes runtime provider
capabilities and usage; browser push delivery is described below. Production provider keys and
the unresolved vendor and wording defaults are tracked in issue #72; they do not enable AI
by themselves.

`aiForSpace(spaceId, session)` is the web factory. It authorizes owners/carers, rejects spaces
with AI disabled or without a configured adapter, and returns a `CappedAiProvider` backed by
`PrismaAiCallRepository`. The environment defaults are declared in `.env.example`: `AI_DAILY_CAP=50`,
`AI_EMBED_DAILY_CAP=500`, `AI_EMBED_BACKFILL_DAILY_CAP=2000`; `AI_CACHE_EMBED_PROVIDER` and
`FAKE_AI_PROVIDER` are empty until explicitly configured. Food views include their creation time,
the preserved source name when present, and creator id/name when attributed.

`CappedAiProvider` defaults to 50 combined completion/photo attempts and 500 embedding attempts per
space per local calendar day, using the space timezone (including daylight-saving changes). A null
space, used for deployment-wide shared-cache work, always uses UTC. Callers can override the limits,
including a 2000 embedding limit for cache backfill. Each completion in a tool loop counts separately;
a tool loop executes at most eight tool calls in total. A failed handler becomes a content-free
`tool-unavailable` result alongside the successful results, so the model can finish the batch. The wrapper validates structured output and guards
every output string before returning it. Generated strings also reject the descriptive-copy test's
advice verbs (plus the Danish imperative), bare English/Danish unit words and numeric unit
abbreviations; nothing is let through for generated text, whatever the UI copy may show. `ai-rejected` means output validation or the vocabulary
guard failed; `ai-unavailable` includes provider refusals and errors. Neither includes generated text.

`AiCall` is content-free bookkeeping and intentionally does not emit events (plan decision 5).
Its repository atomically reserves capacity in a serializable transaction before the provider is
called, retrying transaction conflicts up to four times. Failed and capped attempts are recorded
and count toward the day's attempt total; the usage count can therefore exceed the configured
limit, while provider invocations cannot. A crash after reservation still consumes that attempt.
There is no prompt, transcript, image, endpoint, token count or output in a call row. Space data
writes still go through `emit()`; the live AI event envelopes carry identifiers only, never
insight text or glucose. Browser notification contents are described below.

### AI evals

Run `pnpm --filter ./evals test` for the always-on recorded fake corpus and optional live evals.
With no `ANTHROPIC_API_KEY_EVALS` / `ANTHROPIC_API_KEY`, it prints
`live evals skipped: no ANTHROPIC_API_KEY` and still checks schemas, scores and output safety.
The dedicated repository secret `ANTHROPIC_API_KEY_EVALS` is mapped to `ANTHROPIC_API_KEY` by
PR CI; never reuse or print a production key. CI's existing prompt/eval path filter is unchanged.
`EVALS_SCOPE=pr` (default) runs live text cases except weekly insights and up to ten ready photos;
`EVALS_SCOPE=release` runs the full live set. The fake set always includes weekly insights.
A live run has four workers, a hard three-minute budget, a 200-provider-call cap and a separate
200-HTTP-attempt cap including rate-limit retries. A full run is estimated at approximately $2.

Cases, scores and the initial `baseline: unset` thresholds are documented in `evals/README.md`.
A missing key and pending photos are the accepted assumptions of #72: the owner supplies plate-only
photos and weighed targets; the photo threshold is not enforced until twenty images exist.
After the first live run, record its baseline and tighten thresholds in a reviewed follow-up PR.

## Browser push for photo questions

Settings → AI help is opt-in per space and owner-managed; carers can read the provider, capabilities
and local-day usage. An unconfigured provider cannot be selected. Switching AI off is allowed even
if its provider key has since been removed. The notices explain that only computed statistics reach
the model and that the browser's voice recognition service is separate from Nænsom.

With AI enabled and VAPID configured, owners and carers can turn on notifications for the current
browser in that section. Permission is requested only when the switch is tapped. A denied or
unsupported browser shows a message; the in-app review cards remain available. On iOS, push needs
an installed PWA and iOS 16.4 or later. The service worker shows the notification and focuses or
opens the recipient's language-specific library page. It does not cache personal pages or API data.

The `symptom.created` event takes the same path (v0.6.0): when the person who logged it is in
simpleMode, every other owner or carer with a live subscription gets "{child}: {kind}" with the local
time and a link to that day in history, so a parent hears from the child like "Spørg en voksen". An
adult's own entry tells nobody; the other adults see it on the curve. The notification carries the
kind and the time only: no note, no severity, no glucose.

The `estimate.asked` event reaches the push sink through `emit()`, after the food transaction commits.
The sink looks up current owner/carer memberships and unexpired sessions, excluding the asker.
The notification contains the asker's display name, dish name, approximate carbs and link; no photo,
glucose or insight text. Consider the operating system's lock-screen preview setting when enabling it.
An endpoint is registered for one space per user at a time, matching the database's `(userId, endpoint)`
unique key; enabling it in another space moves that registration. Turning it off removes only the
current session's registration for that space. Removing a device deletes its session and cascades
its registrations. Expired endpoints (404/410) are removed; other failures increment `failures`.
There is no background retry queue; the in-app review flow is the fallback.

VAPID keys are generated once by the release script and kept in Key Vault; see `infra/README.md`.
`GET /api/spaces/:id/ai` serves only the public key, capabilities, caps and counters to owners/carers,
including simple view sessions. A viewer gets 403 and a non-member gets 404. No keys are required
for local tests: providers and push transports are faked.

## v0.4.0 release readiness

AI search, typed/voice meal entry, photo questions, meal observations, weekly clinic questions and
browser push are implemented for v0.4.0. Production AI stays off until the owner configures a
provider and enables it for a space (#72). Merging this lane deploys nothing.

To add a provider, follow `infra/README.md`: the release script reads the optional Key Vault secrets
`anthropic-api-key`, `voyage-api-key`, `azure-openai-api-key`, `azure-openai-endpoint`,
`azure-openai-deployment-small`, `azure-openai-deployment-everyday`, `azure-openai-deployment-insight`,
`azure-openai-deployment-embed`, `ollama-url`, `ollama-model-small`, `ollama-model-everyday`,
`ollama-model-insight` and `ollama-model-embed`, mapping them to their uppercase underscore
environment names. Azure OpenAI can use managed identity instead of an API key. An unset secret
leaves that adapter unconfigured; do not set `FAKE_AI_PROVIDER` in production. Configure secrets
privately, redeploy through the tag release workflow, then choose the configured provider in
Settings → AI help. The separate `vapid-public-key` and `vapid-private-key` secrets are generated
once by the release script; `VAPID_SUBJECT` is the configured notification contact, not a provider key.

A "Sig det" tool loop typically consumes 2–4 of the 50 daily completion/photo attempts. Embeddings
use their separate 500-attempt space cap; shared-cache backfill defaults to 2000 per UTC day. When a
family reaches a cap, use the verified picker or enter known food values manually until the next
local day. Check content-free `AiCall` usage before changing limits: raising a cap increases the
possible provider spend. A provider switch leaves keyword search working while the enrichment timer
re-embeds up to 100 library/cache rows per quarter hour. Normalisation runs first, up to 50 rows,
and since v0.6.0 a third pass places up to 50 foods without a category (see the v0.6.0 section).
A space using another embedding provider searches the shared cache by keyword only, because vectors
from different providers cannot be compared.

An `ai-rejected` log code means structured output or the generated-text guard failed after the
service's bounded retry. The content is discarded; never add generated content to diagnostics.
Voice recognition uses the browser vendor's speech service; Nænsom receives the transcript only
when the user submits it. Selecting a local AI provider does not make browser speech recognition
local. Full live evals cost approximately $2 per run, use the dedicated eval key only, and run the
complete corpus with `EVALS_SCOPE=release`. Without that key only the recorded fake corpus runs.

For local fictional data, `pnpm --filter ./web seed` enables the registry fake with
`FAKE_AI_PROVIDER=1`, enables Anthropic as the space's fixture provider id, and stores seventeen
foods, including Alma's unverified "Pasta med kødsovs" and the "Lasagne" recipe dish, four symptoms
and a stored lunch observation. Foods, meals,
settings and insights use their emitting services; the seed refuses production and nonempty
spaces. `web/scripts/import-glucose.ts` remains the separate owner-only import command.

The heavy release suite uses SQL Server 2025 (`mcr.microsoft.com/mssql/server:2025-latest`) and
compatibility level 170. Its health command was checked against that image:
`/opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -Q 'SELECT 1'`.
Integration tests prove upgrade from the foundation/food migrations, native 1024-dimension vector
storage, cosine ordering/model isolation, engine rejection of 1536 dimensions, concurrent Insight
upserts and session-cascaded push registrations. Playwright runs at 360/1280 px with fake glucose,
fake AI and local blob storage, including photo review, typed entry, persisted clinic questions,
viewer denials, themes and log-content checks. No browser, SQL container or deployment is added to
PR CI. Plate fixtures are generated illustrations containing no person or personal data.

Now's weekly link uses the same Sunday evening/Monday-before-06:00 window as the weekly timer,
including timezone and daylight-saving transitions, and opens that explicit week. An open simple
shell refreshes its server layout on `space.updated`, so another adult's AI toggle updates both
the phone tab and sidebar without a reload. Its subscription requests no readings.

## v0.5.0: Nightscout, manual readings and Open Food Facts contributions

Three things arrive in v0.5.0: a second glucose source (**Nightscout**, read-only), a space with no
sensor at all (**Manuelt**, finger-pricks typed on Nu), and the optional "Send rettelsen til Open
Food Facts" checkbox on an OFF food. Merging the lanes deploys nothing; the `v0.5.0` tag does.

### Nightscout troubleshooting

Settings → Glukosekilde → Nightscout → Forbind takes the site's address and one credential, a token
or the API secret. They go to Key Vault, never the database. A space whose source is Nightscout is
polled like a Dexcom Share space, every five minutes, and the 35-minute alert above covers it.

| What you see                                                              | What it means                                                                                                                                                                                                            | What to do                                                                                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| The space turns `disconnected` and the poller log says `fetch-failed:401` | The site answered 401: the token or the API secret was changed on the Nightscout site (a new `API_SECRET`, a deleted subject). Three failed cycles in a row mark the source disconnected; the next good cycle clears it. | An owner opens Glukosekilde → Nightscout → "Skift login" and enters the current credential. Nothing else needs changing.                |
| `fetch-failed:Timeout` or `fetch-failed:Network`                          | The site was unreachable for the poller (a sleeping free-tier host, a lapsed certificate, DNS).                                                                                                                          | Open the site in a browser. A free host that sleeps needs a ping or a paid plan; the source reconnects by itself when the site answers. |
| `fetch-failed:301`, `302`, `307` or `308`                                 | The site redirects. Nænsom does not follow redirects, because the credential travels in a header and could be handed to another host.                                                                                    | Enter the address the redirect ends at, for example `https://` and the `www.` form if the site forces it.                               |
| The form refuses the address                                              | Only `https://` addresses are accepted, without a query, a fragment or a user name in them. A site on `http://` cannot be connected.                                                                                     | Put the site behind HTTPS (most hosts offer it with one setting), then connect the `https://` address.                                  |
| `fetch-failed:UnexpectedShape`                                            | The site answered, but not with Nightscout's `entries/sgv.json`. The address points at the wrong page.                                                                                                                   | Use the site's root address, not `/api/...` or `/report`.                                                                               |

A site whose default role already lets anyone read answers "ok" to any credential, so a wrong token
there is not caught when connecting, and the readings come through all the same. The adapter calls
only `entries/sgv.json` and `verifyauth` with `GET`; it never writes to the site
(`shared/src/glucose/nightscout/README.md`). The log lines carry a code, never the address or the
credential.

### A deployment whose only source is Manuelt

There is no poller to run for a space on Manuelt, so there is nothing to `disconnect`. The 35-minute
alert still counts `reading.stored`, which the readings route sends for every typed value. On a
deployment whose only space is Manuelt it fires whenever nobody has measured for 35 minutes, which
is the normal rhythm of finger-pricks, and resolves with the next value. Mute or delete the alert
rule in Application Insights if that is all the deployment has; with a mixed deployment (any space
on a sensor) leave it as it is.

### Open Food Facts contributions

The checkbox exists only where the deployment has an Open Food Facts account. To set or rotate it:

```sh
az keyvault secret set --vault-name <vault> -n off-contribute-user --value <account name>
az keyvault secret set --vault-name <vault> -n off-contribute-password --file <file with the password>
```

then run a release (or rerun the `deploy` job of the latest tag): `deploy.sh` copies the two secrets
into the web app's settings, and an unset one is skipped with a line in the log. Changing the secret
alone changes nothing until that release. Use `OFF_CONTRIBUTE_HOST=world.openfoodfacts.net` for a
first try against staging (`infra/README.md`, "Optional OFF secrets and the country variables").

A send is recorded as a `food.contributed` event (`{ foodId, source }`) in the space's `events`
table, written only after Open Food Facts answered `ok`. A refusal or a timeout emits nothing and
leaves the food as it was. To see what a space has sent:

```sql
SELECT seq, payload FROM [Event] WHERE spaceId = '<space id>' AND type = 'food.contributed';
```

Nothing is sent without a tick on that save, and the tick is never remembered. The request carries
numbers (barcode, carbs per 100 g, serving size) and a pseudonymous reference, never a name.

### Where to read more

- The managed-identity cutover for the poller, step by step, with rollback: `infra/README.md`,
  "Managed identity for the poller (v0.5.0)".
- Running the whole stack on your own machine or server: `docs/deploy-your-own.md`.

### What changed in `release.yml` in v0.5.0

Compared with v0.4.1, three edits and nothing else:

1. `AZURE_RESOURCE_GROUP` is `${{ vars.AZURE_RESOURCE_GROUP || 'frejsi' }}`: a fork may name its
   resource group; production keeps `frejsi`.
2. The deploy step passes four optional repository variables to `deploy.sh`: `DEFAULT_LOCALE`,
   `FOOD_SOURCES`, `OFF_COUNTRY` and `OFF_CONTRIBUTE_HOST`. An unset one is left out of the app
   settings.
3. `publish` no longer relies on the implicit `success()`: it runs when `verify` and `deploy` both
   succeeded even if the `infra` job was skipped. Without this v0.4.1 deployed and no GitHub release
   was published.

The full suites are unchanged: `pnpm --filter ./shared test:integration` and
`pnpm --filter ./web test:e2e` pick up the new files by themselves. The e2e sets
`FAKE_FOOD_CONTRIBUTOR=1` in `playwright.config.ts`, so no Open Food Facts request is made and no
Nightscout site is contacted.
