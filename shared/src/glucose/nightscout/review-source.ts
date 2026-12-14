import type { Logger } from "../../log";
import type { ReviewBasal, ReviewBolus, ReviewProfile, ReviewReading } from "../../review/stats";
import type { NightscoutCredential } from "../../schemas/glucose";
import { MGDL_PER_MMOL } from "../units";
import {
  ENDPOINTS,
  EntriesResponse,
  MINUTE_MS,
  ProfileDocument,
  ProfileResponse,
  PROFILE_SWITCH_COUNT,
  PROFILE_SWITCH_EVENT_TYPE,
  ProfileStoreEntry,
  ProfileSwitchEntry,
  REVIEW_MAX_PAGES,
  REVIEW_PAGE_COUNT,
  SgvEntry,
  TEMP_BASAL_EVENT_TYPE,
  TempBasalEntry,
  TreatmentsResponse,
} from "./protocol";
import { NightscoutPumpSource } from "./pump-source";
import { DEFAULT_TIMEOUT_MS, NightscoutError } from "./source";
import {
  defaultFetch,
  type FetchLike,
  ReadOnlyEndpointError,
  sendNightscoutRequest,
} from "./transport";

export interface NightscoutReviewSourceOptions extends Pick<NightscoutCredential, "url"> {
  token?: string | undefined;
  apiSecret?: string | undefined;
  fetch?: FetchLike;
  now?: () => Date;
  /** Receives outcome codes and counts only; never the address, the credential, a body or a figure. */
  log?: Logger;
  timeoutMs?: number;
}

/** What a review is computed from. Held for the length of one request and never stored. */
export interface ReviewData {
  readings: ReviewReading[];
  boluses: ReviewBolus[];
  basal: ReviewBasal[];
  /** Null when the site has no profile with all three settings. */
  profile: ReviewProfile | null;
}

const DAY_MS = 24 * 60 * MINUTE_MS;
/** Days read at a time, so a slow site is asked a few things at once and not forty. */
const CONCURRENCY = 4;

/**
 * Reads what the advisory review is computed from (plan 2026-12-14-ios-advisory-review §5): the
 * sensor entries a day at a time, the boluses and the stretches of basal the pump recorded, and
 * the pump's profile. Read-only like every Nightscout adapter: each call goes through
 * `sendNightscoutRequest`, which sends allow-listed `GET`s only.
 */
export class NightscoutReviewSource {
  private readonly fetch: FetchLike;
  private readonly baseUrl: string;
  private readonly auth: Pick<NightscoutCredential, "token" | "apiSecret">;
  private readonly log: Logger | undefined;
  private readonly timeoutMs: number;
  private readonly pump: NightscoutPumpSource;

  constructor(options: NightscoutReviewSourceOptions) {
    this.baseUrl = options.url;
    this.auth = { token: options.token, apiSecret: options.apiSecret };
    this.fetch = options.fetch ?? defaultFetch;
    this.log = options.log;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.pump = new NightscoutPumpSource({
      url: options.url,
      token: options.token,
      apiSecret: options.apiSecret,
      fetch: this.fetch,
      timeoutMs: this.timeoutMs,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.log === undefined ? {} : { log: options.log }),
    });
  }

  async read(from: Date, to: Date): Promise<ReviewData> {
    const profile = await this.profile(to);
    const [readings, boluses, basal] = await Promise.all([
      this.readings(from, to),
      this.pump.fetchBolusesSince(from),
      this.basal(from, to),
    ]);
    return {
      profile,
      readings,
      basal,
      boluses: boluses
        .map((bolus): ReviewBolus => ({
          ts: Date.parse(bolus.ts),
          units: bolus.units,
          carbs: bolus.carbs ?? null,
          automatic: bolus.kind === "automatic",
        }))
        .filter((bolus) => bolus.ts < to.getTime()),
    };
  }

  /** Every sensor entry from `from` up to `to`, a day a call. Doubles are kept: the statistics count by time. */
  private async readings(from: Date, to: Date): Promise<ReviewReading[]> {
    const windows: [number, number][] = [];
    for (let start = from.getTime(); start < to.getTime(); start += DAY_MS) {
      windows.push([start, Math.min(start + DAY_MS, to.getTime())]);
    }
    const out: ReviewReading[] = [];
    let capped = 0;
    for (let index = 0; index < windows.length; index += CONCURRENCY) {
      const days = await Promise.all(
        windows.slice(index, index + CONCURRENCY).map(async ([start, end]) => {
          const body = await this.request(
            ENDPOINTS.entries,
            new URLSearchParams({
              "find[date][$gte]": String(start),
              "find[date][$lt]": String(end),
              count: String(REVIEW_PAGE_COUNT),
            }),
          );
          const list = EntriesResponse.safeParse(body);
          if (!list.success) throw new NightscoutError("UnexpectedShape", 200);
          return list.data;
        }),
      );
      for (const rows of days) {
        if (rows.length >= REVIEW_PAGE_COUNT) capped += 1;
        for (const row of rows) {
          const entry = SgvEntry.safeParse(row);
          if (entry.success) out.push({ ts: entry.data.date, mgdl: entry.data.sgv });
        }
      }
    }
    if (capped > 0) this.log?.warn("review.page-cap", { count: capped, code: "entries" });
    return out;
  }

  /**
   * The stretches of basal from `from` up to `to`, oldest first, one per start time. Asked for from
   * a day earlier and filtered here, and paged like the boluses: newest first, the next page at or
   * below the oldest time seen.
   */
  private async basal(from: Date, to: Date): Promise<ReviewBasal[]> {
    const byStart = new Map<number, ReviewBasal>();
    let atOrBelow: string | undefined;
    for (let page = 0; page < REVIEW_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        "find[created_at][$gte]": new Date(from.getTime() - DAY_MS).toISOString(),
        "find[eventType]": TEMP_BASAL_EVENT_TYPE,
        count: String(REVIEW_PAGE_COUNT),
      });
      if (atOrBelow !== undefined) query.set("find[created_at][$lte]", atOrBelow);
      const list = TreatmentsResponse.safeParse(await this.request(ENDPOINTS.treatments, query));
      if (!list.success) throw new NightscoutError("UnexpectedShape", 200);
      let oldest: string | undefined;
      for (const row of list.data) {
        const entry = TempBasalEntry.safeParse(row);
        if (!entry.success) continue;
        const ts = Date.parse(entry.data.created_at);
        if (oldest === undefined || ts < Date.parse(oldest)) oldest = entry.data.created_at;
        const rate = entry.data.rate ?? entry.data.absolute;
        if (rate == null || ts < from.getTime() - DAY_MS || ts >= to.getTime()) continue;
        if (!byStart.has(ts)) byStart.set(ts, { ts, rate, minutes: entry.data.duration });
      }
      if (list.data.length < REVIEW_PAGE_COUNT || oldest === undefined) break;
      if (atOrBelow !== undefined && Date.parse(oldest) === Date.parse(atOrBelow)) break;
      if (page === REVIEW_MAX_PAGES - 1) {
        this.log?.warn("review.page-cap", { count: REVIEW_MAX_PAGES, code: "basal" });
      }
      atOrBelow = oldest;
    }
    return [...byStart.values()].sort((a, b) => a.ts - b.ts);
  }

  /**
   * The profile switch in force at `at`: the newest that has not lapsed. `"unknown"` when a
   * switch cannot be read, or every one looked at has lapsed and older ones may exist.
   */
  private async switchInForce(at: Date): Promise<ProfileSwitchEntry | null | "unknown"> {
    const query = new URLSearchParams({
      "find[eventType]": PROFILE_SWITCH_EVENT_TYPE,
      count: String(PROFILE_SWITCH_COUNT),
    });
    const list = TreatmentsResponse.safeParse(await this.request(ENDPOINTS.treatments, query));
    if (!list.success) throw new NightscoutError("UnexpectedShape", 200);
    const switches: ProfileSwitchEntry[] = [];
    for (const row of list.data) {
      // A site that ignores the filter sends other treatments too; they are not switches.
      if ((row as { eventType?: unknown } | null)?.eventType !== PROFILE_SWITCH_EVENT_TYPE)
        continue;
      const entry = ProfileSwitchEntry.safeParse(row);
      // A switch that cannot be read may be the one in force.
      if (!entry.success) return "unknown";
      if (Date.parse(entry.data.created_at) <= at.getTime()) switches.push(entry.data);
    }
    switches.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    for (const entry of switches) {
      const minutes = entry.duration ?? 0;
      if (minutes === 0 || Date.parse(entry.created_at) + minutes * MINUTE_MS > at.getTime())
        return entry;
    }
    return list.data.length >= PROFILE_SWITCH_COUNT ? "unknown" : null;
  }

  /**
   * The profile in use at `at`, or null when there is none to read or it cannot be told which one
   * is in use: every proposal starts from these values, so a guess is worse than no review. The
   * newest profile document's default profile, unless a profile switch in force names another of
   * its store. A switch that scales or shifts the profile, one that names a profile the store does
   * not hold, and one older than the document it would overrule all give null.
   */
  private async profile(at: Date): Promise<ReviewProfile | null> {
    const list = ProfileResponse.safeParse(await this.request(ENDPOINTS.profile));
    if (!list.success) throw new NightscoutError("UnexpectedShape", 200);
    const documents = list.data
      .flatMap((row) => {
        const document = ProfileDocument.safeParse(row);
        return document.success ? [document.data] : [];
      })
      .sort((a, b) => startOf(b) - startOf(a));
    const document = documents[0];
    if (document === undefined) return null;
    const names = Object.keys(document.store);
    let name = document.defaultProfile ?? (names.length === 1 ? names[0] : undefined);
    if (name === undefined) return null;
    const inForce = await this.switchInForce(at);
    if (inForce === "unknown") return this.undecided("switch-unread");
    if (inForce !== null) {
      if ((inForce.percentage ?? 100) !== 100 || (inForce.timeshift ?? 0) !== 0)
        return this.undecided("switch-scaled");
      if (inForce.profile !== name) {
        if (!(inForce.profile in document.store)) return this.undecided("switch-unknown-profile");
        if (Date.parse(inForce.created_at) < startOf(document))
          return this.undecided("switch-older-than-profile");
        name = inForce.profile;
      }
    }
    const entry = ProfileStoreEntry.safeParse(document.store[name]);
    if (!entry.success) return null;
    const unit = (entry.data.units ?? document.units ?? "mg/dl").toLowerCase();
    const perMgdl = unit.startsWith("mmol") ? MGDL_PER_MMOL : 1;
    const minutes = (values: ProfileStoreEntry["basal"], factor = 1) =>
      values.map(({ time, value }) => {
        const [hours = "0", rest = "0"] = time.split(":");
        return { minute: Number(hours) * 60 + Number(rest), value: value * factor };
      });
    return {
      basal: minutes(entry.data.basal),
      carbRatio: minutes(entry.data.carbratio),
      sensitivityMgdl: minutes(entry.data.sens, perMgdl),
    };
  }

  /** Says why the profile in use could not be told, as a code, and gives none. */
  private undecided(code: string): null {
    this.log?.warn("review.profile-undecided", { code });
    return null;
  }

  private async request(
    endpoint: (typeof ENDPOINTS)[keyof typeof ENDPOINTS],
    query?: URLSearchParams,
  ): Promise<unknown> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let status: number;
    let text: string;
    try {
      const response = await sendNightscoutRequest(this.fetch, {
        baseUrl: this.baseUrl,
        ...endpoint,
        auth: this.auth,
        signal,
        ...(query === undefined ? {} : { query }),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      if (error instanceof ReadOnlyEndpointError) throw error;
      const code = signal.aborted ? "Timeout" : "Network";
      this.log?.warn("nightscout.unreachable", { code });
      throw new NightscoutError(code, 0);
    }
    if (status < 200 || status >= 300) {
      this.log?.warn("nightscout.request-failed", { code: String(status) });
      throw new NightscoutError(String(status), status);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      this.log?.warn("nightscout.request-failed", { code: "UnexpectedShape" });
      throw new NightscoutError("UnexpectedShape", status);
    }
  }
}

/** When a profile document took effect: its `mills`, else its `startDate`, else the beginning of time. */
function startOf(document: ProfileDocument): number {
  const mills = Number(document.mills);
  if (Number.isFinite(mills) && mills > 0) return mills;
  const parsed = Date.parse(document.startDate ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}
