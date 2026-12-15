import { z } from "zod";

import { LiveLanguage, LiveSubscriptionId, LiveUnit } from "./live";

/**
 * The advisory review in the iPhone app (plan 2026-12-14-ios-advisory-review; hard rule "Insulin",
 * owner 2026-12-14). This file is the one schema module that names pump settings to an AI model:
 * `shared/src/dosing.test.ts` holds the carve-out to exactly this module, the service folder
 * `shared/src/ai/review/` and the use `review`.
 *
 * Three shapes: what the model is given (`ReviewInput`: computed statistics for each set of
 * settings the pump ran on, and, when the phone's user has agreed to it, the fourteen days'
 * records themselves in `data`; hard rule "Raw readings", owner 2026-12-15), what it may answer (`ReviewAnswer`), and what the
 * phone gets after the code has checked every proposal (`LiveReview`).
 */

/** Days a review looks at; fewer do not carry a proposal. */
export const REVIEW_DAYS = 14;
/** The day is counted in blocks of this many hours, from midnight in the phone's time zone. */
export const REVIEW_BLOCK_HOURS = 3;
/** Share of the time that must have readings, in all and in each block a proposal rests on. */
export const REVIEW_MIN_COVERAGE_PCT = 70;
/** How far a proposed value may be from the value today. */
export const REVIEW_MAX_CHANGE_PCT = 10;
export const REVIEW_MAX_PROPOSALS = 3;
/** A block with lows on this many of the days blocks every proposal for more insulin around it. */
export const REVIEW_LOW_DAYS = 2;
/** A proposal for more insulin needs a block around it above the target for this share of the time. */
export const REVIEW_HIGH_PCT = 30;
/** Whole days the settings today must have been in force before a proposal can rest on them. */
export const REVIEW_MIN_SETTINGS_DAYS = 7;
/** Sets of settings the days are counted under: today's and the three with the most time. */
export const REVIEW_MAX_PERIODS = 4;
/** Reviews one phone may ask for in a day. */
export const REVIEW_DAILY_CAP = 3;
/** The target the shares are counted against, in mg/dL (3.9 to 10.0 mmol/L). */
export const REVIEW_TARGET_MGDL = { low: 70, high: 180 } as const;

const pct = z.number().int().min(0).max(100);
const count = z.number().int().min(0).max(10_000);
/** A time of day as "HH:MM"; "24:00" ends the last segment. */
export const ReviewClock = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/);

export const ReviewSetting = z.enum(["basal", "carbRatio", "correctionFactor"]);
export type ReviewSetting = z.infer<typeof ReviewSetting>;

/** One stretch of the day with one value of a setting, as the pump's profile has it. */
export const ReviewSegment = z.strictObject({
  from: ReviewClock,
  to: ReviewClock,
  value: z.number().positive(),
});
export type ReviewSegment = z.infer<typeof ReviewSegment>;

/** Glucose figures for one block of the day over a period's days, in the phone's glucose unit. */
export const ReviewBlock = z.strictObject({
  from: ReviewClock,
  to: ReviewClock,
  /** Share of the block's time that has readings. */
  coveragePct: pct,
  inTargetPct: pct,
  belowPct: pct,
  abovePct: pct,
  average: z.number().nullable(),
  /** Days with at least 15 minutes below the target in the block. */
  daysWithLow: count,
  /** Days with at least an hour above the target in the block. */
  daysWithHigh: count,
  /** The basal the pump delivered, as an average rate, or null when its record does not cover the block. */
  basalDelivered: z.number().nullable(),
  /** The basal the profile programs for the block, as an average rate. */
  basalProgrammed: z.number().nullable(),
});
export type ReviewBlock = z.infer<typeof ReviewBlock>;

export const ReviewMealPeriod = z.enum(["morning", "midday", "evening", "night"]);
export type ReviewMealPeriod = z.infer<typeof ReviewMealPeriod>;

const settings = z.strictObject({
  basal: z.array(ReviewSegment).min(1).max(48),
  carbRatio: z.array(ReviewSegment).min(1).max(48),
  correctionFactor: z.array(ReviewSegment).min(1).max(48),
});
const overall = z.strictObject({
  inTargetPct: pct,
  belowPct: pct,
  abovePct: pct,
  average: z.number().nullable(),
});

/**
 * The time the pump ran on one set of settings, and what the figures were then. The pump's profile
 * can change inside the fourteen days (another profile picked, or a value edited), so every day is
 * counted under the settings in force that day: a period is all the time under one set, which need
 * not be one stretch.
 */
export const ReviewPeriod = z.strictObject({
  /** The settings in force today. Exactly one period has it, the last. */
  current: z.boolean(),
  /** Whole days of the fourteen under these settings. */
  days: count,
  coveragePct: pct,
  settings,
  overall,
  blocks: z.array(ReviewBlock).length(24 / REVIEW_BLOCK_HOURS),
  /** Nights with no bolus by hand from 20:00 to 06:00: how far the glucose moved from 00:00 to 06:00. */
  nights: z
    .strictObject({
      count,
      driftAverage: z.number(),
      /** The pump's own automatic corrections in those nights, per night. */
      automaticPerNight: z.number(),
    })
    .nullable(),
  meals: z.array(
    z.strictObject({
      period: ReviewMealPeriod,
      from: ReviewClock,
      to: ReviewClock,
      count,
      carbsAverage: z.number(),
      beforeAverage: z.number(),
      /** From the value before to the highest value in the three hours after. */
      riseAverage: z.number(),
      /** Three hours after. */
      afterAverage: z.number(),
    }),
  ),
  /** Boluses by hand without carbs, with no meal around them. */
  corrections: z
    .strictObject({
      count,
      beforeAverage: z.number(),
      afterAverage: z.number(),
      /** How far the glucose fell in three hours for each unit given, on average. */
      dropPerUnitAverage: z.number(),
    })
    .nullable(),
  delivered: z
    .strictObject({
      dailyTotal: z.number(),
      bolusPct: pct,
      basalPct: pct,
      automaticPerDay: z.number(),
    })
    .nullable(),
});
export type ReviewPeriod = z.infer<typeof ReviewPeriod>;

const weekday = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

/**
 * One day of the records a review is computed from, in the phone's time zone: what the sensor
 * read, what the pump gave and which settings it ran on. No name and nothing of the site.
 */
export const ReviewDay = z.strictObject({
  /** The local date. The first and the last day are part days: the fourteen days end now. */
  date: z.iso.date(),
  weekday,
  /** One value for every five minutes from 00:00, in the phone's unit; null where there is none. */
  glucose: z.array(z.number().nullable()).max(300),
  boluses: z
    .array(
      z.strictObject({
        at: ReviewClock,
        /** As the pump recorded it; a very small one rounds to 0. */
        units: z.number().nonnegative(),
        /** The carbs the pump's calculator was given, or null for a bolus without any. */
        carbs: z.number().nullable(),
        /** One the pump gave by itself. */
        automatic: z.boolean(),
      }),
    )
    .max(300),
  /** The basal rate the pump delivered, an entry where it changes; null where its record says nothing. */
  basal: z.array(z.strictObject({ at: ReviewClock, rate: z.number().nullable() })).max(300),
  /** The period whose settings the pump ran on, an entry where it changes: 1 is the first of `periods`, 0 none of them. */
  settings: z.array(z.strictObject({ at: ReviewClock, period: count })).max(300),
});
export type ReviewDay = z.infer<typeof ReviewDay>;

export const ReviewInput = z.strictObject({
  locale: LiveLanguage,
  glucoseUnit: LiveUnit,
  days: z.literal(REVIEW_DAYS),
  /** Days of the fourteen with readings for at least half the day. */
  daysWithData: count,
  coveragePct: pct,
  target: z.strictObject({ low: z.number(), high: z.number() }),
  /** Over all fourteen days, whatever the settings were. */
  overall,
  /** The settings today: every proposal starts from these. The same as the current period's. */
  settings,
  /** Oldest first, the current one last. One period when the settings did not change. */
  periods: z.array(ReviewPeriod).min(1).max(REVIEW_MAX_PERIODS),
  /** Whole days counted under no period: settings that could not be read, or in force under a day. */
  daysNotCounted: count,
  /**
   * The records themselves, a day at a time, oldest first. Only when the phone's user has agreed
   * that they go to the AI service (`LiveReviewRequest.records`); otherwise the model gets the
   * figures above and nothing else.
   */
  data: z
    .array(ReviewDay)
    .max(REVIEW_DAYS + 2)
    .optional(),
});
export type ReviewInput = z.infer<typeof ReviewInput>;

/** The period under the settings today: the one a proposal may rest on. */
export function currentPeriod(input: ReviewInput): ReviewPeriod {
  const period = input.periods[input.periods.length - 1];
  if (period === undefined) throw new Error("a review input has at least one period");
  return period;
}

const text = z.string().trim().min(1).max(600);

/** One proposed change as the model writes it: a setting, the segment it starts at, two values and why. */
export const ReviewAnswerProposal = z.strictObject({
  setting: ReviewSetting,
  /** The start of the profile segment the change is for. */
  from: ReviewClock,
  current: z.number().positive(),
  proposed: z.number().positive(),
  reason: text,
});
export type ReviewAnswerProposal = z.infer<typeof ReviewAnswerProposal>;

/** The model's answer. No field is optional: an empty list or an empty string says "none". */
export const ReviewAnswer = z.strictObject({
  observations: z.array(text).min(1).max(6),
  proposals: z.array(ReviewAnswerProposal).max(REVIEW_MAX_PROPOSALS),
  other: z.array(text).max(5),
  /** Why there is no proposal, when there is none; otherwise empty. */
  noProposalReason: z.string().trim().max(600),
});
export type ReviewAnswer = z.infer<typeof ReviewAnswer>;

/** A proposal that passed every check, with the segment's end filled in from the profile. */
export const ReviewProposal = z.strictObject({
  setting: ReviewSetting,
  from: ReviewClock,
  to: ReviewClock,
  current: z.number().positive(),
  proposed: z.number().positive(),
  reason: text,
});
export type ReviewProposal = z.infer<typeof ReviewProposal>;

/** `POST /api/live/review`, with the device secret in `x-device-secret`. */
export const LiveReviewRequest = z.object({
  subscriptionId: LiveSubscriptionId,
  /** The phone's IANA time zone: the day's blocks are counted in it. */
  timezone: z.string().min(1).max(64),
  /**
   * The user of this phone has agreed that the fourteen days' readings, boluses and basal records
   * themselves go to the AI service, not only figures computed from them. An app from before that
   * choice leaves it out and gets a review from the figures alone.
   */
  records: z.boolean().optional(),
});
export type LiveReviewRequest = z.infer<typeof LiveReviewRequest>;

/** 200: the review. Nothing of it is kept on the server. */
export const LiveReview = z.strictObject({
  madeAt: z.iso.datetime(),
  days: z.literal(REVIEW_DAYS),
  coveragePct: pct,
  /** The unit glucose figures and the correction factor are in. */
  glucoseUnit: LiveUnit,
  observations: z.array(text).max(6),
  proposals: z.array(ReviewProposal).max(REVIEW_MAX_PROPOSALS),
  /** Proposals the model made that the checks refused. */
  droppedProposals: z.number().int().min(0).max(REVIEW_MAX_PROPOSALS),
  other: z.array(text).max(5),
  noProposalReason: z.string().max(600).nullable(),
});
export type LiveReview = z.infer<typeof LiveReview>;

export const LiveReviewErrorCode = z.enum([
  "validation",
  "bad-device-secret",
  /** The review is not set up on this server. */
  "off",
  /** The review is not open to this Nightscout site. */
  "not-allowed",
  /** Fewer than 14 days, or too many gaps. */
  "too-little-data",
  /** The site has no pump profile to read. */
  "no-profile",
  "nightscout-refused",
  "nightscout-unreachable",
  "rate-limited",
  /** The day's reviews are used. */
  "cap-reached",
  "ai-unavailable",
  /** The model's answer did not pass the checks. */
  "ai-rejected",
]);
export type LiveReviewErrorCode = z.infer<typeof LiveReviewErrorCode>;

/** 400, 401, 403, 404, 409, 422, 429, 502 or 503. */
export const LiveReviewError = z.strictObject({ error: LiveReviewErrorCode });
export type LiveReviewError = z.infer<typeof LiveReviewError>;
