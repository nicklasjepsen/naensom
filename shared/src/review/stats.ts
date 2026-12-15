import { MGDL_PER_MMOL } from "../glucose/units";
import type { LiveLanguage, LiveUnit } from "../schemas/live";
import {
  REVIEW_BLOCK_HOURS,
  REVIEW_DAYS,
  REVIEW_MAX_PERIODS,
  REVIEW_MIN_COVERAGE_PCT,
  REVIEW_TARGET_MGDL,
  type ReviewBlock,
  type ReviewDay,
  type ReviewInput,
  type ReviewMealPeriod,
  type ReviewPeriod,
  type ReviewSegment,
} from "../schemas/review";

/**
 * The figures an advisory review rests on (plan 2026-12-14-ios-advisory-review §3), computed here
 * from what the relay read and handed to the model as `ReviewInput`: shares, averages and counts,
 * and the pump's settings as its profile has them. With `ReviewSource.records` it also hands on
 * the records themselves, a day at a time (`ReviewInput.data`; hard rule "Raw readings", owner
 * 2026-12-15); without it nothing that goes out of this file is a reading, a single bolus or a
 * time of one.
 *
 * The pump's profile can change inside the fourteen days. Every slot, meal, correction and night
 * is counted under the settings in force at that time (`ReviewSource.history`), and the figures
 * come out once for each set of settings: a period. What the pump ran on last week says nothing
 * about the settings today.
 *
 * Counted by time, not by readings: the fourteen days are cut into five-minute slots and a slot is
 * one value however many readings fell in it, so a site that stores every reading twice gets the
 * same answer.
 */

export interface ReviewReading {
  /** Unix milliseconds. */
  ts: number;
  mgdl: number;
}

export interface ReviewBolus {
  ts: number;
  units: number;
  /** The carbs the pump's calculator was given, or null for a bolus without any. */
  carbs: number | null;
  /** One the pump gave by itself. */
  automatic: boolean;
}

/** One stretch of basal as the pump delivered it. */
export interface ReviewBasal {
  ts: number;
  /** Units an hour. */
  rate: number;
  minutes: number;
}

/** One value of a setting from a minute of the day on, until the next entry. */
export interface ProfileEntry {
  minute: number;
  value: number;
}

export interface ReviewProfile {
  basal: ProfileEntry[];
  /** Grams of carbs one unit covers. */
  carbRatio: ProfileEntry[];
  /** mg/dL one unit lowers the glucose. */
  sensitivityMgdl: ProfileEntry[];
}

/** The profile in use from a moment on, until the next span; null when it could not be told. */
export interface ReviewProfileSpan {
  /** Unix milliseconds. */
  from: number;
  profile: ReviewProfile | null;
}

export interface ReviewSource {
  readings: ReviewReading[];
  boluses: ReviewBolus[];
  basal: ReviewBasal[];
  /** The profile in use now. */
  profile: ReviewProfile;
  /** Also hand on the records themselves (`ReviewInput.data`): the phone's user has agreed to it. */
  records?: boolean;
  /**
   * The profiles in use over the fourteen days, oldest first. Time before the first span is
   * counted under no settings. Left out or empty, `profile` held for all of it.
   */
  history?: ReviewProfileSpan[];
  timezone: string;
  now: number;
  unit: LiveUnit;
  locale: LiveLanguage;
}

export type ReviewStats =
  { ok: true; input: ReviewInput } | { ok: false; reason: "too-little-data" | "no-profile" };

const SLOT_MS = 5 * 60_000;
const SLOTS_PER_DAY = 288;
const SLOTS = REVIEW_DAYS * SLOTS_PER_DAY;
const BLOCK_MINUTES = REVIEW_BLOCK_HOURS * 60;
const BLOCKS = 24 / REVIEW_BLOCK_HOURS;
/** Fifteen minutes below the target make a day's low in a block; an hour above makes its high. */
const LOW_SLOTS = 3;
const HIGH_SLOTS = 12;
const THREE_HOURS = 36;
/** A group with fewer events than this says too little to average. */
const MIN_EVENTS = 3;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

const PERIODS: { period: ReviewMealPeriod; from: number; to: number }[] = [
  { period: "morning", from: 5 * 60, to: 10 * 60 },
  { period: "midday", from: 10 * 60, to: 15 * 60 },
  { period: "evening", from: 15 * 60, to: 21 * 60 },
  { period: "night", from: 21 * 60, to: 5 * 60 },
];

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const round = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const share = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100));

/** A glucose value, or a difference of two, in the phone's unit: one decimal in mmol/L, whole mg/dL. */
function glucose(mgdl: number, unit: LiveUnit): number {
  return unit === "mmolL" ? round(mgdl / MGDL_PER_MMOL, 1) : Math.round(mgdl);
}

/** The day and the minute of the day a moment falls on in `timezone`. */
function localClock(timezone: string): (ts: number) => { day: string; minute: number } {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (ts) => {
    const parts = format.formatToParts(ts);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
    return {
      day: `${part("year")}-${part("month")}-${part("day")}`,
      minute: Number(part("hour")) * 60 + Number(part("minute")),
    };
  };
}

/** A profile list as segments of the day, sorted, the first starting at midnight. */
export function segmentsOf(
  entries: ProfileEntry[],
  value: (raw: number) => number,
): ReviewSegment[] {
  const sorted = [...entries]
    .filter(
      (entry) =>
        Number.isInteger(entry.minute) &&
        entry.minute >= 0 &&
        entry.minute < 1440 &&
        Number.isFinite(entry.value) &&
        entry.value > 0,
    )
    .sort((a, b) => a.minute - b.minute)
    .filter((entry, index, all) => index === 0 || entry.minute !== all[index - 1]?.minute);
  const first = sorted[0];
  if (first?.minute !== 0) return [];
  return sorted.map((entry, index) => ({
    from: clock(entry.minute),
    to: clock(sorted[index + 1]?.minute ?? 1440),
    value: value(entry.value),
  }));
}

export const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The time-weighted average of a setting over one block of the day. */
function blockAverage(segments: ReviewSegment[], block: number): number | null {
  const from = block * BLOCK_MINUTES;
  const to = from + BLOCK_MINUTES;
  let weighted = 0;
  let minutes = 0;
  for (const segment of segments) {
    const overlap = Math.min(to, minuteOf(segment.to)) - Math.max(from, minuteOf(segment.from));
    if (overlap > 0) {
      weighted += segment.value * overlap;
      minutes += overlap;
    }
  }
  return minutes === BLOCK_MINUTES ? weighted / minutes : null;
}

/** The blocks of the day a stretch from `from` to `to` (minutes) touches. */
export function blocksOf(from: number, to: number): number[] {
  const out: number[] = [];
  for (let block = 0; block < BLOCKS; block += 1) {
    if (Math.min(to, (block + 1) * BLOCK_MINUTES) > Math.max(from, block * BLOCK_MINUTES)) {
      out.push(block);
    }
  }
  return out;
}

type Settings = ReviewInput["settings"];

/** A profile as the three lists of segments a review shows, or null when one of them is missing. */
function settingsOf(profile: ReviewProfile, unit: LiveUnit): Settings | null {
  const settings = {
    basal: segmentsOf(profile.basal, (v) => round(v, 3)),
    carbRatio: segmentsOf(profile.carbRatio, (v) => round(v, 1)),
    correctionFactor: segmentsOf(profile.sensitivityMgdl, (v) => glucose(v, unit)),
  };
  return settings.basal.length === 0 ||
    settings.carbRatio.length === 0 ||
    settings.correctionFactor.length === 0 ||
    settings.correctionFactor.some((segment) => segment.value <= 0)
    ? null
    : settings;
}

/**
 * Builds the model's input, or says why there is none: fewer readings than 70 % of the fourteen
 * days, or a profile without all three settings.
 */
export function buildReviewInput(source: ReviewSource): ReviewStats {
  const { unit } = source;
  const end = Math.floor(source.now / SLOT_MS) * SLOT_MS;
  const start = end - SLOTS * SLOT_MS;
  const local = localClock(source.timezone);

  const settings = settingsOf(source.profile, unit);
  if (settings === null) return { ok: false, reason: "no-profile" };

  // Which settings each slot ran on. Group 0 is today's; -1 is settings that could not be told.
  const groups: { settings: Settings; slots: number; first: number }[] = [
    { settings, slots: 0, first: SLOTS },
  ];
  // By the profile's own values, not the rounded ones a review shows: a change too small to show
  // in the phone's unit is still a change, and its days are not the days on today's settings.
  const keyOf = (profile: ReviewProfile) =>
    JSON.stringify([
      segmentsOf(profile.basal, (v) => v),
      segmentsOf(profile.carbRatio, (v) => v),
      segmentsOf(profile.sensitivityMgdl, (v) => v),
    ]);
  const groupByKey = new Map<string, number>([[keyOf(source.profile), 0]]);
  const spans = [...(source.history ?? [])].sort((a, b) => a.from - b.from);
  const groupOf = new Int8Array(SLOTS).fill(spans.length === 0 ? 0 : -1);
  spans.forEach((span, index) => {
    const spanSettings = span.profile === null ? null : settingsOf(span.profile, unit);
    let group = -1;
    if (spanSettings !== null && span.profile !== null) {
      const key = keyOf(span.profile);
      group =
        groupByKey.get(key) ?? groups.push({ settings: spanSettings, slots: 0, first: SLOTS }) - 1;
      groupByKey.set(key, group);
    }
    const until = spans[index + 1]?.from ?? Number.POSITIVE_INFINITY;
    const from = Math.max(0, Math.ceil((span.from - start) / SLOT_MS));
    for (let slot = from; slot < SLOTS && start + slot * SLOT_MS < until; slot += 1) {
      groupOf[slot] = group;
    }
  });
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const group = groups[groupOf[slot] ?? -1];
    if (group === undefined) continue;
    group.slots += 1;
    group.first = Math.min(group.first, slot);
  }
  // Today's settings, and of the others the ones with a day or more, the longest first.
  const shown = groups
    .map((_, index) => index)
    .filter((index) => index !== 0 && (groups[index]?.slots ?? 0) >= SLOTS_PER_DAY)
    .sort((a, b) => (groups[b]?.slots ?? 0) - (groups[a]?.slots ?? 0))
    .slice(0, REVIEW_MAX_PERIODS - 1)
    .sort((a, b) => (groups[a]?.first ?? 0) - (groups[b]?.first ?? 0));
  shown.push(0);
  const counted = shown.reduce((sum, index) => sum + (groups[index]?.slots ?? 0), 0);

  // One value a slot: the average of the readings that fell in it.
  const sums = new Float64Array(SLOTS);
  const counts = new Uint16Array(SLOTS);
  for (const reading of source.readings) {
    const slot = Math.floor((reading.ts - start) / SLOT_MS);
    if (slot < 0 || slot >= SLOTS || !Number.isFinite(reading.mgdl)) continue;
    sums[slot] = (sums[slot] ?? 0) + reading.mgdl;
    counts[slot] = (counts[slot] ?? 0) + 1;
  }
  const value = (slot: number): number | null => {
    const n = counts[slot] ?? 0;
    return slot < 0 || slot >= SLOTS || n === 0 ? null : (sums[slot] ?? 0) / n;
  };
  const slotOf = (ts: number) => Math.floor((ts - start) / SLOT_MS);
  /** The average of the slots from `from` up to `to`, or null when none has a value. */
  const average = (from: number, to: number): number | null => {
    const values: number[] = [];
    for (let slot = from; slot < to; slot += 1) {
      const v = value(slot);
      if (v !== null) values.push(v);
    }
    return values.length === 0 ? null : mean(values);
  };

  const days: string[] = new Array<string>(SLOTS);
  const minutes = new Uint16Array(SLOTS);
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const at = local(start + slot * SLOT_MS);
    days[slot] = at.day;
    minutes[slot] = at.minute;
  }

  // Basal as the pump delivered it, a rate per slot; NaN where its record says nothing.
  const rates = new Float64Array(SLOTS).fill(Number.NaN);
  const stretches = [...source.basal]
    .filter((b) => Number.isFinite(b.rate) && b.rate >= 0 && b.minutes > 0)
    .sort((a, b) => a.ts - b.ts);
  stretches.forEach((stretch, index) => {
    const next = stretches[index + 1]?.ts ?? Number.POSITIVE_INFINITY;
    const until = Math.min(stretch.ts + stretch.minutes * 60_000, next, end);
    for (let slot = Math.max(0, slotOf(stretch.ts)); slot < SLOTS; slot += 1) {
      if (start + slot * SLOT_MS >= until) break;
      rates[slot] = stretch.rate;
    }
  });

  interface Tally {
    slots: number;
    covered: number;
    below: number;
    inTarget: number;
    above: number;
    sum: number;
    lowByDay: Map<string, number>;
    highByDay: Map<string, number>;
    basalSlots: number;
    basalSum: number;
  }
  const tally = (): Tally => ({
    slots: 0,
    covered: 0,
    below: 0,
    inTarget: 0,
    above: 0,
    sum: 0,
    lowByDay: new Map(),
    highByDay: new Map(),
    basalSlots: 0,
    basalSum: 0,
  });
  /** The slots of one group, or of all fourteen days for null: in all and by block of the day. */
  const tallies = (group: number | null) => {
    const all = tally();
    const perBlock = Array.from({ length: BLOCKS }, tally);
    for (let slot = 0; slot < SLOTS; slot += 1) {
      if (group !== null && groupOf[slot] !== group) continue;
      const block = perBlock[Math.floor((minutes[slot] ?? 0) / BLOCK_MINUTES)];
      const day = days[slot] ?? "";
      const v = value(slot);
      const rate = rates[slot] ?? Number.NaN;
      for (const t of block === undefined ? [all] : [all, block]) {
        t.slots += 1;
        if (!Number.isNaN(rate)) {
          t.basalSlots += 1;
          t.basalSum += rate;
        }
        if (v === null) continue;
        t.covered += 1;
        t.sum += v;
        if (v < REVIEW_TARGET_MGDL.low) {
          t.below += 1;
          t.lowByDay.set(day, (t.lowByDay.get(day) ?? 0) + 1);
        } else if (v > REVIEW_TARGET_MGDL.high) {
          t.above += 1;
          t.highByDay.set(day, (t.highByDay.get(day) ?? 0) + 1);
        } else {
          t.inTarget += 1;
        }
      }
    }
    return { all, perBlock };
  };
  const overallOf = (t: Tally) => ({
    inTargetPct: share(t.inTarget, t.covered),
    belowPct: share(t.below, t.covered),
    abovePct: share(t.above, t.covered),
    average: t.covered === 0 ? null : glucose(t.sum / t.covered, unit),
  });

  const window = tallies(null).all;
  const coveragePct = share(window.covered, window.slots);
  if (coveragePct < REVIEW_MIN_COVERAGE_PCT) return { ok: false, reason: "too-little-data" };
  const coveredByDay = new Map<string, number>();
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const day = days[slot] ?? "";
    if (value(slot) !== null) coveredByDay.set(day, (coveredByDay.get(day) ?? 0) + 1);
  }

  const boluses = [...source.boluses]
    .filter((b) => b.ts >= start && b.ts < end && Number.isFinite(b.units) && b.units > 0)
    .sort((a, b) => a.ts - b.ts);
  const meals = boluses.filter((b) => (b.carbs ?? 0) > 0);
  const byHand = boluses.filter((b) => !b.automatic);
  const anyBetween = (list: ReviewBolus[], from: number, to: number, except?: ReviewBolus) =>
    list.some((b) => b !== except && b.ts >= from && b.ts < to);
  const HOUR = 60 * 60_000;
  /** Whether every slot from `from` up to `to` ran on the settings of `group`. */
  const allOn = (group: number, from: number, to: number) => {
    for (let slot = from; slot < to; slot += 1) if (groupOf[slot] !== group) return false;
    return from >= 0 && to <= SLOTS;
  };
  /**
   * Whether a bolus and the three hours after it ran on `group`'s settings: a curve that crosses a
   * change of settings says nothing about either side.
   */
  const curveOn = (group: number, ts: number) =>
    allOn(group, Math.max(0, slotOf(ts) - 3), slotOf(ts) + THREE_HOURS + 3);
  const groupAt = (ts: number) => groupOf[slotOf(ts)] ?? -1;

  /** The value before a bolus, the highest in the three hours after, and the value three hours after. */
  const around = (ts: number) => {
    const slot = slotOf(ts);
    const before = average(slot - 3, slot + 1);
    const after = average(slot + THREE_HOURS - 3, slot + THREE_HOURS + 3);
    let peak: number | null = null;
    let covered = 0;
    for (let s = slot; s <= slot + THREE_HOURS; s += 1) {
      const v = value(s);
      if (v === null) continue;
      covered += 1;
      peak = peak === null ? v : Math.max(peak, v);
    }
    if (before === null || after === null || peak === null || covered < 24) return null;
    return { before, after, peak };
  };
  const column = (rows: number[][], index: number) => mean(rows.map((row) => row[index] ?? 0));
  const daysOver = (byDay: Map<string, number>, slots: number) =>
    [...byDay.values()].filter((n) => n >= slots).length;

  /** The figures of the time under one group's settings. */
  const periodOf = (index: number): ReviewPeriod => {
    const group = groups[index] ?? { settings, slots: 0, first: SLOTS };
    const { all, perBlock } = tallies(index);
    const blocks: ReviewBlock[] = perBlock.map((t, block) => {
      const programmed = blockAverage(group.settings.basal, block);
      return {
        from: clock(block * BLOCK_MINUTES),
        to: clock((block + 1) * BLOCK_MINUTES),
        coveragePct: share(t.covered, t.slots),
        inTargetPct: share(t.inTarget, t.covered),
        belowPct: share(t.below, t.covered),
        abovePct: share(t.above, t.covered),
        average: t.covered === 0 ? null : glucose(t.sum / t.covered, unit),
        daysWithLow: daysOver(t.lowByDay, LOW_SLOTS),
        daysWithHigh: daysOver(t.highByDay, HIGH_SLOTS),
        basalDelivered:
          t.slots > 0 && share(t.basalSlots, t.slots) >= REVIEW_MIN_COVERAGE_PCT
            ? round(t.basalSum / t.basalSlots, 2)
            : null,
        basalProgrammed: programmed === null ? null : round(programmed, 2),
      };
    });

    // Nights the pump was left to itself, on these settings from 20:00 to 06:00: no bolus by hand.
    const drifts: number[] = [];
    let automaticInNights = 0;
    for (let slot = 0; slot + 72 <= SLOTS; slot += 1) {
      if (minutes[slot] !== 0) continue;
      const midnight = start + slot * SLOT_MS;
      if (midnight - 4 * HOUR < start) continue;
      if (!allOn(index, slot - 48, slot + 72)) continue;
      if (anyBetween(byHand, midnight - 4 * HOUR, midnight + 6 * HOUR)) continue;
      const first = average(slot, slot + 6);
      const last = average(slot + 66, slot + 72);
      if (first === null || last === null) continue;
      drifts.push(last - first);
      automaticInNights += boluses.filter(
        (b) => b.automatic && b.ts >= midnight && b.ts < midnight + 6 * HOUR,
      ).length;
    }

    const mealGroups = PERIODS.map((p) => ({ ...p, rows: [] as number[][] }));
    for (const meal of meals) {
      if (!curveOn(index, meal.ts)) continue;
      // A second meal inside the three hours would be read as the first one's curve.
      if (anyBetween(meals, meal.ts + 1, meal.ts + 3 * HOUR, meal)) continue;
      const curve = around(meal.ts);
      if (curve === null) continue;
      const minute = local(meal.ts).minute;
      const mealGroup = mealGroups.find((g) =>
        g.from < g.to ? minute >= g.from && minute < g.to : minute >= g.from || minute < g.to,
      );
      mealGroup?.rows.push([meal.carbs ?? 0, curve.before, curve.peak - curve.before, curve.after]);
    }

    const corrections: number[][] = [];
    for (const bolus of byHand) {
      if (!curveOn(index, bolus.ts)) continue;
      if ((bolus.carbs ?? 0) > 0) continue;
      if (anyBetween(meals, bolus.ts - 2 * HOUR, bolus.ts + 3 * HOUR)) continue;
      if (anyBetween(byHand, bolus.ts - 2 * HOUR, bolus.ts + 3 * HOUR, bolus)) continue;
      const curve = around(bolus.ts);
      if (curve === null) continue;
      corrections.push([curve.before, curve.after, (curve.before - curve.after) / bolus.units]);
    }

    const own = boluses.filter((b) => groupAt(b.ts) === index);
    const bolusUnits = own.reduce((sum, b) => sum + b.units, 0);
    const basalCovered =
      all.slots > 0 && share(all.basalSlots, all.slots) >= REVIEW_MIN_COVERAGE_PCT;
    // The slots without a record count as nothing delivered: a suspended pump writes none.
    const basalUnits = all.basalSum * (SLOT_MS / HOUR);
    const total = bolusUnits + basalUnits;
    const lived = all.slots / SLOTS_PER_DAY;

    return {
      current: index === 0,
      days: Math.floor(lived),
      coveragePct: share(all.covered, all.slots),
      settings: group.settings,
      overall: overallOf(all),
      blocks,
      nights:
        drifts.length < MIN_EVENTS
          ? null
          : {
              count: drifts.length,
              driftAverage: glucose(mean(drifts), unit),
              automaticPerNight: round(automaticInNights / drifts.length, 1),
            },
      meals: mealGroups
        .filter((mealGroup) => mealGroup.rows.length >= MIN_EVENTS)
        .map((mealGroup) => ({
          period: mealGroup.period,
          from: clock(mealGroup.from),
          to: clock(mealGroup.to),
          count: mealGroup.rows.length,
          carbsAverage: Math.round(column(mealGroup.rows, 0)),
          beforeAverage: glucose(column(mealGroup.rows, 1), unit),
          riseAverage: glucose(column(mealGroup.rows, 2), unit),
          afterAverage: glucose(column(mealGroup.rows, 3), unit),
        })),
      corrections:
        corrections.length < MIN_EVENTS
          ? null
          : {
              count: corrections.length,
              beforeAverage: glucose(column(corrections, 0), unit),
              afterAverage: glucose(column(corrections, 1), unit),
              dropPerUnitAverage: glucose(column(corrections, 2), unit),
            },
      delivered:
        !basalCovered || total <= 0 || lived < 1
          ? null
          : {
              dailyTotal: round(total / lived, 1),
              bolusPct: share(bolusUnits, total),
              basalPct: 100 - share(bolusUnits, total),
              automaticPerDay: round(own.filter((b) => b.automatic).length / lived, 1),
            },
    };
  };

  const input: ReviewInput = {
    locale: source.locale,
    glucoseUnit: unit,
    days: REVIEW_DAYS,
    daysWithData: [...coveredByDay.values()].filter((n) => n >= SLOTS_PER_DAY / 2).length,
    coveragePct,
    target: {
      low: glucose(REVIEW_TARGET_MGDL.low, unit),
      high: glucose(REVIEW_TARGET_MGDL.high, unit),
    },
    overall: overallOf(window),
    settings,
    periods: shown.map(periodOf),
    daysNotCounted: Math.floor((SLOTS - counted) / SLOTS_PER_DAY),
  };
  if (!source.records) return { ok: true, input };

  // The records themselves, by local day. A period's number is its place in `periods`.
  const placeOf = new Map(shown.map((group, place) => [group, place + 1]));
  const byDay = new Map<string, ReviewDay>();
  const dayOf = (slot: number): ReviewDay => {
    const key = days[slot] ?? "";
    let day = byDay.get(key);
    if (day === undefined) {
      day = {
        date: key,
        weekday: WEEKDAYS[new Date(`${key}T12:00:00Z`).getUTCDay()] ?? "mon",
        glucose: new Array<number | null>(SLOTS_PER_DAY).fill(null),
        boluses: [],
        basal: [],
        settings: [],
      };
      byDay.set(key, day);
    }
    return day;
  };
  // The furthest each day has come. When the clocks go back an hour comes twice: the day keeps the
  // first time through it, so no reading lies over another and no time runs backwards. That one
  // hour of a year is left out of the records only; every figure above counts it.
  const reached = new Map<ReviewDay, number>();
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const day = dayOf(slot);
    const minute = minutes[slot] ?? 0;
    if (minute <= (reached.get(day) ?? -1)) continue;
    reached.set(day, minute);
    const at = clock(minute - (minute % 5));
    const v = value(slot);
    if (v !== null) day.glucose[Math.floor(minute / 5)] = glucose(v, unit);
    const rate = rates[slot] ?? Number.NaN;
    const delivered = Number.isNaN(rate) ? null : round(rate, 3);
    if (day.basal[day.basal.length - 1]?.rate !== delivered || day.basal.length === 0) {
      day.basal.push({ at, rate: delivered });
    }
    const period = placeOf.get(groupOf[slot] ?? -1) ?? 0;
    if (day.settings[day.settings.length - 1]?.period !== period) day.settings.push({ at, period });
  }
  for (const bolus of boluses) {
    const at = local(bolus.ts);
    byDay.get(at.day)?.boluses.push({
      at: clock(at.minute),
      units: round(bolus.units, 2),
      carbs: bolus.carbs === null ? null : Math.round(bolus.carbs),
      automatic: bolus.automatic,
    });
  }
  return { ok: true, input: { ...input, data: [...byDay.values()] } };
}
