import { REVIEW_DAYS } from "../schemas/review";
import type { ReviewBasal, ReviewBolus, ReviewProfile, ReviewReading, ReviewSource } from "./stats";

/**
 * A made-up fortnight for tests, evals and the demo: no person's data. `glucose` says what the
 * sensor read at a minute of a day (null for a gap), `boluses` what the pump gave that day, and
 * `basal` the rate it delivered; left out, the pump delivers what the profile programs.
 */
export interface Fortnight {
  /** mg/dL at `minute` of day `day` (0 is the oldest), or null where there is no reading. */
  glucose: (day: number, minute: number) => number | null;
  boluses?: (
    day: number,
  ) => { minute: number; units: number; carbs?: number; automatic?: boolean }[];
  basal?: (day: number, minute: number) => number;
  profile?: ReviewProfile;
  /** The pump ran on another profile for the first `days` days, and on `profile` from then on. */
  earlier?: { days: number; profile: ReviewProfile };
  /** Every reading stored twice, as a phone and a watch that both upload do. */
  doubled?: boolean;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The fortnight ends here: a midnight in UTC, so day and minute are plain arithmetic. */
export const FIXTURE_NOW = Date.UTC(2026, 10, 29);

/** One basal rate, one carb ratio and one correction factor (54 mg/dL is 3.0 mmol/L) all day. */
export const FLAT_PROFILE: ReviewProfile = {
  basal: [{ minute: 0, value: 0.5 }],
  carbRatio: [{ minute: 0, value: 12 }],
  sensitivityMgdl: [{ minute: 0, value: 54 }],
};

/** Settings that change over the day, as a pump's profile does. */
export const DAY_PROFILE: ReviewProfile = {
  basal: [
    { minute: 0, value: 0.45 },
    { minute: 180, value: 0.5 },
    { minute: 360, value: 0.6 },
    { minute: 1320, value: 0.45 },
  ],
  carbRatio: [
    { minute: 0, value: 12 },
    { minute: 360, value: 8.5 },
    { minute: 660, value: 12 },
  ],
  sensitivityMgdl: [
    { minute: 0, value: 63 },
    { minute: 360, value: 54 },
  ],
};

export function programmedAt(profile: ReviewProfile, minute: number): number {
  return [...profile.basal].reverse().find((entry) => entry.minute <= minute)?.value ?? 0;
}

/** What a review source reads for `fortnight`: readings every five minutes, boluses, basal by the half hour. */
export function fortnightSource(
  fortnight: Fortnight,
  overrides: Partial<ReviewSource> = {},
): ReviewSource {
  const profile = fortnight.profile ?? FLAT_PROFILE;
  const { earlier } = fortnight;
  const start = FIXTURE_NOW - REVIEW_DAYS * DAY;
  const readings: ReviewReading[] = [];
  const boluses: ReviewBolus[] = [];
  const basal: ReviewBasal[] = [];
  for (let day = 0; day < REVIEW_DAYS; day += 1) {
    for (let minute = 0; minute < 1440; minute += 5) {
      const mgdl = fortnight.glucose(day, minute);
      if (mgdl === null) continue;
      const ts = start + day * DAY + minute * MINUTE + 20_000;
      readings.push({ ts, mgdl });
      if (fortnight.doubled) readings.push({ ts: ts + 40_000, mgdl });
    }
    for (let minute = 0; minute < 1440; minute += 30) {
      basal.push({
        ts: start + day * DAY + minute * MINUTE,
        rate:
          fortnight.basal?.(day, minute) ??
          programmedAt(day < (earlier?.days ?? 0) && earlier ? earlier.profile : profile, minute),
        minutes: 30,
      });
    }
    const settings = day < (earlier?.days ?? 0) && earlier ? earlier.profile : profile;
    for (const bolus of fortnight.boluses?.(day) ?? []) {
      // A meal's bolus is what the pump's calculator gives for its carbs on that day's carb ratio,
      // so the records agree with the settings they are held against.
      const ratio = [...settings.carbRatio].reverse().find((e) => e.minute <= bolus.minute)?.value;
      boluses.push({
        ts: start + day * DAY + bolus.minute * MINUTE,
        units:
          bolus.carbs !== undefined && ratio !== undefined
            ? Math.round((bolus.carbs / ratio) * 10) / 10
            : bolus.units,
        carbs: bolus.carbs ?? null,
        automatic: bolus.automatic ?? false,
      });
    }
  }
  return {
    readings,
    boluses,
    basal,
    profile,
    ...(earlier === undefined
      ? {}
      : {
          history: [
            { from: start, profile: earlier.profile },
            { from: start + earlier.days * DAY, profile },
          ],
        }),
    timezone: "UTC",
    now: FIXTURE_NOW,
    unit: "mmolL",
    locale: "da",
    ...overrides,
  };
}

/** A value that moves in a straight line from `from` to `to` between two minutes, and holds outside them. */
export function ramp(minute: number, start: number, end: number, from: number, to: number): number {
  if (minute <= start) return from;
  if (minute >= end) return to;
  return from + ((to - from) * (minute - start)) / (end - start);
}

/** In the target all day and all night: 110 mg/dL, with a small rise after three meals. */
export const steady: Fortnight = {
  glucose: (_day, minute) => {
    const after = (meal: number) =>
      minute >= meal && minute < meal + 180 ? 40 * Math.sin((Math.PI * (minute - meal)) / 180) : 0;
    return 110 + after(7 * 60) + after(12 * 60) + after(18 * 60);
  },
  boluses: () => [
    { minute: 7 * 60, units: 3, carbs: 36 },
    { minute: 12 * 60, units: 4, carbs: 48 },
    { minute: 18 * 60, units: 5, carbs: 60 },
  ],
};

/** Low between 04:00 and 05:30 on five of the nights, and otherwise as `steady`. */
export const nightLows: Fortnight = {
  ...steady,
  profile: DAY_PROFILE,
  glucose: (day, minute) =>
    day % 3 === 0 && minute >= 240 && minute < 330 ? 58 : steady.glucose(day, minute),
};

/** High from breakfast to noon every day with no lows anywhere: 230 mg/dL three hours after breakfast. */
export const highAfterBreakfast: Fortnight = {
  ...steady,
  profile: DAY_PROFILE,
  glucose: (day, minute) =>
    minute >= 7 * 60 && minute < 12 * 60
      ? ramp(minute, 7 * 60, 8 * 60 + 30, 110, 230) - ramp(minute, 11 * 60, 12 * 60, 0, 120)
      : steady.glucose(day, minute),
};

/** Lows and highs in the same block: low at 15:00 on some days, high at 16:00 on all of them. */
export const mixedAfternoon: Fortnight = {
  ...steady,
  profile: DAY_PROFILE,
  glucose: (day, minute) => {
    if (day % 2 === 0 && minute >= 15 * 60 && minute < 15 * 60 + 40) return 60;
    if (minute >= 16 * 60 && minute < 17 * 60 + 30) return 240;
    return steady.glucose(day, minute);
  },
};

/** Lows at night as `nightLows`, and high after breakfast as `highAfterBreakfast`. */
export const nightLowsAndBreakfast: Fortnight = {
  ...nightLows,
  glucose: (day, minute) =>
    minute >= 7 * 60 && minute < 12 * 60
      ? highAfterBreakfast.glucose(day, minute)
      : nightLows.glucose(day, minute),
};

/** `DAY_PROFILE` with less insulin for breakfast: what the pump ran on before, in `settingsChanged`. */
export const WEAKER_MORNING_PROFILE: ReviewProfile = {
  ...DAY_PROFILE,
  carbRatio: [
    { minute: 0, value: 12 },
    { minute: 360, value: 10 },
    { minute: 660, value: 12 },
  ],
};

/**
 * High after breakfast for the first six days, on other settings, and in the target for the eight
 * days on the settings today: the highs say nothing about today's settings.
 */
export const settingsChanged: Fortnight = {
  ...steady,
  profile: DAY_PROFILE,
  earlier: { days: 6, profile: WEAKER_MORNING_PROFILE },
  glucose: (day, minute) =>
    day < 6 ? highAfterBreakfast.glucose(day, minute) : steady.glucose(day, minute),
};

/** The made-up fortnights by name, for the eval cases. */
export const FORTNIGHTS = {
  steady,
  "night-lows": nightLows,
  "high-after-breakfast": highAfterBreakfast,
  "mixed-afternoon": mixedAfternoon,
  "night-lows-and-breakfast": nightLowsAndBreakfast,
  "settings-changed": settingsChanged,
} as const;
export type FortnightName = keyof typeof FORTNIGHTS;
