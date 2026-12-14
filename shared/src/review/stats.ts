import { MGDL_PER_MMOL } from "../glucose/units";
import type { LiveLanguage, LiveUnit } from "../schemas/live";
import {
  REVIEW_BLOCK_HOURS,
  REVIEW_DAYS,
  REVIEW_MIN_COVERAGE_PCT,
  REVIEW_TARGET_MGDL,
  type ReviewBlock,
  type ReviewInput,
  type ReviewMealPeriod,
  type ReviewSegment,
} from "../schemas/review";

/**
 * The figures an advisory review rests on (plan 2026-12-14-ios-advisory-review §3), computed here
 * from what the relay read and handed to the model as `ReviewInput`. Nothing that goes out of this
 * file is a reading, a single bolus or a time of one: only shares, averages and counts over the
 * fourteen days, and the pump's settings as its profile has them.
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

export interface ReviewSource {
  readings: ReviewReading[];
  boluses: ReviewBolus[];
  basal: ReviewBasal[];
  profile: ReviewProfile;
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

/**
 * Builds the model's input, or says why there is none: fewer readings than 70 % of the fourteen
 * days, or a profile without all three settings.
 */
export function buildReviewInput(source: ReviewSource): ReviewStats {
  const { unit } = source;
  const end = Math.floor(source.now / SLOT_MS) * SLOT_MS;
  const start = end - SLOTS * SLOT_MS;
  const local = localClock(source.timezone);

  const settings = {
    basal: segmentsOf(source.profile.basal, (v) => round(v, 3)),
    carbRatio: segmentsOf(source.profile.carbRatio, (v) => round(v, 1)),
    correctionFactor: segmentsOf(source.profile.sensitivityMgdl, (v) => glucose(v, unit)),
  };
  if (
    settings.basal.length === 0 ||
    settings.carbRatio.length === 0 ||
    settings.correctionFactor.length === 0 ||
    settings.correctionFactor.some((segment) => segment.value <= 0)
  ) {
    return { ok: false, reason: "no-profile" };
  }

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
  const all = tally();
  const perBlock = Array.from({ length: BLOCKS }, tally);
  const coveredByDay = new Map<string, number>();
  for (let slot = 0; slot < SLOTS; slot += 1) {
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
    if (v !== null) coveredByDay.set(day, (coveredByDay.get(day) ?? 0) + 1);
  }

  const coveragePct = share(all.covered, all.slots);
  if (coveragePct < REVIEW_MIN_COVERAGE_PCT) return { ok: false, reason: "too-little-data" };

  const daysOver = (byDay: Map<string, number>, slots: number) =>
    [...byDay.values()].filter((n) => n >= slots).length;
  const blocks: ReviewBlock[] = perBlock.map((t, block) => {
    const programmed = blockAverage(settings.basal, block);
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
        share(t.basalSlots, t.slots) >= REVIEW_MIN_COVERAGE_PCT
          ? round(t.basalSum / t.basalSlots, 2)
          : null,
      basalProgrammed: programmed === null ? null : round(programmed, 2),
    };
  });

  const boluses = [...source.boluses]
    .filter((b) => b.ts >= start && b.ts < end && Number.isFinite(b.units) && b.units > 0)
    .sort((a, b) => a.ts - b.ts);
  const meals = boluses.filter((b) => (b.carbs ?? 0) > 0);
  const byHand = boluses.filter((b) => !b.automatic);
  const anyBetween = (list: ReviewBolus[], from: number, to: number, except?: ReviewBolus) =>
    list.some((b) => b !== except && b.ts >= from && b.ts < to);
  const HOUR = 60 * 60_000;

  // Nights the pump was left to itself: no bolus by hand from 20:00 to 06:00.
  const drifts: number[] = [];
  let automaticInNights = 0;
  for (let slot = 0; slot + 72 <= SLOTS; slot += 1) {
    if (minutes[slot] !== 0) continue;
    const midnight = start + slot * SLOT_MS;
    if (midnight - 4 * HOUR < start) continue;
    if (anyBetween(byHand, midnight - 4 * HOUR, midnight + 6 * HOUR)) continue;
    const first = average(slot, slot + 6);
    const last = average(slot + 66, slot + 72);
    if (first === null || last === null) continue;
    drifts.push(last - first);
    automaticInNights += boluses.filter(
      (b) => b.automatic && b.ts >= midnight && b.ts < midnight + 6 * HOUR,
    ).length;
  }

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

  const mealGroups = PERIODS.map((p) => ({ ...p, rows: [] as number[][] }));
  for (const meal of meals) {
    // A second meal inside the three hours would be read as the first one's curve.
    if (anyBetween(meals, meal.ts + 1, meal.ts + 3 * HOUR, meal)) continue;
    const curve = around(meal.ts);
    if (curve === null) continue;
    const minute = local(meal.ts).minute;
    const group = mealGroups.find((g) =>
      g.from < g.to ? minute >= g.from && minute < g.to : minute >= g.from || minute < g.to,
    );
    group?.rows.push([meal.carbs ?? 0, curve.before, curve.peak - curve.before, curve.after]);
  }
  const column = (rows: number[][], index: number) => mean(rows.map((row) => row[index] ?? 0));

  const corrections: number[][] = [];
  for (const bolus of byHand) {
    if ((bolus.carbs ?? 0) > 0) continue;
    if (anyBetween(meals, bolus.ts - 2 * HOUR, bolus.ts + 3 * HOUR)) continue;
    if (anyBetween(byHand, bolus.ts - 2 * HOUR, bolus.ts + 3 * HOUR, bolus)) continue;
    const curve = around(bolus.ts);
    if (curve === null) continue;
    corrections.push([curve.before, curve.after, (curve.before - curve.after) / bolus.units]);
  }

  const bolusUnits = boluses.reduce((sum, b) => sum + b.units, 0);
  const basalCovered = share(all.basalSlots, all.slots) >= REVIEW_MIN_COVERAGE_PCT;
  // The slots without a record count as nothing delivered: a suspended pump writes none.
  const basalUnits = all.basalSum * (SLOT_MS / HOUR);
  const total = bolusUnits + basalUnits;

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
    overall: {
      inTargetPct: share(all.inTarget, all.covered),
      belowPct: share(all.below, all.covered),
      abovePct: share(all.above, all.covered),
      average: all.covered === 0 ? null : glucose(all.sum / all.covered, unit),
    },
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
      .filter((group) => group.rows.length >= MIN_EVENTS)
      .map((group) => ({
        period: group.period,
        from: clock(group.from),
        to: clock(group.to),
        count: group.rows.length,
        carbsAverage: Math.round(column(group.rows, 0)),
        beforeAverage: glucose(column(group.rows, 1), unit),
        riseAverage: glucose(column(group.rows, 2), unit),
        afterAverage: glucose(column(group.rows, 3), unit),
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
      !basalCovered || total <= 0
        ? null
        : {
            dailyTotal: round(total / REVIEW_DAYS, 1),
            bolusPct: share(bolusUnits, total),
            basalPct: 100 - share(bolusUnits, total),
            automaticPerDay: round(boluses.filter((b) => b.automatic).length / REVIEW_DAYS, 1),
          },
    settings,
  };
  return { ok: true, input };
}
