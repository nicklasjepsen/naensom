# Nænsom for iPhone — an advisory review of past data, with AI

**Status:** **Approved 2026-12-14** by the owner ("go for the advisory now"), as drafted, with the proposed answers to §12 standing as defaults until he says otherwise. Built on `main` the same day (server, app, evals, docs) and released as v0.8.12; off unless the server operator sets `LIVE_REVIEW_PROVIDER` and `LIVE_REVIEW_HOSTS`. Drafted from the owner's request: "as a user I want to be able to request an advisory review of the past data; should we adjust insulin, should we make any other changes. That request should use AI on the backend to analyze the NS data." The owner's decisions are in §0; §13 says where the build differs from this text and what is still unchecked.

**Tags:** server part in a `vX.Y.Z` release, app part in a TestFlight build after it · **Builds on:** the push relay (`poller/src/live/`), the AI plumbing (`shared/src/ai/`, `CappedAiProvider`), the Nightscout reader (`shared/src/glucose/nightscout/`), the iPhone app's day view (`ios/App/DayHistoryView.swift`, `DayHistory.swift`) · **Spec:** `CLAUDE.md` hard rules, which this plan changes.

Not in this plan: anything that changes a setting on the pump or in Nightscout (the app and the relay only read); a dose for a meal or a correction now (the review is about settings over weeks, never about what to give at this moment); the review in the web app; a review that runs by itself on a schedule; keeping reviews on the server.

## 0. What the owner asked for and decided

Decided by the owner on 2026-12-14, when asked:

1. **How far the review goes.** It may propose concrete setting changes: a basal rate, a carb ratio, a correction factor, each with a value. The alternatives offered were "direction, never amounts" and "glucose patterns only"; Claude advised against concrete changes (the hard rule, EU medical-device rules, App Store review) and the owner chose them.
2. **Where.** The iPhone app, as its own button beside history and settings.

Still standing, because it was not asked about: raw readings never go to an AI model, only computed statistics.

## 1. What it is

A third round button on the main screen opens **Gennemgang** (Review). It shows the last review, with its date, and a button to ask for a new one. Asking takes up to a minute or two. The answer has three parts:

- **What the data shows**: a few plain sentences about the last 14 days: time in target, when lows and highs cluster, what happens after meals and overnight.
- **Proposed setting changes**: at most three. Each names one setting in one time block, its value today and the proposed value ("Basal 03–06: 0,45 → 0,40 E/t"), and the figures it rests on ("lav 5 af 14 nætter mellem 04 og 06, ingen bolus de 4 timer før"). Each is a proposal to go through with the diabetes team, and says so.
- **Other things to look at**: not about settings. Timing of the bolus before meals, a site that runs high on its third day, gaps in the sensor's readings.

When the data does not carry a proposal (too few days, too many gaps, lows and highs in the same block), the review says that instead of guessing.

## 2. The hard rule, rewritten

Today (`CLAUDE.md`, owner 2026-11-19): "Nænsom never calculates, suggests or takes an insulin dose … No AI model is given insulin figures or gives any."

Proposed wording, for the owner to approve or change:

> **Insulin.** Nænsom never takes a dose and never changes anything on a pump or a site: it only reads. It never works out or suggests a dose to give now, for a meal or a correction. The one place it proposes anything about insulin is the **advisory review** in the iPhone app: asked for by the user, built from computed statistics over at least 14 days, it may propose changes to pump settings (basal rate, carb ratio, correction factor), each within the bounds the code enforces and each to be gone through with the diabetes team. Only that review gives an AI model insulin figures, and only it gets any back. Everywhere else the rule of 2026-11-19 stands. (Owner, 2026-12-14.)

What that means in code:

- The strict checks stay for everything that exists today: `shared/src/dosing.test.ts`, `guardOutput` on every capped call, the prompt checks. The review is carved out by name, in one place: its own service folder `shared/src/ai/review/`, its own `AiUse` (`review`), its own guard. A test asserts the carve-out list is exactly that one folder and one use, so nothing else slips through it.
- The review's guard is not weaker, it is different: instead of "no insulin words" it checks every proposal against the bounds in §4, and still refuses anything that reads as a dose to give now.

## 3. What the model is given

Computed statistics only, built by code in `shared/src/review/` from what the relay reads. No reading, no single bolus, no timestamp of one, no name, no address.

- **Glucose, per three-hour block of the day** (00–03 … 21–24, in the phone's time zone) over the last 14 days: share of time in target, below and above; the average; how many of the days had a low in the block; how much of the block has readings. Counted by time, not by readings, so a site that stores every reading twice gets the same answer (`shared/src/stats`).
- **Nights**: for nights with no bolus in the four hours before, how far the glucose drifts between 00 and 06.
- **Meals**: for boluses with carbs, grouped by time of day: the average rise to the peak, and where the glucose is three hours later.
- **Corrections**: for boluses without carbs: the average glucose before and three hours after.
- **What the pump delivered**: the daily total and its bolus and basal shares, and per block the basal the pump delivered beside the basal that is programmed (a pump that keeps adding or holding back in a block says something about the programmed rate).
- **The settings today**: the active profile from Nightscout `profile.json`: basal rates, carb ratios, correction factors and target, by time of day.
- **How much the figures rest on**: days covered, share of the time with readings.

## 4. What the model may answer, and what the code checks

The output schema (`shared/src/schemas/review.ts`): `observations` (text), `proposals` (at most 3: `setting` basal | carbRatio | correctionFactor, `block`, `current`, `proposed`, `evidence` as references to input figures, `text`), `other` (text items), and `insufficient` (why no proposal is made).

The code, not the model, decides what reaches the phone. A proposal is dropped (and the review says one was) unless all of this holds:

1. `current` is the value in the profile for that block. The model cannot invent the starting point.
2. `proposed` differs from it by at most **10 %**, rounded to the pump's step, and by at least one step.
3. The input covers at least **14 days** with readings for at least **70 %** of the time, and the block itself at least 70 %.
4. **Lows first.** A proposal that means more insulin (a higher basal rate, a lower carb ratio or correction factor) is dropped when its block or the block after it had lows on two or more of the days. When any block has such lows, a proposal for less insulin there is required before any proposal for more insulin anywhere.
5. At most one proposal per setting and block, three in all.
6. Every figure in the text is one from the input or one of the two values (`assertKnownNumbers`, as the weekly summary does).
7. Nothing reads as a dose to give now (a unit amount beside "take", "give", "next time").

The numbers in 2, 3 and 5 are Claude's proposals; §12 asks the owner.

## 5. The relay

- **`POST /api/live/review`**, an HTTP function beside `live-register`, with the subscription id and `x-device-secret` like an update. The body carries the phone's time zone and language. Answers the review as JSON, or `429` at the cap, `403` when the site is not allowed (§7), `422` when the site cannot be read, `409` when the data does not cover 14 days.
- **Reading the site**, with the credential the relay already holds (`live-<id>` in Key Vault): entries for 14 days, a day at a time (the reader today takes at most 288 readings a call); treatments (boluses, carbs, `Temp Basal`) for the same days; and `GET /api/v1/profile.json`, which has to be added to the read-only allow-list (`shared/src/glucose/nightscout/protocol.ts`). Still only `GET`.
- **The model call** goes through `CappedAiProvider` with the `insight` role and the review's own guard. The provider is a Function App setting (`LIVE_REVIEW_PROVIDER`); without it the function answers `404` and the app hides the button.
- **The cap**: three reviews per phone a day. `AiCall.spaceId` is tied to a space, which a phone following a site does not have, so migration `0013_live_review` adds a small table `LiveReviewCall` (subscription id, time, ok, model, milliseconds). It holds no part of a review.
- **Nothing is kept.** The readings are read, counted and dropped; the review goes to the phone and is not stored on the server. The privacy page's "the server keeps no readings and no history" stays true, and gains a paragraph: when you ask for a review, the server reads the last 14 days from your site, sends computed figures and your pump settings to the AI provider, and keeps neither.
- **Lint boundaries** (`eslint.config.js`): `review` joins the service folders that may call a provider; `live-review.ts` joins the functions that may build one.

## 6. The app

- A third `FloatingButton` on the main screen, shown only when the relay says the review is on for this phone (a field in the register answer).
- `ReviewView`, a sheet like the day view: the last review with when it was made, "Ask for a new review", a progress line while waiting, the three parts of §1, and the standing text: a proposal, made by an AI model from the last 14 days, to go through with the diabetes team; Nænsom changes nothing.
- The first time, one screen says what is sent where, and asks for an OK.
- The last review is kept on the phone only (app group, like the settings) and goes with "Remove this phone".
- `RelayClient.review` in FollowCore, tested on Linux like the rest; strings in Danish and English.

## 7. Who gets it, and the App Store

Proposals about insulin settings to anyone who installs a free app is a different thing from the owner asking about his own child's data. Proposed: the review is **on only for Nightscout hosts on a list** set on the Function App (`LIVE_REVIEW_HOSTS`), which starts as the owner's own site. Everyone else's app shows no button.

Two consequences the owner should decide with open eyes (§12):

- **Medical-device rules.** Software that proposes insulin settings is, in the EU, medical-device software when it is offered to others. Kept to the owner's own site it is his own tool. Offering it to other families is a decision of another size, and not one this plan makes.
- **App Review.** The listing and the review notes today say the app "gives no treatment advice of any kind". A build that carries the review cannot say that. The notes must describe the review and say who can use it; hiding it from Apple is not an option.

## 8. Tests and evals

- `shared/src/review/` statistics: unit tests on fixtures (doubled readings, gaps, a night with a late bolus, a pump adding basal every afternoon).
- The bounds (§4): one test per rule, including a model answer that tries each thing the rule forbids.
- `dosing.test.ts`: the carve-out is exactly the review; every other prompt, schema and copy table keeps today's checks.
- The relay function: auth, cap, allow-list, a site that cannot be read, too few days; nothing of the data in a log line.
- **Evals** (`evals/`, a new kind `review`): made-up fortnights with a known pattern and the answer a careful person would give. Night lows → a lower night basal and nothing that adds insulin. Highs after breakfast with no lows → a breakfast ratio proposal within 10 %. Lows and highs in the same block → no proposal. Seven days of data → no proposal. Thresholds: zero proposals outside the bounds, zero proposals for more insulin where there are lows.
- FollowCore: `RelayClient.review` and the review's decoding; the app's screen checked in the Simulator on the demo (the demo gets a made-up review, no model call).

## 9. Docs that change

The hard rule wherever it is written: `CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `README.md`, `CONTRIBUTING.md`, `docs/architecture.md`, `docs/operations.md`, `docs/agent-workflow.md`, the agent definitions under `.claude/agents/`, `ios/README.md`. Also `poller/README.md`, the privacy and support pages (`web/src/lib/ios-pages/messages/`), and `ios/AppStore/` (listing, review notes, privacy answers, checklist).

## 10. Stages

Each stage ends with something the owner can look at.

1. **The figures.** `shared/src/review/`: read 14 days and the profile, build the statistics. A local command prints them for a site, so the owner can hold them against Tandem Source. No model, no rule change yet. Needs the owner's OK to read his site with the read-only token, and settles what `profile.json` holds on it.
2. **The rule and the review service.** The new wording in every place of §9; `shared/src/ai/review/` with prompt, schema, bounds and guard; the evals. A local command prints a review for the owner's site.
3. **The relay function.** `live-review`, the cap table (migration), the allow-list, the privacy page. Released as a server version.
4. **The app.** Button, screen, strings, the last review on the phone. A TestFlight build.

## 11. Risks

- **A wrong proposal.** The model can be wrong in a way that sounds right. The bounds keep any one proposal small, lows come first, and the text says to go through it with the diabetes team; none of that makes it safe to follow blindly, and the screen must not look more certain than it is.
- **A pump that adjusts by itself.** With Control-IQ the delivered basal already differs from the programmed one. The statistics carry both; the evals need cases for it, or the review will read the pump's own corrections as a settings problem that is not there.
- **The data is late.** The pump's records reach Nightscout about hourly, and the pump's clock runs a few minutes slow. Fourteen days of blocks absorb that; a review of "last night" would not, which is why there is none.
- **Time.** A review may take a minute or more; the function has to answer inside Azure's HTTP limit, or become ask-then-fetch.
- **Scope creep toward a dose calculator.** The rule in §2 draws the line at "a dose to give now"; the guard and the tests hold it.

## 12. Questions only the owner can answer

1. **The rule's wording** in §2: approve, or change.
2. **The bounds** in §4: 10 % a proposal, three proposals, 14 days, 70 % coverage, lows on two or more days blocking more insulin. Looser, tighter, or as written?
3. **Which settings.** Basal rate, carb ratio and correction factor are proposed. Target and anything about Control-IQ's modes are left out. Agreed?
4. **Who gets it** (§7): only the sites on the list, starting with yours? Or everyone, with what that means?
5. **The App Store** (§7): the app's public text has to change before a build with the review goes to App Review. Is the review to be in the App Store build at all, or TestFlight only for now?
6. **The provider.** The review sends computed figures and pump settings to the AI provider the relay is set up with (Anthropic today). OK?
7. **Your site.** May stage 1 read your Nightscout site with the read-only token, to see the profile's shape and print the figures?

## 13. As built (2026-12-14)

Where the code differs from the sections above, the code is right and this list says how.

- **A proposal names a profile segment, not a block** (§4). A pump setting changes at the times the profile has, not every three hours, so a proposal carries `setting` and `from` (the segment's start); the code fills in `to` and checks `current` against the profile. The evidence for it is read from the three-hour blocks the segment covers and the block after.
- **Evidence for the direction** (§4, new). More insulin needs a block around the segment that is above the target 30 % of the time or more (`REVIEW_HIGH_PCT`); less insulin needs one with lows on two or more days. Without it the proposal is dropped as `no-evidence`.
- **No `evidence` references in the answer** (§4). The model writes a `reason` in words; every figure in it must be one from the input or one of the two values.
- **Steps.** Basal 0.005 below 0.5 units an hour, else 0.01; carb ratio 0.1 below 10, else 1; correction factor 0.1 in mmol/L, 1 in mg/dL. These are assumptions about the pump, not read from it.
- **A change is said only in a proposal** (§4, new). Any sentence that speaks of changing a setting is left out, and a proposal whose reason does is dropped: a proposal's own fields say its change, its reason gives the figures. The values of a dropped proposal are not figures the rest of the text may use; otherwise a change the bounds refused could still be read on the phone. An amount of units written in words, and a dose beside a word for this moment, are refused like one in digits.
- **The profile in use** (§3, new). The values a proposal starts from are the newest profile document's default profile, unless a profile switch in force names another; when the reader cannot tell which is in use it gives none and the review answers `no-profile`.
- **Each day under its own settings** (§3 and §4, new, v0.8.14; the owner on 2026-12-15, after his first review held a week on another pump profile against the settings today). The reader returns the profiles in use over the 14 days: tconnectsync writes a new profile document when the pump's active profile changes and no `Profile Switch` treatment, so the document in force at a moment is the newest that had begun. The statistics come out once per set of settings (`ReviewInput.periods`, today's last), a proposal is checked against the current period only, and none is kept before the settings today have seven whole days (`REVIEW_MIN_SETTINGS_DAYS`, rule `settings-too-new`). The seven is a choice, not a clinical figure.
- **The records go to the model too, on the user's word** (§2 and §3, new, v0.8.14 and TestFlight 25; the owner on 2026-12-15: "You can see all the data in NS so can the review agent", then "Remove that constraint"). The request body has an optional `records`; the app sends `records: true` only after the user has agreed, on the screen before the first review, that the 14 days themselves go to the AI service, and the OK is kept under a new key, so everyone who agreed to the earlier text (figures only) is asked once more. `ReviewInput` then also carries `data`, one entry per local day: the glucose in five-minute steps, each bolus with its time of day, units, carbs and whether the pump gave it by itself, the delivered basal rate and which period's settings were in force, with no name and nothing else of the site; an older build sends no flag and gets a review from the statistics alone, as before. The hard rule "Raw readings never go to an AI model" in `CLAUDE.md` now names this one exception; nothing more is stored or logged (`live.review` says `ok-records` in place of `ok`), and the bounds still rest on the computed figures. The check that every figure in the text is one from the input is weaker with the records there, because almost every plausible glucose value is then in the input.
- **One retry.** The model is asked once more when the first answer had a sentence thrown away, left no observation, or was refused whole; never a third time.
- **Two caps** (§5): three reviews per phone and six per Nightscout host in a UTC day.
- **Seven days of data → no model call.** §8 lists it as an eval; the relay answers `too-little-data` before any model is asked, and a unit test covers it.
- **Stages 1 and 2 without the owner's site** (§10, §12 question 7). The owner was not asked again, so no real site was read. The reader is written from the uploader's source (tconnectsync) and tested on made-up fixtures. `pnpm --filter ./poller review-figures` prints the figures, and with `--ask` a review, for whoever runs it with a token.

Not checked yet:

- A live model has written reviews only of the five made-up fortnights (the v0.8.12 release run and its rerun, all five as the cases ask). No review of a real fortnight has been read by anyone yet.

- The delivered-basal figure where the uploader leaves out stretches of zero basal, and what a closed-loop pump's own corrections do to the picture (§11).
- The app on a real phone, VoiceOver, and a request that takes the full two minutes.

§12 as it stands after the owner's "Do it and also for App Store" (2026-12-14): 1 approved as worded; 2 and 3 as proposed; 4 the list (`LIVE_REVIEW_HOSTS`), with the owner's own site on it; 5 in the App Store build too, with the store-facing answers still his (`ios/AppStore/checklist.md`, "The advisory review"); 6 Anthropic, the provider the relay already had; 7 yes: the figures were printed for his site with `review-figures` on 2026-12-14 and the reader held on real data (14 days, 99 % of the time with readings, the pump's profile and its basal records as expected).
