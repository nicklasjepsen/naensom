# App Store listing, English (en)

The text for App Store Connect's English (U.K.) localisation, and the same text for English (U.S.)
if that is the primary language. Copy the text inside each fenced block as it is. The Danish
localisation is `listing.da.md`, with the same content and the same copy rules, including what
it says about the advisory review: the section "REVIEW" and the two lines under "GOOD TO KNOW"
are for a build that carries the review, and `listing.da.md` says what to put back for one that
does not.

## App name (max 30)

```text
nænsom
```

## Subtitle (max 30)

```text
Glucose on your lock screen
```

## Promotional text (max 170)

```text
Follow the glucose from your own Nightscout site on the lock screen, in the Dynamic Island and on the CarPlay screen. Always with how old the reading is.
```

## Description (max 4000)

```text
nænsom shows the glucose from your own Nightscout site, so you can follow along without opening an app. It is made for parents, grandparents, teachers, carers and anyone else who would like to see how things are going.

nænsom needs a Nightscout site that a CGM sends its readings to.

GETTING STARTED
The person who looks after the Nightscout site sends you a link. Tap it on your iPhone and nænsom sets itself up. You can also scan the link's QR code, or type the site's address and a token that can only read.
To see how it works first, tap "Try the demo". It shows made-up readings.

WHAT nænsom SHOWS
• The newest reading with its arrow, the change since the one before, and how old the reading is, such as "3 min ago".
• A curve over the last 3, 6 or 12 hours.
• A Live Activity on the lock screen and in the Dynamic Island. nænsom's server keeps it up to date with every new reading, even when the app is closed.
• The same Live Activity in the Apple Watch Smart Stack and on the CarPlay screen, so you can see it there too.
• Widgets for the home screen and the lock screen.
• Colours by your own thresholds: green between low and high, yellow outside, red at or beyond the urgent values, and grey when the reading is more than 15 minutes old. The thresholds come from the Nightscout site, and you can adjust them yourself.
• mmol/L or mg/dL.
• Danish and English.

LOW AND HIGH REMINDERS
If you like, nænsom sends a notification when the glucose goes below low or above high, and when no new readings have come for 20 minutes. You can also get one when it rises fast above, or falls fast below, a level you choose. It is a reminder: it follows silent mode and Focus like any notification, and it does not replace the CGM app's alarms.

REVIEW (ONLY FOR SOME SITES)
For the Nightscout sites that the person who runs nænsom's server has opened it for, nænsom has a review. When you ask for it, and once you have said yes to it in the app, an AI model looks at the last 14 days from the site (the glucose readings and what the pump recorded) and at figures worked out from them, and says what the numbers show. It may propose changes to the pump's settings for you to go through with your diabetes team. Every proposal is kept within fixed limits that nænsom checks itself. nænsom changes nothing on the pump, and never proposes what to give now, for a meal or a high glucose. For every other site there is no review, and the app shows no button for it.

GOOD TO KNOW
• nænsom shows data from your own Nightscout site. It only reads, and never changes anything on the site.
• nænsom is not approved as a medical device.
• nænsom makes no treatment decisions. Outside the review it gives no treatment advice, and the review's proposals are for you and your diabetes team to decide on.
• Keep the CGM app and its alarms. nænsom shows the glucose; it does not monitor it.
• Every reading is shown with its age, so an old value never looks new.

PRIVACY
The site's address and the token stay on your phone and with nænsom's server in Western Europe, which keeps the Live Activity up to date. The server stores no readings, only the time of the newest one. If you ask for a review, the server reads the last 14 days from the site and sends them to an AI service, once you have said yes to that in the app: the glucose readings, what the pump recorded, the pump's settings and the figures the server works out from them, with no name, no address and no token. Neither the readings nor the review are kept on the server. No ads and no tracking. "Remove this phone" in Settings deletes it all again in one tap.

nænsom is free.
```

## Keywords (max 100, comma-separated, no spaces after commas)

```text
blood sugar,diabetes,cgm,nightscout,follower,live activity,widget,type 1,mmol,reading,parent,child
```

## What's New in 0.1.0 (max 4000)

Not shown for a first version; see `listing.da.md`.

```text
The first version. Follow the glucose from your own Nightscout site in the app, on the lock screen, in the Dynamic Island and on the CarPlay screen, with colours by your own thresholds and low and high reminders.
```

## Other fields

The same as Danish: support URL `https://naensom.jepsen.ninja/support`, privacy policy URL
`https://naensom.jepsen.ninja/privacy`, category Medical, age rating 4+, price Free.
