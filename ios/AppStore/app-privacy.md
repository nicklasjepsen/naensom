# App Privacy answers

The answers for App Store Connect → the app → **App Privacy**, matched to what the code collects
at the time of writing (`ios/App/RelaySync.swift`, `ios/App/ReviewController.swift`, `RelayClient`
and `Review.swift` in FollowCore, the relay in `poller/src/live/`, the `LiveSubscription` and
`LiveReviewCall` models in `shared/prisma/schema.prisma`). Apple's
definitions are at <https://developer.apple.com/app-store/app-privacy-details/>. The privacy policy
at `https://naensom.jepsen.ninja/privacy` must say the same things.

Re-check this file whenever the registration body (`LiveRegisterRequest` in `shared/src/schemas/`),
the review's request, its input to the AI model or its call table (`shared/src/schemas/review.ts`,
`shared/src/review/`, `poller/src/live/review.ts`), the `LiveSubscription` table or the app's
network calls change. Apple's answers are part of the
listing: a change in what is collected needs new answers before the release that ships it.

## What leaves the phone, and where it goes

| From the phone                                                                                                                                                                                                                             | Kept where                                                                                                                                                                                                                | For how long                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Nightscout address and read-only token                                                                                                                                                                                                     | Key Vault secret `live-<subscriptionId>`; the host name alone in `nightscoutHost`                                                                                                                                         | Until "Remove this phone", invalid push tokens, or 30 days unused |
| Push-to-start token, Live Activity push token, APNs device token                                                                                                                                                                           | `pushToStartToken`, `activityPushToken`, `deviceToken`                                                                                                                                                                    | The same                                                          |
| Unit, language, four thresholds, the low and the high reminder on/off, the levels of the rising-fast and falling-fast reminders, APNs environment                                                                                          | `unit`, `language`, `*Mgdl`, `alertsOn`, `lowAlertsOn`, `highAlertsOn`, `risingFastMgdl`, `fallingFastMgdl`, `apnsEnvironment`                                                                                            | The same                                                          |
| A device secret (made by the server, sent back on update)                                                                                                                                                                                  | SHA-256 only, `deviceSecretHash`                                                                                                                                                                                          | The same                                                          |
| On a review request (`POST /api/live/review`, only when the user asks): the subscription id, the device secret, the phone's time zone and, from build 25, `records: true` (the user's OK that the 14 days themselves go to the AI service) | The time zone and the flag are used for the request and not kept. One row per request in `LiveReviewCall`: subscription id, the site's host name, the AI provider and model, whether it succeeded, how long it took, when | Seven days (rows older are deleted when a review is asked for)    |
| The client IP (on every HTTP request)                                                                                                                                                                                                      | Only in the rate limiter's memory (`RateLimiter` in `register.ts`), never stored or logged                                                                                                                                | Ten minutes to an hour, in memory                                 |

What the relay derives and keeps: `lastReadingAt` (the time of the newest reading, not its value),
`lastAlertKind` and `lastAlertAt` (whether the last reminder was low, high or no new readings, and
when), `lastTrendKind` and `lastTrendAt` (whether the last trend reminder was rising fast or
falling fast, and when), `lastPushAt`, `activityStartedAt`, `failures`, `createdAt`, `lastSeenAt`.

Retention, as the code stands (2026-11-09): "Remove this phone" deletes the Key Vault secret
first and then the row (`removeSubscription` in `relay.ts`), so a failure leaves the row to retry.
The idle cleanup after 30 days and the cleanup of a subscription that never got a push token do it
the other way round (`runLivePoll` and `checkSubscription` in `relay.ts`): the row goes first, and
if the secret's delete then fails, nothing retries it, so that address and token can stay in Key
Vault with no row pointing at them. Deleted secrets are also kept soft-deleted for 7 days
(`softDeleteRetentionInDays` in `infra/modules/keyvault.bicep`) before Azure purges them. The
"30 days" answer and the privacy policy hold only once those two paths delete the secret first (or
a sweep removes `live-*` secrets without a row); that fix belongs in the poller, before submission
(`checklist.md`). The policy should also say that a deleted copy is purged within 7 days.

What it does not keep: glucose values. The relay reads the site, puts the newest value in one push
to Apple and forgets it (`relay.ts`, `payloads.ts`). The logs carry the subscription id and outcome
codes only, never an address, token, value or IP (`log.*` calls in `register.ts` and `relay.ts`).
The app reads Nightscout directly for its own screen; those readings stay on the phone. The QR
scanner's camera frames are processed on the phone only.

**The advisory review** (the iPhone app's "Gennemgang"; on only for Nightscout hosts the relay's
operator has listed, and the demo). The phone sends nothing about health with the request: the
relay reads the site itself, with the credential it already holds. As the code stands (2026-12-15,
from v0.8.14 of the server and TestFlight build 25 of the app; until then the AI provider got
computed statistics and the pump's settings only, and the hard rule in `CLAUDE.md` was changed by
the owner that day):

- **Read**: 14 days of entries, the treatments of the same days (boluses, carbohydrate, basal
  records) and the site's profile (`GET` only), counted and dropped in the same request.
- **Sent to the AI provider** (a third party; the one `LIVE_REVIEW_PROVIDER` names): computed
  statistics (`ReviewInput` in `shared/src/schemas/review.ts`: shares of time in, below and
  above the target per three-hour block, averages, counts of days with lows and highs, the basal
  delivered and programmed per block, averages around meals and corrections, daily totals) and the
  pump's settings for each set of settings it ran on in the 14 days (basal rates, carb ratios,
  correction factors by time of day), with the language and the glucose unit. And, **when the
  request carries `records: true`**, the 14 days' records themselves (`ReviewInput.data`, one
  entry per local day): the date and weekday, the glucose readings (one value per five minutes
  from 00:00), every bolus (time of day, units, the carbohydrate given to the pump's calculator,
  whether the pump gave it by itself), the basal rate the pump delivered from each time it
  changed, and which set of settings was in force. The app sends `records: true` from build 25,
  and only after the user has agreed to it on the first-time screen (below); a request without it
  (an earlier build) sends the statistics and the settings only, with no single reading, no single
  bolus and no timestamp of one. Either way: no name, no address, no token, no subscription id and
  nothing else of the site. This is health information about one person, and it leaves our
  servers; with the records it is that person's glucose and pump history for two weeks, dated,
  not figures computed from it.
- **Kept on the server**: no reading and no part of the review. One `LiveReviewCall` row per
  request, as in the table above, for the daily cap; it says that a review was asked for a site,
  and when.
- **Kept on the phone**: the newest review (app group `UserDefaults`, key `review.last`), the OK
  to the first-time screen and whether the relay says the review is on (the app's own
  `UserDefaults`). "Remove this phone" deletes all three. The OK is kept under a new key from
  build 25 (`review.consented.records`): an OK given to the earlier text, which said figures only,
  does not count, so the screen is shown once more to everyone who gave it.
- **Logs**: the subscription id and an outcome code, as for the rest of the relay.

A demo subscription (`isDemo`, address `demo`) stores no address and no token; its readings are
made up by `demo.ts`, and its review is made up too, with no read and no model call.

## The answers

**Do you or your third-party partners collect data from this app?** Yes.

Third-party partners here are processors acting for the app: Microsoft Azure (the relay, the
database, Key Vault, in West Europe), Apple (push delivery) and, for the advisory review only, the
AI provider the relay is set up with, which receives, once the user has agreed to it in the app,
the 14 days' glucose readings and pump records of the person the site belongs to, with the computed
statistics and the pump's settings (from a build before 25: the statistics and the settings only),
and only when a user asks for a review. There is no third-party SDK in the
app: no analytics, no crash reporter, no ads (`ios/project.yml` has no package dependencies other
than FollowCore).

### Data types collected

- [x] **Health & Fitness → Health**
  - Why: the thresholds the user sets (low, high and the two urgent values), the levels of the
    rising-fast and falling-fast reminders, whether the last reminder was for a low or a high
    reading or a fast rise or fall and when (`lastAlertKind`, `lastAlertAt`, `lastTrendKind`,
    `lastTrendAt`), and the
    time of the newest reading are health information about a person, kept on our server. The
    stored Nightscout token also gives the server access to that person's glucose readings, which
    it reads every few minutes and passes to Apple in pushes (not stored). For the advisory review
    the server also reads 14 days of that person's readings and pump records, and sends them, once
    the user has agreed to it in the app, to the AI provider, with computed statistics and the
    pump's settings (not stored on our server; the provider's own retention is in its terms, which
    the privacy policy must point to). The row that says a review was asked for is health-related
    too.
  - Linked to the user's identity: **Yes** (see "Linked or not linked" below).
  - Used for tracking: **No**.
  - Purposes: **App Functionality** only (the Live Activity updates and the reminders).
- [x] **Identifiers → Device ID**
  - Why: the APNs push-to-start token, the Live Activity push token and the device token for the
    reminders identify this phone's app to Apple's push service, and the server keeps them
    (`pushToStartToken`, `activityPushToken`, `deviceToken`). The subscription id the server
    assigns ties them together.
  - Linked: **Yes**. Tracking: **No**. Purposes: **App Functionality**.
- [x] **Other Data → Other Data Types**
  - Why: the Nightscout site's address and its read-only token. The address often contains a
    family's name, and the token opens the site's data. Kept in Key Vault, the host name also in
    `nightscoutHost` (for rate limiting and support).
  - Linked: **Yes**. Tracking: **No**. Purposes: **App Functionality**.

### Data types not collected

- [ ] Contact Info (name, email, phone, address): the app has no accounts and asks for none.
- [ ] Health & Fitness → Fitness: nothing.
- [ ] Financial Info, Location, Sensitive Info, Contacts: nothing.
- [ ] User Content (photos, audio, messages, customer support, other): the QR scanner reads the code
      on the phone and sends no image.
- [ ] Browsing History, Search History, Purchases: nothing.
- [ ] Identifiers → User ID: there is no user or account; the subscription id is per install and is
      declared under Device ID.
- [ ] Usage Data (product interaction, advertising data): no analytics in the app. The one record
      of something the user did is the `LiveReviewCall` row (a review was asked for, and when),
      kept seven days for the daily cap and covered under Health above. Whether Apple's "Product
      Interaction" should be ticked for it as well is the owner's call (`checklist.md`, "The
      advisory review").
- [ ] Diagnostics (crash data, performance data, other): no crash or performance SDK. The relay's
      own operational logs (outcome codes per subscription id, in App Insights) are generated on the
      server and carry nothing from the phone beyond the subscription id already declared. Apple's own
      crash reports, which users opt in to share, are collected by Apple, not by us.
- IP address: not collected in Apple's sense. It is sent with each request and held only in memory
  for the rate limit, then discarded (Apple: data "sent to your servers then immediately discarded
  after servicing the request" need not be disclosed). Verify that App Insights keeps its default
  IP masking for the function app before relying on this (`poller/host.json` and the App Insights
  resource in `infra/`); if it ever stores client IPs, the answer changes.

### The advisory review and third-party AI

Apple's guideline 5.1.2(i) asks an app to say clearly where personal data is shared with third
parties, third-party AI included, and to get explicit permission first. The app's first-time
screen does the asking: it says that the server reads the last 14 days from the site and sends
them to "an AI service" (the glucose readings, the pump's boluses and basal, the pump's settings
and the figures the server works out from them), that no name, no address and no token is sent,
that neither readings nor the review are kept on the server, and it sends nothing until the user
taps "Det er i orden" / "That's fine". Until build 25 the screen said that only figures and the
pump's settings were sent; an OK given to that text is not carried over, and the new screen is
shown once to everyone who gave it. It does not name the provider, because the provider is a server setting the app
does not know. `checklist.md` ("The advisory review") lists this for the owner: whether naming the
provider on the privacy page is enough, or the screen must name it.

The purposes stay **App Functionality** and tracking stays **No**: the records and the statistics
are sent to produce the review the user asked for and for nothing else. That holds only while the
provider's terms say it does not use the data for its own purposes (training included); check them
before answering.

**Open for the owner since 2026-12-15** (`checklist.md`, "The advisory review"). The answers above
were written when only computed statistics left our servers. Now the readings and the pump records
themselves do, when the user agrees. None of the following is decided here:

- **Data types.** Health was already ticked and the records are health data, so this file adds no
  type. Whether that one tick still describes it well enough, now that two dated weeks of one
  person's glucose and pump history go to a third party, is to be re-checked against Apple's
  definitions in App Store Connect.
- **Linked to the user.** Already **Yes**, and the change gives no reason to weaken it: the
  records go without a name, an address or a token, but with dates and times of day, and they are
  not de-identified in Apple's sense.
- **Purposes.** "App Functionality only" now rests on the provider's terms for the records, not
  only for figures: how long the provider keeps what it is sent, and that it uses none of it for
  its own purposes. If its terms do not say that for the account the relay uses, the purposes
  answer changes.
- **The privacy policy** must say the same as this file and the first-time screen: the 14 days
  themselves, not only figures.

### Tracking

**Does this app use data for tracking?** **No.** No data is combined with other companies' data
for advertising, and nothing is shared with a data broker. The app does not show the App Tracking
Transparency prompt, because it does not track.

### Advertising

No data is used for third-party advertising or for the developer's own advertising or marketing.
The only purpose answered anywhere is App Functionality.

## Linked or not linked

The brief for this kit said "health data linked to the device only, not to identity". App Store
Connect does not ask that question: it asks, per data type, whether the data is **linked to the
user's identity**, and Apple counts data as linked unless it was de-identified before collection,
and counts anything that is personal data under privacy law as linked. The relay keeps the health
fields next to push tokens and a Nightscout host name (which often names a family), so it is
personal data under the GDPR (pseudonymous, not anonymous), and the honest answer is **Linked:
Yes** for all three types. The label then reads "Data Linked to You: Health, Identifiers, Other
Data" and "Data Used to Track You: none".

Answering "Not linked" would need the relay to hold nothing that can be tied back to a person,
which it cannot do while it must reach one phone with one family's readings. The owner decides;
this file recommends Yes.

## Before submitting

- [ ] The privacy policy at `https://naensom.jepsen.ninja/privacy` is live and lists the same data,
      purposes, retention (removal in one tap, 30 days unused) and the server's region, and names
      Microsoft and Apple as processors.
- [ ] Nothing in the app or relay changed after this file's last check (see the top).
- [ ] App Insights IP masking checked (above).
- [ ] The relay's idle and no-token cleanups delete the Key Vault secret before the row, or a sweep
      removes orphaned `live-*` secrets (see "Retention" above).
- [ ] If the submitted build carries the advisory review: the privacy policy says what a review
      reads, what goes to the AI provider (with the user's OK, the 14 days' readings and pump
      records themselves) and that neither readings nor the review are kept, names
      the provider and points to its terms; the section "The advisory review" above still matches
      `poller/src/live/review.ts` and `shared/src/review/`; and the owner's answers in
      `checklist.md` ("The advisory review") are in.
