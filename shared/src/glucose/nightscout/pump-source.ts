import type { Logger } from "../../log";
import type { NightscoutCredential, ProbeResult } from "../../schemas/glucose";
import { PumpBolus, PumpChange } from "../../schemas/pump";
import type { PumpSource } from "../../pump/types";
import {
  BOLUS_EVENT_TYPE,
  CHANGE_EVENT_TYPES,
  CHANGE_FUTURE_SLACK_MS,
  CHANGE_PAGE_COUNT,
  ChangeEntry,
  ENDPOINTS,
  MAX_PAGES,
  pageCountFor,
  toChangeKind,
  toKind,
  TreatmentEntry,
  TreatmentsResponse,
} from "./protocol";
import { DEFAULT_TIMEOUT_MS, NightscoutError, NightscoutSource } from "./source";
import {
  defaultFetch,
  type FetchLike,
  ReadOnlyEndpointError,
  sendNightscoutRequest,
} from "./transport";

export interface NightscoutPumpSourceOptions extends Pick<NightscoutCredential, "url"> {
  token?: string | undefined;
  apiSecret?: string | undefined;
  fetch?: FetchLike;
  now?: () => Date;
  /** Receives outcome codes and counts only; never the address, the credential, a body or units. */
  log?: Logger;
  /** Deadline per call, headers and body together. */
  timeoutMs?: number;
}

/**
 * One page as read: the boluses it held, how many rows it had, the oldest `created_at`, and one
 * key per record it could not read (its `_id`, or the row itself when it has none), so a record
 * that `$lte` returns on the next page again is counted once.
 */
interface Page {
  rows: number;
  oldest: string | undefined;
  boluses: PumpBolus[];
  dropped: string[];
}

/**
 * The pump record from a Nightscout site (v0.7.0 plan §5): `GET treatments.json` filtered on
 * `eventType=Combo Bolus`, which is what tconnectsync writes for every bolus, and `GET verifyauth`
 * for the probe. Read-only like `NightscoutSource`, on the same transport and error type: every
 * call goes through `sendNightscoutRequest`, which refuses anything but the allow-listed reads.
 */
export class NightscoutPumpSource implements PumpSource {
  readonly fetch: FetchLike;
  private readonly baseUrl: string;
  private readonly auth: Pick<NightscoutCredential, "token" | "apiSecret">;
  private readonly now: () => Date;
  private readonly log: Logger | undefined;
  private readonly timeoutMs: number;
  /** The glucose adapter's probe: one `verifyauth` reading, one verdict, for both connections. */
  private readonly verifier: NightscoutSource;

  constructor(options: NightscoutPumpSourceOptions) {
    this.baseUrl = options.url;
    this.auth = { token: options.token, apiSecret: options.apiSecret };
    this.fetch = options.fetch ?? defaultFetch;
    this.now = options.now ?? (() => new Date());
    this.log = options.log;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.verifier = new NightscoutSource({
      url: options.url,
      token: options.token,
      apiSecret: options.apiSecret,
      fetch: this.fetch,
      now: this.now,
      timeoutMs: this.timeoutMs,
      ...(options.log === undefined ? {} : { log: options.log }),
    });
  }

  /**
   * Boluses recorded at or after `since`, oldest first, one per `pump_event_id`. Nightscout answers
   * newest first; while a page comes back full the next one asks at or below the oldest time seen
   * (`$lte`, so a record sharing that time beyond the page is not skipped) and the records already
   * seen are dropped, at most five pages. A full page whose oldest time is the cursor's own ends
   * the paging: every record on it shares that time and the cursor cannot move. A record that
   * cannot be read is dropped and counted once, however many pages return it, in one
   * `pump.dropped` line.
   */
  async fetchBolusesSince(since: Date): Promise<PumpBolus[]> {
    const count = pageCountFor(since, this.now());
    const bySourceId = new Map<string, PumpBolus>();
    const dropped = new Set<string>();
    let atOrBelow: string | undefined;
    for (let index = 0; index < MAX_PAGES; index += 1) {
      const query = new URLSearchParams({
        "find[created_at][$gte]": since.toISOString(),
        "find[eventType]": BOLUS_EVENT_TYPE,
        count: String(count),
      });
      if (atOrBelow !== undefined) query.set("find[created_at][$lte]", atOrBelow);
      const page = await this.readPage(query, since);
      for (const key of page.dropped) dropped.add(key);
      for (const bolus of page.boluses) {
        if (!bySourceId.has(bolus.sourceId)) bySourceId.set(bolus.sourceId, bolus);
      }
      if (page.rows < count || page.oldest === undefined) break;
      // Every record of a full page at the cursor's own time: asking again would return it again.
      if (atOrBelow !== undefined && Date.parse(page.oldest) === Date.parse(atOrBelow)) break;
      if (index === MAX_PAGES - 1) {
        // A guard against a runaway answer, not a cursor: records older than the fifth page are
        // not read, now or later. Five pages hold far more than a 14-day window of boluses.
        this.log?.warn("pump.page-cap", { count: MAX_PAGES * count, code: "page-cap" });
        break;
      }
      atOrBelow = page.oldest;
    }
    if (dropped.size > 0) {
      this.log?.warn("pump.dropped", { count: dropped.size, code: "malformed" });
    }
    return [...bySourceId.values()].sort(
      (a, b) => Date.parse(a.ts) - Date.parse(b.ts) || (a.sourceId < b.sourceId ? -1 : 1),
    );
  }

  /**
   * Reservoir and infusion-set fills at or after `since`, oldest first, one per record: the newest
   * `CHANGE_PAGE_COUNT` of each change type. Only the newest of each part is ever used, so one page
   * is enough; a record that cannot be read, a tubing fill, and one dated more than ten minutes
   * ahead of now (it did not happen yet) are skipped. The pump's own record wins: for a part the
   * pump has reported in the window (a record with a `pump_event_id`), a hand-typed careportal
   * record of that part is not counted, whatever its date. A typed sensor change can be dated to
   * a round hour, or to a day it was only planned for, and would otherwise move the countdown.
   */
  async fetchChangesSince(since: Date): Promise<PumpChange[]> {
    const byId = new Map<string, PumpChange>();
    const latest = this.now().getTime() + CHANGE_FUTURE_SLACK_MS;
    for (const eventType of CHANGE_EVENT_TYPES) {
      const query = new URLSearchParams({
        "find[created_at][$gte]": since.toISOString(),
        "find[eventType]": eventType,
        count: String(CHANGE_PAGE_COUNT),
      });
      for (const row of await this.readRows(query)) {
        const change = toChange(row, eventType);
        if (change === undefined || Date.parse(change.ts) < since.getTime()) continue;
        if (Date.parse(change.ts) > latest) continue;
        if (!byId.has(change.sourceId)) byId.set(change.sourceId, change);
      }
    }
    const all = [...byId.values()];
    const fromPump = new Set(all.filter(isFromPump).map((change) => change.kind));
    return all
      .filter((change) => isFromPump(change) || !fromPump.has(change.kind))
      .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  }

  /** "ok" means the site answered `verifyauth` with read access (see `NightscoutSource.probe`). */
  probe(): Promise<ProbeResult> {
    return this.verifier.probe();
  }

  /** One allow-listed `GET treatments.json`, read as a page of boluses. */
  private async readPage(query: URLSearchParams, since: Date): Promise<Page> {
    return toPage(await this.readRows(query), since);
  }

  /** One allow-listed `GET treatments.json`; the transport refuses any other call before sending. */
  private async readRows(query: URLSearchParams): Promise<unknown[]> {
    // One signal for the request and the body: a stall anywhere ends as a timeout, not a hang.
    const signal = AbortSignal.timeout(this.timeoutMs);
    let status: number;
    let text: string;
    try {
      const response = await sendNightscoutRequest(this.fetch, {
        baseUrl: this.baseUrl,
        ...ENDPOINTS.treatments,
        auth: this.auth,
        signal,
        query,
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
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = undefined;
    }
    const list = TreatmentsResponse.safeParse(body);
    if (!list.success) {
      this.log?.warn("nightscout.request-failed", { code: "UnexpectedShape" });
      throw new NightscoutError("UnexpectedShape", status);
    }
    return list.data;
  }
}

/** The id prefix of a change the pump itself recorded; a careportal record gets `ns:`. */
const PUMP_CHANGE_PREFIX = "pump:";

function isFromPump(change: PumpChange): boolean {
  return change.sourceId.startsWith(PUMP_CHANGE_PREFIX);
}

/** A change record of the type asked for, or undefined: another type, unreadable, a tubing fill. */
function toChange(row: unknown, eventType: string): PumpChange | undefined {
  const entry = ChangeEntry.safeParse(row);
  if (!entry.success || entry.data.eventType !== eventType) return undefined;
  const kind = toChangeKind(entry.data.eventType, entry.data.notes, entry.data.reason);
  if (kind === undefined) return undefined;
  const id = entry.data.pump_event_id ?? entry.data._id;
  if (id === undefined) return undefined;
  const parsed = PumpChange.safeParse({
    // tconnectsync's pump_event_id is a sequence number per pump; prefixed, so a careportal `_id`
    // can never collide with it.
    sourceId: `${entry.data.pump_event_id == null ? "ns:" : PUMP_CHANGE_PREFIX}${String(id)}`,
    kind,
    ts: new Date(Date.parse(entry.data.created_at)).toISOString(),
  });
  return parsed.success ? parsed.data : undefined;
}

/** A row of another treatment type is ignored, not dropped: the query should not have sent it. */
function isOtherType(row: unknown): boolean {
  if (typeof row !== "object" || row === null || !("eventType" in row)) return false;
  return row.eventType !== BOLUS_EVENT_TYPE;
}

function oldestOf(rows: readonly unknown[]): string | undefined {
  let oldest: string | undefined;
  for (const row of rows) {
    if (typeof row !== "object" || row === null || !("created_at" in row)) continue;
    const value = row.created_at;
    if (typeof value !== "string" || Number.isNaN(Date.parse(value))) continue;
    if (oldest === undefined || Date.parse(value) < Date.parse(oldest)) oldest = value;
  }
  return oldest;
}

/**
 * The mapping of plan §5: `ts` from `created_at` (UTC), the units as recorded (two decimals, as the
 * column holds them), the kind from `notes`, the calculator's carbs only when they round to 1–1000 g.
 */
function toBolus(entry: TreatmentEntry): PumpBolus | undefined {
  // Carbs outside the contract (a fraction that rounds to 0, more than 1000 g) are left out; the
  // bolus itself is still a fact the pump recorded and is kept.
  const rounded =
    entry.carbs != null && Number.isFinite(entry.carbs) ? Math.round(entry.carbs) : undefined;
  const carbs = PumpBolus.shape.carbs.safeParse(rounded).success ? rounded : undefined;
  const parsed = PumpBolus.safeParse({
    sourceId: String(entry.pump_event_id),
    ts: new Date(Date.parse(entry.created_at)).toISOString(),
    units: Math.round(entry.insulin * 100) / 100,
    kind: toKind(entry.notes),
    ...(carbs === undefined ? {} : { carbs }),
  });
  return parsed.success ? parsed.data : undefined;
}

/** Nightscout's own `_id` when the row has one, else the row as sent; never logged. */
function droppedKey(row: unknown): string {
  if (typeof row === "object" && row !== null && "_id" in row && typeof row._id === "string") {
    return `id:${row._id}`;
  }
  return `row:${JSON.stringify(row)}`;
}

function toPage(rows: readonly unknown[], since: Date): Page {
  const boluses: PumpBolus[] = [];
  const dropped: string[] = [];
  for (const row of rows) {
    if (isOtherType(row)) continue;
    const entry = TreatmentEntry.safeParse(row);
    const bolus = entry.success ? toBolus(entry.data) : undefined;
    if (bolus === undefined) {
      dropped.push(droppedKey(row));
      continue;
    }
    if (Date.parse(bolus.ts) >= since.getTime()) boluses.push(bolus);
  }
  return { rows: rows.length, oldest: oldestOf(rows), boluses, dropped };
}
