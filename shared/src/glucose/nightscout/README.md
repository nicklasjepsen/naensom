# Nightscout adapter

`NightscoutSource` reads glucose from a person's own [Nightscout](https://nightscout.github.io/)
site through its REST API v1 (spec §3). `NightscoutPumpSource` reads the pump record from the same
kind of site (v0.7.0, [below](#pump-record)). Nænsom only reads: it never writes entries, treatments
or a profile, even when the credential would allow it.

## Calls

All four are `GET`, all sent by `sendNightscoutRequest` in `transport.ts`, which refuses any other
path or method before `fetch` is called (the allow-list is `READ_ONLY_ENDPOINTS`). `POST`, `PUT` and
`DELETE` on `treatments.json` are refused like any other write.

| Call                       | Used for                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `/api/v1/entries/sgv.json` | `NightscoutSource.fetchSince(since)`: `find[date][$gte]=<since in ms>&count=<n>`                                     |
| `/api/v1/treatments.json`  | `NightscoutPumpSource.fetchBolusesSince(since)`: see [Pump record](#pump-record)                                     |
| `/api/v1/profile.json`     | `NightscoutReviewSource.read(from, to)`: the profile documents (`count=50`), see [Advisory review](#advisory-review) |
| `/api/v1/verifyauth`       | `probe()` on both                                                                                                    |

`count` is `ceil(minutes / 5)` of the window, at most 288: 6 for the cycle's 30-minute window, 288
for the first run's day.

The site's address is part of the credential in Key Vault (`NightscoutCredential`: an `https` URL
without query, fragment or userinfo, plus exactly one of `token` or `apiSecret`). The database holds
only `{ type: "nightscout", secretRef }`.

## Authentication

The `api-secret` request header carries the SHA-1 hex digest of `apiSecret` (Nightscout's
`API_SECRET` convention), or the access `token` verbatim. It is never put in the URL, so no log,
proxy or telemetry sees it. Redirects are not followed (`redirect: "manual"`): a site that answers
3xx is misconfigured, and following it could hand the header to another host.

## Entries

`sgv` is always mg/dL in the API, whatever the site displays. `mmol = mgdlToMmol(sgv)`, one decimal.
`date` is milliseconds since the epoch and becomes the reading's `ts`. Entries without `sgv` or
`date`, or with a `type` other than `sgv`, are dropped; the result is newer than `since`, oldest
first, one per `date`.

| `direction`                                  | `Trend`             |
| -------------------------------------------- | ------------------- |
| `DoubleUp`                                   | `double-up`         |
| `SingleUp`                                   | `single-up`         |
| `FortyFiveUp`                                | `forty-five-up`     |
| `Flat`                                       | `flat`              |
| `FortyFiveDown`                              | `forty-five-down`   |
| `SingleDown`                                 | `single-down`       |
| `DoubleDown`                                 | `double-down`       |
| `RATE OUT OF RANGE`                          | `rate-out-of-range` |
| `NONE`, `NOT COMPUTABLE`, missing or unknown | `not-computable`    |

## Probe

`probe()` returns:

- `ok` when `verifyauth` answers `"OK"` (older sites) or an object with `canRead: true` (newer ones);
- `bad-credentials` for `UNAUTHORIZED`, `canRead: false` and HTTP 401 or 403;
- `unreachable` for a network error, a 30 s timeout, a body that is not JSON, a 3xx and any other
  status.

"ok" means the site is **readable with this credential or without one**: a site whose default role
already allows reading answers `canRead: true` to any header. A wrong token on such a site is not
caught by the probe, and its readings come through all the same.

## Pump record

`NightscoutPumpSource` implements `PumpSource` (`shared/src/pump/types.ts`). Its connection is its own:
the credential has the same shape as the glucose one and is stored as a version of `pump-<spaceId>`
by `source-connect` with `purpose: "pump"`; the database keeps `{ type, secretRef, connectedBy }`.

**The call.** `GET /api/v1/treatments.json?find[created_at][$gte]=<since, ISO>&find[eventType]=Combo
Bolus&count=<n>`, with the credential in `api-secret` as above. `Combo Bolus` is what tconnectsync
writes for every Tandem bolus; Temp Basal (hundreds a day), Sleep and every other treatment type are
filtered out in the query and never reach Nænsom. `n` is 200, or 1000 for a window longer than a
normal day plus three hours (a first run's 14 days, or a catch-up after a long outage).

**Paging.** Nightscout answers newest first. While a page comes back full, the next one adds
`find[created_at][$lte]=<oldest created_at seen>` and drops the `pump_event_id`s already read, so a
record that shares the boundary's time but did not fit on the full page is still read. A full page
whose oldest time is the cursor's own ends the paging (the cursor cannot move). At most five
pages: when the fifth is full too, the adapter stops and logs `pump.page-cap` with the count. The
cap is a guard against a runaway answer, not a cursor: records older than the fifth page are not
read, by this cycle or a later one. Five pages are 1000 records on a normal window and 5000 on a
first run, where tconnectsync writes a few dozen boluses a day; a `pump.page-cap` line means the
site holds something other than one pump's record, and is worth a look.

**Reservoir, site and sensor changes.** `fetchChangesSince(since)` makes four more reads of the same
endpoint: `find[eventType]=` `Site Change`, `Insulin Change`, `Sensor Start` and `Sensor Change`, each with
`find[created_at][$gte]=<since>` and `count=30` (the newest; only the newest of each part is used).
tconnectsync writes every fill as `Site Change` and names it in `notes` and `reason`: "Cartridge
Filled" is the reservoir (`cartridge`), "Cannula Filled" the site (`cannula`), "Tubing Filled" is
skipped. Any other `Site Change` is the site and `Insulin Change` the reservoir, as Nightscout's
careportal writes them. `Sensor Start` (tconnectsync, on a started or joined CGM session) and
`Sensor Change` (careportal) are a new sensor. A change keeps its kind, `created_at` and an id (`pump:<pump_event_id>`, or
`ns:<_id>` without one) and nothing else. The pump's own record wins: when the window holds a
`pump:` record of a part, the `ns:` records of that part are left out, whatever their dates, so a
sensor change typed into a follower app for a round hour never moves a countdown the pump is
keeping. A typed record counts only for a part the pump has reported nothing about.

**The window** is the pump cycle's: `since = max(now − 14 d, min(now − 24 h, lastPumpAt − 3 h))`.
Tandem's upload lags by up to an hour and can arrive in a burst; a full day every cycle plus three
hours behind the newest stored bolus catches late records without a cursor that could skip one.

**The mapping.** Each record keeps five fields and nothing else:

| Record field    | `PumpBolus`                                                                   |
| --------------- | ----------------------------------------------------------------------------- |
| `pump_event_id` | `sourceId` (the idempotency key; a duplicate in one answer is one bolus)      |
| `created_at`    | `ts` (UTC; `utcOffset` is ignored)                                            |
| `insulin`       | `units`, as recorded, at two decimals like the column                         |
| `notes`         | `kind`, below                                                                 |
| `carbs`         | `carbs`, rounded; left out when absent, null or outside 1–1000 g (bolus kept) |

| `notes`                                | `kind`      |
| -------------------------------------- | ----------- |
| `Standard Bolus`, `BLE Standard Bolus` | `standard`  |
| `Extended Bolus`                       | `extended`  |
| `Automatic Bolus`                      | `automatic` |
| anything else, or missing              | `other`     |

**What is dropped.** A record without `pump_event_id`, with a `created_at` that does not parse, with
an `insulin` value that is not a number or lies outside 0–50, or that is not an object, is dropped;
one `pump.dropped` line carries how many. A record of another `eventType` is ignored without counting.
`glucose`, `enteredBy`, `utcOffset`, `_id` and every other key are never read beyond the parse.

**The probe** is the glucose adapter's: `verifyauth`, with the same verdicts. At connect time
`source-connect` then reads the last day of boluses and answers `recentBoluses`; zero with a working
token is the form's warning (tconnectsync not running, or another site).

## Advisory review

`NightscoutReviewSource` (`review-source.ts`) reads what the iPhone app's advisory review is
computed from (`poller/README.md`, "Advisory review"). It is used by the poller's `live-review`
function and the local `review-figures` command, nowhere else, and it only reads.

- **Entries.** `GET /api/v1/entries/sgv.json` one day at a time (`find[date][$gte]`, `find[date][$lt]`,
  `count=1000`), four days at once. Doubled uploads are kept as they are: the statistics count
  five-minute slots, not rows.
- **Boluses.** `NightscoutPumpSource.fetchBolusesSince`, as [above](#pump-record).
- **Basal.** `GET /api/v1/treatments.json` with `find[eventType]=Temp Basal`, asked from a day
  before the window so a stretch that began earlier is included, paged backwards on `created_at`
  (1000 a page, at most eight pages). Each record is a rate in units an hour (`rate`, else
  `absolute`) and a `duration` in minutes, as the pump's uploader writes them. An uploader set to
  leave out stretches of zero basal makes the delivered figure too high for those hours.
- **Profile.** `GET /api/v1/profile.json`: the newest document's `defaultProfile` entry in `store`,
  with its `basal`, `carbratio` and `sens` arrays (`time` as `HH:MM`, `value`). `sens` in mmol/L is
  converted to mg/dL. A site without all three is read as having no profile, and the review answers `no-profile`.
- **The profiles in use over the window.** The pump's profile can change inside the days a review
  looks at, and each day is held against its own settings. The reader returns `history`: the
  profile in use from the window's start and from every moment it can change (a profile document
  beginning, a switch starting or lapsing), oldest first. An uploader such as tconnectsync writes
  no switch: it writes a new profile document whose `defaultProfile` is the pump's active profile,
  so the document in force at a moment is the newest that had begun. A span the reader cannot tell
  (the reasons below, or time before the oldest document) is null, and its days are counted under
  no settings. Nightscout sends ten documents unless asked, so the reader asks for 50.
- **Which profile is in use.** `GET /api/v1/treatments.json` with `find[eventType]=Profile Switch`, the newest 20. The profile in use is the document's default unless a switch in force (not lapsed, at or before the window's end) names another profile of the store. The reader gives no profile, and logs `review.profile-undecided` with a code, when it cannot tell: a switch that scales or shifts the profile (`switch-scaled`), one naming a profile the store does not hold (`switch-unknown-profile`), one older than the document it would overrule (`switch-older-than-profile`), a switch it cannot read or twenty lapsed ones in a row (`switch-unread`), a profile document it cannot read (`profile-unread`: the pump's profile changed and the site cannot say to what), or a document with several profiles and no default. Every proposal starts from these values, so a guess is worse than no review.

The fixtures for it are made up and written from the uploader's source, not captured from a site:
the shape has not been checked against a real one.

## Errors and logs

`NightscoutError.code` is the HTTP status (`"401"`) or `Timeout`, `Network`, `UnexpectedShape`; the
message is the code. No log line or error message contains the address, the token or a response
body. Nightscout does not lock accounts, so there is no back-off: a 401 every cycle takes the space
to `disconnected` after three, like any failure.

## Fixtures

`fixtures/nightscout/` holds hand-written responses with fictional data, the treatments ones included. They have not been checked
against a live site; that happens when the owner provides one (v0.5.0 task 10). Until then the shapes
follow Nightscout's published API documentation.
