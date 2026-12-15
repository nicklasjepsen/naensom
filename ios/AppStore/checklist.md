# Submission checklist

The steps from an uploaded build to "Submit for Review", in order, for nænsom 0.1.0. Plan
`docs/superpowers/plans/2026-11-08-ios-follower-app.md` §6 and §7 (stage 6). **Owner** marks the
steps only the owner can do: they need the Account Holder or Admin role in App Store Connect, a
legal judgement, or his name.

## The advisory review

Added 2026-12-14 (plan `docs/superpowers/plans/2026-12-14-ios-advisory-review.md` §7 and §12). A
build with the review is a different thing to submit than the one the rest of this checklist was
written for: it proposes changes to pump settings (a basal rate, a carb ratio, a correction
factor), made by an AI model from computed statistics and, once the user has agreed to it in the
app (build 25 on), the 14 days' glucose readings and pump records themselves, and bounded in code,
for the user to go through with the diabetes team. It changes nothing on a pump and never proposes a dose to give
now. It is on only for Nightscout sites the relay's operator has listed (`LIVE_REVIEW_HOSTS`) and
for the demo, and only while the relay has a provider (`LIVE_REVIEW_PROVIDER`).

The kit describes it as it is: `review-notes.md` has a section on it and a demo step, the listings
have a section on it and no longer say the app gives no treatment advice, and `app-privacy.md`
says what a review reads, sends and keeps. Nothing is hidden from App Review. What follows cannot
be settled in this folder: each line is a store-facing answer that was right for an app that only
shows readings and needs the owner's decision for a build with the review. None of them is
guessed here, and no build with the review is submitted before all are answered.

- [x] **Is the review in the App Store build at all**, or in TestFlight builds only for now (plan §12, question 5)? **In the App Store build too** (owner, 2026-12-14: "Do it and also for App Store"). The lines below are still his to answer before that build is submitted. The app shows the button whenever the relay
      answers `reviewOn`, so "not in the App Store" means the production relay has no provider
      set, or a build without the screen. External TestFlight testers also go through Beta App
      Review. If the answer is no: take the review out of `review-notes.md` and the listings
      again, as each file says how.
- [ ] OWNER DECISION NEEDED: **The demo shows the review to everyone** while the relay has a provider (it has one in production since 2026-12-14, on the owner's go to turn the review on): the relay answers `reviewOn` for the demo and a made-up review with two
      proposals, so App Review and anyone who taps "Try the demo" see the feature, though only
      listed sites get a real one. Wanted, or is the demo to be without it (a relay change)?
- [ ] OWNER DECISION NEEDED: **Regulated medical device** (App Store Connect → App Store
      Regulations & Permits). The answer "No" of 2026-11-20 was given for an app that shows
      readings. Software that proposes changes to insulin pump settings may be medical-device
      software in the EU when it is offered to others (plan §7); kept to the owner's own site it
      is his own tool, but an App Store build is offered to everyone, even with the feature
      closed to them. A legal question: the owner answers it, with advice if needed, before a
      build with the review is submitted. Until then the listings say "not approved as a medical
      device" (a fact) instead of "not a medical device" (a judgement).
- [ ] OWNER DECISION NEEDED: **Age rating, "Medical or Treatment Information"**. The answer below
      ("None", 4+) rests on "it gives no diagnosis, guidance, medication or treatment
      information". The review is guidance around the management of a medical condition.
      "Infrequent" makes the app 13+, "frequent" 16+; which one applies to a feature most users
      cannot open is the owner's call. "Health or Wellness Topics" needs the same second look.
- [ ] OWNER DECISION NEEDED: **The AI provider, by name.** The review sends computed statistics
      about one person's glucose and the pump's settings to a third-party AI provider, and, from
      build 25 and once the user has agreed on the first-time screen, the 14 days' glucose
      readings and pump records themselves (boluses and delivered basal, with date and time of
      day; no name, no address, no token). Apple's
      guideline 5.1.2(i) asks for a clear statement of where personal data is shared with
      third-party AI, and permission first. The app asks first, but says "an AI service", because
      the provider is a server setting. Is naming it on the privacy page and in the review notes
      enough, or must the first-time screen name it (the relay would then have to tell the app)?
      And is the provider itself agreed (plan §12, question 6), with terms that keep the data out
      of its own use?
- [ ] **Re-check the App Privacy answers in App Store Connect** (added 2026-12-15). From server
      v0.8.14 and build 25, health data itself (14 days of glucose readings and pump records)
      goes to the AI provider when the user agrees; before, only computed statistics did. Any
      answer already entered was given for the earlier state. Go through data types, "linked to
      you" and purposes again with `app-privacy.md` ("The advisory review and third-party AI",
      the open points), and check that the privacy page says the same. **Owner.**
- [ ] OWNER DECISION NEEDED: **App Privacy, "Product Interaction".** The relay keeps one row per
      review request for seven days (`app-privacy.md`). The file counts it under Health; whether
      to tick Usage Data → Product Interaction as well is the owner's call.
- [ ] OWNER DECISION NEEDED: **How plainly the listing names it.** The listings describe the
      review inside the copy check below ("the pump's settings", no setting named, and "what to
      give now" for a dose). That check was a choice for a store page that had nothing to say
      about treatment. Keep it, or let the listing name the three settings and say "insulin"?
- [ ] OWNER DECISION NEEDED: **A screenshot of the review** for the listing (`screenshots.md` has
      none). A feature the listing describes but most users cannot open: show it, or not?

## Before App Store Connect

- [ ] **The relay runs in production**: `live-register` and `live-poll` deployed with the production
      APNs environment, so the demo and the Live Activity work for a TestFlight or App Store build.
- [ ] **Deletion holds what the privacy answers promise**: the relay's idle (30 days) and no-token
      cleanups in `poller/src/live/relay.ts` delete the Key Vault secret before the row, like
      `removeSubscription` does, or a sweep removes `live-*` secrets with no row (`app-privacy.md`,
      "Retention"). A poller change, outside this kit.
- [ ] **The support and privacy pages are live** at `https://naensom.jepsen.ninja/support` and
      `https://naensom.jepsen.ninja/privacy`, in Danish and English. The privacy page matches
      `app-privacy.md`. Apple checks that both URLs open.
- [ ] **The host name works**: `naensom.jepsen.ninja` serves those pages and
      `/.well-known/apple-app-site-association` (`ios/README.md`, "Follow-ups outside `ios/`").
      The host rename is waiting for the owner; until it is done, the two URLs must point somewhere
      that answers. **Owner.**
- [x] **The real icon** replaces the placeholder (`App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png`):
      a lower-case n, white on green, drawn by `scripts/make-icon.swift` (owner, 2026-11-20).
- [ ] **The listing matches the build.** Every feature in `listing.da.md` and `listing.en.md` must
      be in the build that is submitted (App Review guideline 2.3). Check in particular:
  - [ ] **Widgets**: plan stage 5, not in the app at the time of writing. If the build has none,
        delete the "Widgets" line from both descriptions and the "widget" keyword.
  - [x] **Apple Watch Smart Stack and CarPlay** (the owner tried CarPlay, 2026-11-20): the Live Activity's small family is declared
        (`LiveActivity/GlucoseLiveActivity.swift`). It appears there from iOS 18 (Watch) and iOS 26
        (CarPlay). Check once in Xcode's CarPlay simulator.
  - [ ] **Low and high reminders**: the relay sends them in production. Each has its own switch from
        the release that carries migration `0012_range_alerts`; that release goes out before the app
        build with the two switches.
  - [ ] **Rising-fast and falling-fast reminders**: the relay sends them in production (it needs the
        release that carries migration `0011_trend_alerts`).
  - [ ] **The advisory review**: the section "GENNEMGANG" / "REVIEW" in the listings and the
        section on it in `review-notes.md` are there only if the submitted build and the
        production relay carry the review (migration `0013_live_review`, a provider set), and
        only once "The advisory review" above is answered. Otherwise they come out, as each file
        says how.
- [ ] **TestFlight on the owner's own iPhone** for a few days (plan §7, stage 6), including the push
      test through the 8-hour restart on a real phone (current after it is the aim; plainly stale is
      acceptable, plan §9 decision 6). **Owner** (his phone).
- [x] **Screenshots captured** per `screenshots.md`, both languages, both sizes (2026-11-20, by a UI
      test in the Simulator; the files are kept outside the repo).
- [ ] **Copy check by hand** (a choice for the store page; the app itself shows the pump's own
      insulin figures since 2026-11-19): the listing, review notes and screenshot captions contain none of the
      words in `shared/src/dosing-vocabulary.ts` (`insulin`, `dosis`, `dose`, `dosing`, `ratio`,
      `correction`, `korrektion`, `ICR`, `ISF`, `IE`, `IU`, `bolus`). The review notes are the exception, and speak
      plainly: they say that the app never takes a dose and never calculates or suggests one to give now,
      name the two pump figures the app shows ("Insulin on board", "Insulin left"), describe the day view
      (each bolus, and bolus and basal added up, as recorded), and describe the advisory review with the
      three settings it can propose a change to; the listings use none of those words, the section on the
      review included ("The advisory review" above asks whether that should stay so).
      Re-run after any edit:
      `    grep -inwE 'insulin|dosis|dose|dosing|ratio|correction|korrektion|ICR|ISF|IE|IU|bolus' ios/AppStore/listing.*.md`
      (no output is the pass).
- [ ] **Lengths**: name and subtitle at most 30 characters, promotional text 170, description and
      What's New 4000, keywords 100. Apple counts the keyword field in bytes on some screens: the
      Danish keywords are 92 characters, 95 bytes with æ, ø and å. Checked for this version with a
      script over the fenced blocks; re-check after edits.

## In App Store Connect

1. **Create the app record** (Apps → +, New App). **Owner.**
   - Platform iOS; name **nænsom**; primary language **Danish**; bundle ID `ninja.jepsen.naensom`;
     SKU `naensom-ios`; user access Full Access.
   - If "nænsom" is taken, App Store Connect says so here; the owner chooses a variant (for example
     "nænsom – blodsukker"), and the listings change to match.
2. **App Information** (General → App Information).
   - Localisations: Danish (primary) and English (U.K.); add English (U.S.) with the same text if
     wanted. Subtitle per `listing.*.md`.
   - Category: **Medical**, no secondary category.
   - Content Rights ("Does your app contain, show, or access third-party content?"): **No**
     recommended. The app shows only the user's own data, from a Nightscout site the user (or the
     family) runs and chose to connect, like a mail app showing the user's own mail; it ships no
     content of anyone else's. If the owner reads the question more strictly, the answer is "Yes"
     with "I have the necessary rights", since the user grants access with their own token.
     **Owner** confirms.
   - Age Rating: the honest answers come out at **4+**:
     - Every content description (violence, sexual content, profanity, horror, alcohol, gambling,
       contests and the rest): **None**.
     - **Medical or Treatment Information: None**, for a build without the advisory review: the app
       shows readings and colours; it gives no diagnosis, guidance, medication or treatment
       information (Apple's definition: "diagnoses or guidance around the management of medical
       conditions"). "Infrequent" would make it 13+, "frequent" 16+. A build with the review gives
       such guidance, and "None" is then not an honest answer: see "The advisory review" above.
     - **Health or Wellness Topics: No** (no self-care or lifestyle recommendations).
     - Unrestricted web access: **No** (the privacy and support links open those two pages only).
     - User-generated content, messaging, advertising, social media: **No**.
     - Parental controls and age assurance: **No**.
   - **Regulated medical device** (App Store Regulations & Permits → Declare Regulated Medical
     Device): required for apps in the Medical category in the EEA, UK and US. The expected answer is
     **No**: Nænsom is not cleared, registered or certified as a medical device anywhere. Whether it
     _should_ be (a secondary display of CGM data with low and high notifications, used by families
     in the EU) is a legal question, not a form field. The owner's answer is **No** (2026-11-20); the copy already says it is not a medical device and does not replace the CGM app's
     alarms. That answer was for an app without the advisory review; for a build with it, see "The
     advisory review" above before answering.
   - **Export compliance**: already answered by the build (`ITSAppUsesNonExemptEncryption` false,
     HTTPS only through Apple's APIs); App Store Connect does not ask again.
3. **Pricing and Availability**: price **Free** (tier 0). Availability: all countries, or Denmark
   first if the owner prefers. **Owner** chooses. Pre-orders off.
4. **App Privacy**: enter the answers in `app-privacy.md`, then the privacy policy URL. The
   "linked to the user" answer is the owner's call; the file recommends Yes. For a build with the
   advisory review, the AI provider is a third party that receives health data (from build 25, with
   the user's OK, the readings and pump records themselves): the questions about it are under "The
   advisory review" above. **Owner.**
5. **The version (0.1.0)**, per localisation: promotional text, description, keywords, support URL,
   marketing URL (empty), screenshots from `screenshots.md`. What's New is not shown for a first
   version. Copyright: "2026" and the account holder's name. **Owner** for the name.
6. **Build**: choose the build uploaded with `fastlane beta` or `scripts/upload-testflight.sh`
   (version 0.1.0, the newest build number that passed TestFlight). It must have finished
   processing.
7. **App Review Information**: sign-in required **off**; contact name, phone and email (**owner**);
   notes from `review-notes.md`. No attachment needed.
8. **Version release**: "Manually release this version" is the safer first choice, so the owner
   chooses the moment. **Owner.**
9. **Add for Review**, then **Submit to App Review**. **Owner** (or whoever holds the Admin role).

## After submitting

- Apple usually answers within one to a few days; a Medical app may get questions (plan §6). Answer
  in App Store Connect's Resolution Center. Typical questions and where the answers are:
  - "How do we test without an account?": the demo, step by step in `review-notes.md`.
  - "Is this a medical device / is it cleared?": it is not cleared, registered or certified; it
    shows the user's own data and makes no treatment decisions (`review-notes.md`, "Health
    disclaimer"). For a build with the advisory review the answer is the owner's, from "The
    advisory review" above, and never "it gives no treatment advice".
  - "What does the AI review do, and who can use it?": `review-notes.md`, "The advisory review".
  - "Why frequent Live Activity updates / time-sensitive notifications?": `review-notes.md`.
- When approved: tag the approved version as `ios-vX.Y.Z` (plan, "Tags").
- On a rejection: fix, upload a new build (next build number), update `review-notes.md` and the
  listing in this folder in the same PR as the fix, and resubmit.
