import { z } from "zod";

import type { Trend } from "../../schemas/glucose";
import type { PumpBolusKind, PumpChangeKind } from "../../schemas/pump";

/**
 * The Nightscout REST API v1 as Nænsom reads it. This file and `transport.ts` are the only places
 * in the repo that know the paths and the auth header (lint boundary). A Nightscout site is the
 * person's own server, so there is no host here: the URL comes from the credential.
 */
export const ENDPOINTS = {
  entries: { method: "GET", path: "/api/v1/entries/sgv.json" },
  verifyauth: { method: "GET", path: "/api/v1/verifyauth" },
  /**
   * The pump record (v0.7.0 plan §5): read with `find[eventType]=Combo Bolus`, and for the change
   * countdown with `Site Change`, `Insulin Change`, `Sensor Start` or `Sensor Change`. The advisory review also
   * reads `Temp Basal` (plan 2026-12-14-ios-advisory-review §5). Never any other type.
   */
  treatments: { method: "GET", path: "/api/v1/treatments.json" },
  /**
   * The pump's settings as the uploader wrote them (plan 2026-12-14-ios-advisory-review §5): read
   * for the advisory review only, never written.
   */
  profile: { method: "GET", path: "/api/v1/profile.json" },
} as const;

/** The request header Nightscout reads its API secret hash or access token from. */
export const AUTH_HEADER = "api-secret";

export const MINUTE_MS = 60_000;
export const MINUTES_PER_READING = 5;
/** A day of readings: the first-run window (spec §3). */
export const MAX_COUNT = 288;

/** How many entries to ask for: one per five minutes of the window, at most a day's worth. */
export function countFor(since: Date, now: Date): number {
  const minutes = Math.max(0, (now.getTime() - since.getTime()) / MINUTE_MS);
  return Math.min(MAX_COUNT, Math.max(1, Math.ceil(minutes / MINUTES_PER_READING)));
}

/** `direction` words Nightscout writes, mapped to Dexcom's trend set; anything else is not computable. */
const DIRECTIONS: Partial<Record<string, Trend>> = {
  DoubleUp: "double-up",
  SingleUp: "single-up",
  FortyFiveUp: "forty-five-up",
  Flat: "flat",
  FortyFiveDown: "forty-five-down",
  SingleDown: "single-down",
  DoubleDown: "double-down",
  "RATE OUT OF RANGE": "rate-out-of-range",
  NONE: "not-computable",
  "NOT COMPUTABLE": "not-computable",
};

export function toTrend(direction: unknown): Trend {
  if (typeof direction !== "string") return "not-computable";
  return DIRECTIONS[direction] ?? "not-computable";
}

/** The two fields a reading needs; `sgv` is always mg/dL in the API whatever the site displays. */
export const SgvEntry = z.object({
  type: z.literal("sgv").optional(),
  sgv: z.number().min(1).max(720),
  date: z.number().int().positive(),
  direction: z.unknown().optional(),
});

export const EntriesResponse = z.array(z.unknown());

/** The newer `verifyauth` body: `message` is an object with the roles. */
const VerifyAuthRoles = z.object({ canRead: z.boolean() });

export type VerifyAuthVerdict = "ok" | "bad-credentials" | "unexpected";

/** Reads `verifyauth`'s body: `"OK"` (older sites), `{ canRead }` (newer) or `"UNAUTHORIZED"`. */
export function judgeVerifyAuth(body: unknown): VerifyAuthVerdict {
  if (typeof body !== "object" || body === null || !("message" in body)) return "unexpected";
  const { message } = body;
  if (message === "OK") return "ok";
  if (message === "UNAUTHORIZED") return "bad-credentials";
  const roles = VerifyAuthRoles.safeParse(message);
  if (roles.success) return roles.data.canRead ? "ok" : "bad-credentials";
  return "unexpected";
}

/**
 * The treatment type tconnectsync writes for every bolus (v0.7.0 plan §5). Temp Basal, Sleep and
 * every other type are filtered out in the query and never reach Nænsom.
 */
export const BOLUS_EVENT_TYPE = "Combo Bolus";
/** Records per page on a normal window, and on a first run (or a catch-up longer than a normal day). */
export const PAGE_COUNT = 200;
export const FIRST_RUN_PAGE_COUNT = 1000;
/** Pages read per call at most; a fuller record is picked up by the next cycle. */
export const MAX_PAGES = 5;
/** A normal window: a day, plus three hours behind the newest stored bolus (plan §5). */
export const NORMAL_WINDOW_MS = 27 * 60 * MINUTE_MS;

/** How many records to ask for per page: the large page for a window longer than a normal one. */
export function pageCountFor(since: Date, now: Date): number {
  return now.getTime() - since.getTime() > NORMAL_WINDOW_MS ? FIRST_RUN_PAGE_COUNT : PAGE_COUNT;
}

/** `notes` words tconnectsync writes on a Combo Bolus, mapped to the kind; anything else is `other`. */
const KINDS: Partial<Record<string, PumpBolusKind>> = {
  "Standard Bolus": "standard",
  "BLE Standard Bolus": "standard",
  "Extended Bolus": "extended",
  "Automatic Bolus": "automatic",
};

export function toKind(notes: unknown): PumpBolusKind {
  if (typeof notes !== "string") return "other";
  return KINDS[notes] ?? "other";
}

/**
 * The five fields a bolus needs, and nothing else: `glucose`, `enteredBy`, `utcOffset`, `_id` and
 * every other key of the record are never read beyond this parse. `insulin` is Nightscout's own
 * name for the delivered units. `created_at` is UTC.
 */
export const TreatmentEntry = z.object({
  eventType: z.string().nullish(),
  pump_event_id: z.union([z.string().min(1).max(100), z.number().int().nonnegative()]),
  created_at: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  insulin: z.number().min(0).max(50),
  // tconnectsync writes null, not a missing key, when the pump has no calculator carbs.
  carbs: z.number().nullish(),
  notes: z.unknown().optional(),
});
export type TreatmentEntry = z.infer<typeof TreatmentEntry>;

export const TreatmentsResponse = z.array(z.unknown());

/**
 * The treatment types a reservoir or site change arrives as. tconnectsync writes every fill as
 * `Site Change` and tells them apart in `notes` ("Cartridge Filled", "Cannula Filled", "Tubing
 * Filled"); Nightscout's own careportal and other uploaders write `Site Change` for the infusion set
 * and `Insulin Change` for the reservoir.
 */
export const SITE_CHANGE_EVENT_TYPE = "Site Change";
export const INSULIN_CHANGE_EVENT_TYPE = "Insulin Change";
/**
 * A new sensor: tconnectsync writes `Sensor Start` when the pump starts or joins a CGM session;
 * careportal writes `Sensor Start` or `Sensor Change`. `Sensor Stop` is never read.
 */
export const SENSOR_START_EVENT_TYPE = "Sensor Start";
export const SENSOR_CHANGE_EVENT_TYPE = "Sensor Change";
export const CHANGE_EVENT_TYPES = [
  SITE_CHANGE_EVENT_TYPE,
  INSULIN_CHANGE_EVENT_TYPE,
  SENSOR_START_EVENT_TYPE,
  SENSOR_CHANGE_EVENT_TYPE,
] as const;
/**
 * A change dated more than this after now is not a change that happened: a pump clock or an
 * uploader can send a future time (a sensor read as changing six days ahead). It is skipped.
 */
export const CHANGE_FUTURE_SLACK_MS = 10 * MINUTE_MS;
/** Newest records read per type: about ten days of tconnectsync's three fills per change. */
export const CHANGE_PAGE_COUNT = 30;

/**
 * The part a change record is about, or undefined when it is about neither (a tubing fill). Reads
 * `notes`, then `reason`, as tconnectsync writes the same words in both.
 */
export function toChangeKind(
  eventType: string,
  notes: unknown,
  reason: unknown,
): PumpChangeKind | undefined {
  if (eventType === INSULIN_CHANGE_EVENT_TYPE) return "cartridge";
  if (eventType === SENSOR_START_EVENT_TYPE || eventType === SENSOR_CHANGE_EVENT_TYPE) {
    return "sensor";
  }
  if (eventType !== SITE_CHANGE_EVENT_TYPE) return undefined;
  const words = [notes, reason].find((value) => typeof value === "string" && value.trim() !== "");
  const text = typeof words === "string" ? words.trim().toLowerCase() : "";
  if (text.startsWith("cartridge filled")) return "cartridge";
  if (text.startsWith("tubing filled")) return undefined;
  return "cannula";
}

/** The fields a change needs: its type, an id, its time, and the words that say which part. */
export const ChangeEntry = z.object({
  eventType: z.string(),
  pump_event_id: z.union([z.string().min(1).max(100), z.number().int().nonnegative()]).nullish(),
  _id: z.string().min(1).max(100).optional(),
  created_at: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  notes: z.unknown().optional(),
  reason: z.unknown().optional(),
});
export type ChangeEntry = z.infer<typeof ChangeEntry>;

/**
 * What tconnectsync writes for every stretch of basal the pump delivered, the pump's own
 * adjustments included: a rate an hour and how long it ran. Read for the advisory review only.
 */
export const TEMP_BASAL_EVENT_TYPE = "Temp Basal";
/** Pages of `REVIEW_PAGE_COUNT` read per type at most: a fortnight of five-minute stretches fits. */
export const REVIEW_PAGE_COUNT = 1000;
export const REVIEW_MAX_PAGES = 8;

/** The three fields a stretch of basal needs. `absolute` is the rate where an uploader leaves `rate` out. */
export const TempBasalEntry = z.object({
  eventType: z.literal(TEMP_BASAL_EVENT_TYPE),
  created_at: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  rate: z.number().min(0).max(50).nullish(),
  absolute: z.number().min(0).max(50).nullish(),
  duration: z
    .number()
    .positive()
    .max(24 * 60),
});
export type TempBasalEntry = z.infer<typeof TempBasalEntry>;

/**
 * A treatment that puts another profile of the store in use, for good (`duration` 0 or absent) or
 * for a while (minutes). Some uploaders scale or shift the profile with it (`percentage`,
 * `timeshift`), and then the values in use are not the store's.
 */
export const PROFILE_SWITCH_EVENT_TYPE = "Profile Switch";
/** Switches looked at, newest first, to find the one in force. */
export const PROFILE_SWITCH_COUNT = 20;
export const ProfileSwitchEntry = z.object({
  eventType: z.literal(PROFILE_SWITCH_EVENT_TYPE),
  created_at: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  profile: z.string().min(1),
  duration: z.number().min(0).nullish(),
  percentage: z.number().nullish(),
  timeshift: z.number().nullish(),
});
export type ProfileSwitchEntry = z.infer<typeof ProfileSwitchEntry>;

/** One value of a setting from a time of day on. Nightscout's own editor writes the value as text. */
const ProfileValue = z.object({
  time: z.string().regex(/^(?:[01]?\d|2[0-3]):[0-5]\d$/),
  value: z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).transform(Number),
});
const profileValues = z.array(ProfileValue).min(1).max(48);

/** One named profile of a profile document: the three settings the review reads, and its unit. */
export const ProfileStoreEntry = z.object({
  basal: profileValues,
  carbratio: profileValues,
  sens: profileValues,
  units: z.string().optional(),
});
export type ProfileStoreEntry = z.infer<typeof ProfileStoreEntry>;

/** A profile document: its named profiles and which of them is in use. Every other key is not read. */
export const ProfileDocument = z.object({
  defaultProfile: z.string().optional(),
  store: z.record(z.string(), z.unknown()),
  mills: z.union([z.number(), z.string()]).optional(),
  startDate: z.string().optional(),
  units: z.string().optional(),
});
export type ProfileDocument = z.infer<typeof ProfileDocument>;
/** When a document began, read from one whose settings cannot be: it still marks a change. */
export const ProfileDocumentTime = ProfileDocument.pick({ mills: true, startDate: true });

/**
 * Profile documents asked for, newest first: Nightscout sends ten unless told. An uploader writes
 * one each time the pump's profile changes, and a review looks back over fourteen days of them.
 */
export const PROFILE_DOCUMENT_COUNT = 50;
export const ProfileResponse = z.array(z.unknown());
