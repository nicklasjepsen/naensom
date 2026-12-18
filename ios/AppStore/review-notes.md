# Notes for App Review

Paste the fenced text into App Store Connect → the version → **App Review Information → Notes**.
Set **Sign-in required** to off: the app has no accounts. The contact fields (first and last
name, phone, email) take the owner's details in App Store Connect; they are not written here.

Keep the notes in English. They state facts the reviewer can check in the build; update them when
the app changes (a new screen, a new push, a feature that moves).

```text
WHAT nænsom IS
nænsom shows the glucose readings from the user's own Nightscout site, on the iPhone, in a Live Activity on the lock screen and in the Dynamic Island, and (through the Live Activity) in the Apple Watch Smart Stack and on the CarPlay screen. It is meant for family members and carers who follow a person with diabetes.

Nightscout is a free, open-source web app that people with diabetes run themselves (their own website). Their CGM uploads a glucose reading to it every five minutes. The data on a Nightscout site belongs to its owner; nænsom only reads it, with a read-only token the site's owner creates and shares in a link. nænsom never writes to the site.

HOW TO TRY IT WITHOUT A NIGHTSCOUT SITE
No account or sign-in is needed.
1. Open the app. On the first screen, tap "Try the demo" (Danish: "Prøv demoen").
2. The app now follows made-up readings: a smooth curve between about 3.7 and 11.8 mmol/L (67 to 213 mg/dL), one reading every five minutes. The phone draws them from a formula, and our server sends the same made-up readings to the Live Activity by push. No real person's data is used.
3. The Live Activity starts on its own. Lock the phone or swipe the app away: the Live Activity on the lock screen and in the Dynamic Island keeps updating every five minutes, because our server pushes each new reading.
4. Under the glucose value the demo shows two made-up figures as an insulin pump reports them about itself ("Insulin on board" and "Insulin left", each with its age) and, beside the app's name, the pump's battery as a small battery symbol. With a real site they are read from the same Nightscout site, where the pump's own uploader writes them; the app shows them exactly as reported and calculates nothing.
5. The round calendar button in the bottom right corner opens one day at a time: that day's curve, the time in the target range, and what the pump recorded as delivered that day (each bolus with its time, and the bolus and basal added up). In the demo these are made up too. It is a record of the past, shown as recorded.
6. The round button with a magnifying glass, left of the calendar button, opens "Review" (Danish: "Gennemgang"). It is the advisory review described in the next section. In the demo the review is made up by our server: no data is read and no AI model is called.
7. Settings (the round gear button in the bottom right corner) shows the unit (mmol/L or mg/dL), the four colour thresholds, the Live Activity switches, "All reminders" (one switch over every reminder), the low and high reminders with the level each applies from, the rising-fast and falling-fast reminders with the level each applies from, the privacy and support links, the disclaimer, and "Remove this phone".
8. To see a reminder: under "Low and high reminders" in Settings, turn on "Low" and "High" (each has its own switch) and allow notifications. The demo curve crosses the reminders' default levels (above 10.0 mmol/L and below 4.4 mmol/L) within each three-hour cycle, and the server then sends one notification.

Settings also has "Invite someone", for the owner of a Nightscout site: with an admin token for their own site, it creates a separate read-only token for each person they invite and sends it as a link or QR code, and "Remove" deletes that token again. It works only with a real Nightscout site and the site owner's admin token, so it shows only the request for that token in the demo. It changes nothing on the site except creating and deleting those read-only tokens.

The app follows the phone's language: Danish if Danish comes before English in the phone's preferred languages, otherwise English.

THE ADVISORY REVIEW (ONLY FOR NIGHTSCOUT SITES OUR SERVER'S OPERATOR HAS LISTED, AND THE DEMO)
This build has one feature that gives advice about treatment. It is described in full here.

What it is. When the user asks for it, the app asks our server for a review of the last 14 days. The server reads those 14 days from the user's Nightscout site (glucose readings, what the insulin pump recorded as delivered, and the pump's settings), works out statistics from them (the share of time in the target range for each part of the day, how the glucose moves overnight and after meals, how much the pump delivered), and sends the 14 days themselves (the glucose readings, the pump's boluses and the basal it delivered, each with its date and time of day), the statistics and the pump's settings to an AI model run by a third-party AI provider (Anthropic). The app asks for a review only after the user has agreed to exactly that on the screen described below. No name, no site address and no access token goes to the model. The answer has three parts: what the numbers show; at most three proposed changes to pump settings (a basal rate, a carb ratio or a correction factor, each for one stretch of the day, with the value today and the proposed value); and other things to look at that are not about settings.

What bounds it. Our server's code, not the model, decides what reaches the phone. A proposal is dropped unless all of this holds: its starting value is the one in the pump's own profile; the proposed value is at most 10 % from it; the 14 days have readings for at least 70 % of the time, in all and in the hours the proposal is about; and where there were low readings on two or more of the days, nothing that means more insulin is proposed. The app writes the two values itself from the checked figures and says how many proposals were left out. When the data does not carry a proposal, the review says so and proposes nothing.

What it never does. It changes nothing on a pump and nothing on the Nightscout site: the app and our server only read. It never proposes a dose to give now, for a meal or for a high reading. It never runs by itself: only when the user asks, at most three times a day per phone.

What the user is told. Before the first request, one screen says what a review is and what is sent where, and asks for an OK: that our server reads the last 14 days from the user's Nightscout site and sends them to an AI service (the glucose readings, the pump's boluses and basal, the pump's settings and the figures the server works out from them), that no name, no address and no token is sent, and that neither the readings nor the review are kept on the server. Nothing is requested until the user taps "That's fine". A user who agreed to an earlier version of that screen, which said that only figures were sent, is shown the new one once and asked again. With every review the app says, in the body text size and not behind a tap: the review is made by an AI model from 14 days of figures; see it as a proposal and go through it with your diabetes team before you change anything; nænsom changes nothing on the pump; and, with proposals, first check that the values under "Today" match the pump. The screen uses no ticks, no "recommended" and no colours for more or less.

Who has it. Only phones that follow a Nightscout site that our server's operator has put on a list (at the time of writing, the developer's own family's site), and the demo. For every other site the app shows no button for it and our server refuses the request.

How to see it. In the demo: tap the round button with a magnifying glass, tap "That's fine" on the first screen, then "Ask for a review". The demo's review has two made-up proposals.

HEALTH DISCLAIMER
nænsom is not cleared, registered or certified as a medical device. It shows readings; it does not diagnose and does not monitor. It never takes a dose, never changes anything on a pump, and never calculates or suggests a dose to give now: the pump figures it shows are the pump's own, displayed as reported, and the day view only adds up what the pump recorded as already delivered. The one place it gives advice about treatment is the advisory review above: proposals for pump settings, which the user and their diabetes team decide on. The app says, on the first screen, in Settings and in the store listing: "Keep the CGM app and its alarms. nænsom shows the glucose; it does not monitor it." Every value is shown with its age ("3 min ago"), and turns grey with "No new readings" when the newest reading is more than 15 minutes old, so an old value never looks current. The colours (green, yellow, red, grey) follow thresholds from the user's Nightscout site or the user's own settings; they are colours only.

WHY THE LIVE ACTIVITY USES FREQUENT UPDATES (NSSupportsLiveActivitiesFrequentUpdates)
A CGM produces a new reading every five minutes, which is 288 readings a day. The Live Activity is the main way people use the app: it must show the newest reading with the app closed and the phone locked. The app does not run in the background to do this; our server reads the Nightscout site and sends one ActivityKit push per new reading, and nothing more often than that. Before an activity reaches Apple's 8-hour limit, the server ends it and starts a new one with a push-to-start push, so the lock screen keeps the current reading. The user can turn the Live Activity off in Settings at any time.

WHY TIME-SENSITIVE NOTIFICATIONS
The optional low and high reminders (off until the user turns them on) say that a reading went below the level the user chose for low or above the one for high, or that no new readings have arrived for 20 minutes. Such a message is relevant now, not later, so it is marked time-sensitive. It is not a critical alert: it follows silent mode and Focus like any other notification, and the app and the notification text say that it does not replace the CGM app's alarms. One notification when a reading crosses a threshold, then at most one every 30 minutes while readings stay out of range. The optional rising-fast and falling-fast reminders (each off until the user turns it on) say that the glucose is rising fast above, or falling fast below, the level the user chose for it; they are the same kind of notification, at most one of each every 30 minutes.

DATA
The app sends the Nightscout address and read-only token, push tokens, and the unit, language and the reminders' levels to our server (Western Europe), which needs them to send the Live Activity updates. The server stores no readings, only the time of the newest one. When the user asks for a review, having agreed to it on the screen before the first one, the server reads 14 days from the Nightscout site, works out statistics, and sends those 14 days (glucose readings, boluses and basal with their dates and times), the statistics and the pump's settings to the AI provider named above, with no name, address or token; it keeps neither the readings nor the review, only one line per request for seven days (the time, whether it succeeded, the site's host name), which is what the daily limit counts. The review itself is kept on the phone only. No ads, no tracking, no third-party analytics. "Remove this phone" in Settings deletes the server's copy at once; an unused copy is deleted after 30 days.

CONTACT
See the contact details in App Review Information. We answer in English or Danish.
```

## Before pasting

- The demo needs the relay running in production (`live-register` and `live-poll` in the poller,
  plan §4) with the production APNs environment. Try "Try the demo" on a TestFlight build first:
  the Live Activity must update with the app closed.
- The notes say an unused copy is deleted after 30 days. That holds only once the relay's idle
  cleanup deletes the Key Vault secret before the row (`app-privacy.md`, "Retention").
- If the widgets are not in the submitted build yet, nothing here needs to change (the notes do not
  mention them), but the listing does: see `checklist.md`.
- The advisory review section must match the build and the server on the day of submission. It describes TestFlight build 25 on with server v0.8.14 on: the 14 days' records go to the model once the user has agreed (`records: true` on the request; `ios/README.md`, "Review"). An earlier build sends no such flag and gets a review from the statistics alone, and the notes for it would say so. The provider named above is the one the production relay is set up with (`LIVE_REVIEW_PROVIDER=anthropic`, 2026-12-14); change it if that changes. The privacy page says "an AI service" and does not name it yet (`checklist.md`, "The AI provider, by name"). The bounds (10 %, 70 %, 14 days, low readings on two or more days,
  three proposals, three reviews a day) are the constants in `shared/src/schemas/review.ts`, and
  the checks themselves are in `shared/src/ai/review/`; check them again if either changes. The
  demo shows the review only while the relay has a provider set (`reviewOpenFor` in
  `poller/src/live/review.ts`); try it on the TestFlight build first. If the submitted build is
  not to carry the review at all (`checklist.md`, "The advisory review"), the section, step 6, the
  sentence about it in the health disclaimer and the sentence in "Data" come out, and the
  disclaimer goes back to "gives no treatment advice of any kind".
- The numbers in step 2 and step 5 come from `poller/src/live/demo.ts` and the app's `DemoCurve`
  (FollowCore), and the reminders' default levels from `RangeReminder`. Check them again if either
  changes.
