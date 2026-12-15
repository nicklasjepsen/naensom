import type { Logger } from "../../log";
import type {
  ReviewBasal,
  ReviewBolus,
  ReviewProfile,
  ReviewProfileSpan,
  ReviewReading,
} from "../../review/stats";
import type { NightscoutCredential } from "../../schemas/glucose";
import { MGDL_PER_MMOL } from "../units";
import {
  ENDPOINTS,
  EntriesResponse,
  MINUTE_MS,
  PROFILE_DOCUMENT_COUNT,
  ProfileDocument,
  ProfileDocumentTime,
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
  /** The profiles in use over the window, oldest first; a null one could not be told. */
  history: ReviewProfileSpan[];
}

const DAY_MS = 24 * 60 * MINUTE_MS;
/** Days read at a time, so a slow site is asked a few things at once and not forty. */
const CONCURRENCY = 4;

/**
 * Reads what the advisory review is computed from (plan 2026-12-14-ios-advisory-review §5): the
 * sensor entries a day at a time, the boluses and the stretches of basal the pump recorded, and
 * the pump's profile with the changes to it inside those days. Read-only like every Nightscout adapter: each call goes through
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
    const { profile, history } = await this.profiles(from, to);
    const [readings, boluses, basal] = await Promise.all([
      this.readings(from, to),
      this.pump.fetchBolusesSince(from),
      this.basal(from, to),
    ]);
    return {
      profile,
      history,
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

  /** The profile switches up to `to`, newest first; `unread` when one of them cannot be read. */
  private async switches(
    to: Date,
  ): Promise<{ list: ProfileSwitchEntry[]; unread: boolean; full: boolean }> {
    const query = new URLSearchParams({
      "find[eventType]": PROFILE_SWITCH_EVENT_TYPE,
      count: String(PROFILE_SWITCH_COUNT),
    });
    const rows = TreatmentsResponse.safeParse(await this.request(ENDPOINTS.treatments, query));
    if (!rows.success) throw new NightscoutError("UnexpectedShape", 200);
    const list: ProfileSwitchEntry[] = [];
    let unread = false;
    for (const row of rows.data) {
      // A site that ignores the filter sends other treatments too; they are not switches.
      if ((row as { eventType?: unknown } | null)?.eventType !== PROFILE_SWITCH_EVENT_TYPE)
        continue;
      const entry = ProfileSwitchEntry.safeParse(row);
      // A switch that cannot be read may be the one in force.
      if (!entry.success) unread = true;
      else if (Date.parse(entry.data.created_at) <= to.getTime()) list.push(entry.data);
    }
    list.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return { list, unread, full: rows.data.length >= PROFILE_SWITCH_COUNT };
  }

  /**
   * The profile in use at `to`, and the profiles in use from `from` on, oldest first: the pump's
   * settings can change inside the days a review looks at, and each day is held against its own.
   *
   * At any moment the profile is the default one of the newest profile document that had begun
   * (an uploader such as tconnectsync writes a new document when the pump's profile changes, with
   * the pump's active profile as its default), unless a profile switch in force then names another
   * of its store. A switch that scales or shifts the profile, one that names a profile the store
   * does not hold, one older than the document it would overrule, and a document that cannot be
   * read all leave it untold: every
   * proposal starts from these values, so a guess is worse than no review. The profile at `to` is
   * null then, with the reason as a code in the log; a span of the history is null and its days
   * are counted under no settings.
   */
  private async profiles(from: Date, to: Date): Promise<Pick<ReviewData, "profile" | "history">> {
    const list = ProfileResponse.safeParse(
      await this.request(
        ENDPOINTS.profile,
        new URLSearchParams({ count: String(PROFILE_DOCUMENT_COUNT) }),
      ),
    );
    if (!list.success) throw new NightscoutError("UnexpectedShape", 200);
    // A document that cannot be read may be the one in force: it keeps its place in time, and
    // one without a time could be in force at any moment.
    const documents = list.data
      .map((row) => {
        const document = ProfileDocument.safeParse(row);
        if (document.success) return { start: startOf(document.data), document: document.data };
        const time = ProfileDocumentTime.safeParse(row);
        return { start: time.success ? startOf(time.data) : 0, document: null };
      })
      .sort((a, b) => b.start - a.start);
    if (documents.length === 0) return { profile: null, history: [] };
    if (documents.some((entry) => entry.document === null && entry.start <= 0)) {
      return { profile: this.undecided("profile-unread"), history: [] };
    }
    const switches = await this.switches(to);
    const lapse = (entry: ProfileSwitchEntry) =>
      (entry.duration ?? 0) === 0
        ? Number.POSITIVE_INFINITY
        : Date.parse(entry.created_at) + (entry.duration ?? 0) * MINUTE_MS;

    /** The profile in use at `at`, or why it cannot be told. */
    const resolve = (at: number): ReviewProfile | { code: string } => {
      // The newest document, when none had begun: a site's first one may carry no usable time.
      const begun =
        documents.find((entry) => entry.start <= at) ??
        (at >= to.getTime() ? documents[0] : undefined);
      if (begun === undefined) return { code: "before-profile" };
      const { document } = begun;
      if (document === null) return { code: "profile-unread" };
      const names = Object.keys(document.store);
      let name = document.defaultProfile ?? (names.length === 1 ? names[0] : undefined);
      if (name === undefined) return { code: "no-default" };
      if (switches.unread) return { code: "switch-unread" };
      const inForce = switches.list.find(
        (entry) => Date.parse(entry.created_at) <= at && lapse(entry) > at,
      );
      // Every switch looked at had lapsed: an older one, not read, may still hold.
      if (inForce === undefined && switches.full) return { code: "switch-unread" };
      if (inForce !== undefined) {
        if ((inForce.percentage ?? 100) !== 100 || (inForce.timeshift ?? 0) !== 0)
          return { code: "switch-scaled" };
        if (inForce.profile !== name) {
          if (!(inForce.profile in document.store)) return { code: "switch-unknown-profile" };
          if (Date.parse(inForce.created_at) < begun.start)
            return { code: "switch-older-than-profile" };
          name = inForce.profile;
        }
      }
      const entry = ProfileStoreEntry.safeParse(document.store[name]);
      if (!entry.success) return { code: "no-settings" };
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
    };

    // Every moment inside the window at which the profile in use can change.
    const inside = (ts: number) => ts > from.getTime() && ts <= to.getTime();
    const moments = [
      from.getTime(),
      ...documents.map((entry) => entry.start).filter(inside),
      ...switches.list.flatMap((entry) =>
        [Date.parse(entry.created_at), lapse(entry)].filter(inside),
      ),
    ];
    const history: ReviewProfileSpan[] = [...new Set(moments)]
      .sort((a, b) => a - b)
      .map((moment) => {
        const resolved = resolve(moment);
        return { from: moment, profile: "code" in resolved ? null : resolved };
      })
      .filter(
        (span, index, all) =>
          index === 0 || JSON.stringify(span.profile) !== JSON.stringify(all[index - 1]?.profile),
      );

    const now = resolve(to.getTime());
    if (!("code" in now)) return { profile: now, history };
    if (now.code.startsWith("switch-") || now.code === "profile-unread") this.undecided(now.code);
    return { profile: null, history };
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
function startOf(document: Pick<ProfileDocument, "mills" | "startDate">): number {
  const mills = Number(document.mills);
  if (Number.isFinite(mills) && mills > 0) return mills;
  const parsed = Date.parse(document.startDate ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}
