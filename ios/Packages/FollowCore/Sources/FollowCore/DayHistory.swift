import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One bolus as the site has it: when it was given, the units delivered, and the grams of
/// carbohydrate the pump's calculator was given with it, if any.
public struct PumpBolus: Equatable, Sendable {
    /// What the app says beside a bolus: nothing, that the pump gave it by itself, or that it was
    /// given over time.
    public enum Kind: Equatable, Sendable {
        case plain
        case automatic
        case extended
    }

    public var at: Date
    public var units: Double
    public var carbs: Int?
    public var kind: Kind

    public init(at: Date, units: Double, carbs: Int? = nil, kind: Kind = .plain) {
        self.at = at
        self.units = units
        self.carbs = carbs
        self.kind = kind
    }
}

/// One basal rate the pump recorded: from when, units per hour, and the time the uploader wrote
/// that it lasted (tconnectsync cuts the last record of every upload short, so the next record's
/// time says more: `InsulinDay`).
public struct BasalRate: Equatable, Sendable {
    public var at: Date
    public var unitsPerHour: Double
    public var duration: TimeInterval

    public init(at: Date, unitsPerHour: Double, duration: TimeInterval) {
        self.at = at
        self.unitsPerHour = unitsPerHour
        self.duration = duration
    }
}

/// The insulin records read for one day: the boluses, and the basal rates when the pump itself
/// recorded them, both oldest first. The basal rates start some hours before the day, so the rate
/// in force at midnight is among them.
public struct PumpRecords: Equatable, Sendable {
    public var boluses: [PumpBolus]
    public var basal: [BasalRate]

    public init(boluses: [PumpBolus] = [], basal: [BasalRate] = []) {
        self.boluses = boluses
        self.basal = basal
    }

    /// Made-up records for the demo, the same every day: four boluses at meals, two the pump gave
    /// by itself and one given over time, and a basal rate that changes every six hours. Only what
    /// lies before `now` is there, so today stops at this moment.
    public static func demo(day: DateInterval, now: Date) -> PumpRecords {
        func at(_ hour: Double) -> Date { day.start.addingTimeInterval(hour * 3600) }
        let boluses = [
            PumpBolus(at: at(7.2), units: 2.35, carbs: 30),
            PumpBolus(at: at(9.7), units: 0.45, kind: .automatic),
            PumpBolus(at: at(12.1), units: 3.1, carbs: 40),
            PumpBolus(at: at(15.5), units: 1.2, carbs: 15),
            PumpBolus(at: at(16.9), units: 0.6, kind: .automatic),
            PumpBolus(at: at(18.25), units: 3.8, carbs: 50),
            PumpBolus(at: at(18.9), units: 0.9, kind: .extended),
        ]
        let basal = [(0.0, 0.45), (6.0, 0.6), (12.0, 0.55), (18.0, 0.5)].map { hour, rate in
            BasalRate(at: at(hour), unitsPerHour: rate, duration: 6 * 3600)
        }
        return PumpRecords(boluses: boluses.filter { $0.at <= now }, basal: basal.filter { $0.at <= now })
    }
}

/// The insulin one day's records add up to: every bolus with its time, the boluses together, and
/// the basal the pump's recorded rates come to. Sums of what was delivered, about the past only.
/// Nothing here works out, suggests or takes a dose (`CLAUDE.md`, hard rules).
public struct InsulinDay: Equatable, Sendable {
    /// A basal rate stands until the pump records the next one, but never longer than the time
    /// written on it or this, whichever is longer: a pump with automatic basal records a rate
    /// every five minutes, so more than three missed ones is a hole and not a rate that held.
    public static let basalBridge: TimeInterval = 15 * 60
    /// Under this share of the day, the summary says how much time the basal builds on.
    public static let fullCoverage = 0.9

    /// The day's boluses, oldest first.
    public let boluses: [PumpBolus]
    /// The boluses together, in hundredths of a unit like the pump writes them.
    public let bolusUnits: Double
    /// The basal the recorded rates come to, in hundredths; nil when the site has no basal the pump
    /// itself recorded for the day.
    public let basalUnits: Double?
    /// The part of the day the basal rates account for.
    public let basalCovered: TimeInterval
    /// The part of the day that has passed: all of it for a day gone by, midnight until now today.
    public let elapsed: TimeInterval
    /// How far into the day the records reach: the newest bolus, or the end of the time the newest
    /// basal rate stands for, whichever is later. Today's figures are as of this moment.
    public let recordedUntil: Date?

    public init(_ records: PumpRecords, day: DateInterval, now: Date) {
        let end = min(day.end, now)
        let boluses = records.boluses
            .filter { $0.at >= day.start && $0.at < day.end && $0.at <= now }
            .sorted { $0.at < $1.at }
        // One rate per moment; the copy read last wins.
        var byTime: [Date: BasalRate] = [:]
        for rate in records.basal where rate.at <= now { byTime[rate.at] = rate }
        let rates = byTime.values.sorted { $0.at < $1.at }
        var units = 0.0
        var covered: TimeInterval = 0
        var basalUntil: Date?
        for (index, rate) in rates.enumerated() {
            let next = index + 1 < rates.count ? rates[index + 1].at : nil
            // The last rate read stands for the time written on it, and no guess beyond that.
            let longest = next == nil ? rate.duration : max(rate.duration, Self.basalBridge)
            let until = min(next ?? .distantFuture, rate.at.addingTimeInterval(max(longest, 0)))
            let held = min(until, end).timeIntervalSince(max(rate.at, day.start))
            if rate.at >= day.start && rate.at < day.end { basalUntil = max(basalUntil ?? rate.at, rate.at) }
            guard held > 0 else { continue }
            units += rate.unitsPerHour * held / 3600
            covered += held
            basalUntil = max(basalUntil ?? .distantPast, min(until, end))
        }
        self.boluses = boluses
        self.bolusUnits = Self.hundredths(boluses.reduce(0) { $0 + $1.units })
        self.basalUnits = rates.isEmpty ? nil : Self.hundredths(units)
        self.basalCovered = covered
        self.elapsed = max(0, end.timeIntervalSince(day.start))
        self.recordedUntil = [boluses.last?.at, basalUntil].compactMap { $0 }.max()
    }

    /// Bolus and basal together. Added from the two figures as shown, so the three always agree.
    public var totalUnits: Double { Self.hundredths(bolusUnits + (basalUnits ?? 0)) }

    /// True when the day has neither a bolus nor a basal rate; the app then shows nothing about insulin.
    public var isEmpty: Bool { boluses.isEmpty && basalUnits == nil }

    /// False when the basal rates leave a noticeable part of the day out (the pump out of reach of
    /// its phone, an uploader that was down, a site followed for less than the day).
    public var isBasalComplete: Bool { basalCovered >= elapsed * Self.fullCoverage }

    /// The bolus share of the total, 0...1, for drawing.
    public var bolusFraction: Double {
        let total = bolusUnits + (basalUnits ?? 0)
        return total > 0 ? bolusUnits / total : 0
    }

    static func hundredths(_ units: Double) -> Double {
        (units * 100).rounded() / 100
    }
}

extension RangeSummary {
    /// One calendar day: the readings from `day.start` up to `day.end`, or up to now when the day
    /// is not over, counted by time like a curve window.
    public init(_ readings: [Reading], day: DateInterval, thresholds: GlucoseThresholds = RangeSummary.target, now: Date) {
        let end = min(day.end, now)
        let points = readings.filter { $0.at >= day.start && $0.at < end }.sorted { $0.at < $1.at }
        self.init(points: points, span: max(0, end.timeIntervalSince(day.start)), end: end, thresholds: thresholds)
    }
}

extension ReadingHistory {
    /// The readings one day's curve shows, oldest first.
    public static func points(_ readings: [Reading], day: DateInterval) -> [Reading] {
        readings.filter { $0.at >= day.start && $0.at < day.end }.sorted { $0.at < $1.at }
    }
}

extension NightscoutClient {
    /// Basal rates are read from this long before the day, for the rate in force at midnight.
    public static let basalLead: TimeInterval = 6 * 3600
    /// The most treatments one day's read asks for: a pump that records its basal every five
    /// minutes writes about 360 in the day and the hours before it. A cap only.
    public static let dayTreatmentsLimit = 2000
    /// Sanity bounds, as the web app's reader has them for a bolus: anything outside is not a
    /// figure a pump delivered and is skipped.
    static let maxBolusUnits = 50.0
    static let maxBasalRate = 50.0

    /// The request for every reading from `from` up to `to` (the newest `limit` of them).
    public static func entriesRequest(baseURL: URL, token: String, from: Date, to: Date, limit: Int) -> URLRequest {
        func milliseconds(_ date: Date) -> String { String(Int64((date.timeIntervalSince1970 * 1000).rounded(.down))) }
        return dayRequest(baseURL: baseURL, path: entriesPath, token: token, query: [
            URLQueryItem(name: "find[date][$gte]", value: milliseconds(from)),
            URLQueryItem(name: "find[date][$lt]", value: milliseconds(to)),
            URLQueryItem(name: "count", value: String(max(1, limit))),
        ])
    }

    /// The request for every treatment from `from` up to `to` (the newest `limit` of them), of any
    /// type: a bolus is told by its `insulin`, a basal rate by its type.
    public static func treatmentsRequest(baseURL: URL, token: String, from: Date, to: Date, limit: Int) -> URLRequest {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return dayRequest(baseURL: baseURL, path: treatmentsPath, token: token, query: [
            URLQueryItem(name: "find[created_at][$gte]", value: formatter.string(from: from)),
            URLQueryItem(name: "find[created_at][$lt]", value: formatter.string(from: to)),
            URLQueryItem(name: "count", value: String(max(1, limit))),
        ])
    }

    private static func dayRequest(baseURL: URL, path: String, token: String, query: [URLQueryItem]) -> URLRequest {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        components.path = components.path + path
        components.queryItems = query
        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if !token.isEmpty { request.setValue(token, forHTTPHeaderField: "api-secret") }
        return request
    }

    /// One day's readings, newest first.
    public func readings(site: String, token: String, day: DateInterval) async throws -> [Reading] {
        let base = try Self.normalizeBaseURL(site)
        let request = Self.entriesRequest(baseURL: base, token: token, from: day.start, to: day.end, limit: ReadingHistory.fetchLimit)
        let (body, status) = try await transport.send(request)
        if status == 401 || status == 403 { throw NightscoutError.tokenRefused }
        guard (200..<300).contains(status) else { throw NightscoutError.status(status) }
        return try Self.parseEntries(body)
    }

    /// One day's insulin records, with the basal rates of the six hours before it. A token without
    /// read access to treatments, or any other refusal, throws like the readings do.
    public func pumpRecords(site: String, token: String, day: DateInterval, now: Date = Date()) async throws -> PumpRecords {
        let base = try Self.normalizeBaseURL(site)
        let request = Self.treatmentsRequest(
            baseURL: base, token: token, from: day.start.addingTimeInterval(-Self.basalLead), to: day.end, limit: Self.dayTreatmentsLimit
        )
        let (body, status) = try await transport.send(request)
        if status == 401 || status == 403 { throw NightscoutError.tokenRefused }
        guard (200..<300).contains(status) else { throw NightscoutError.status(status) }
        return try Self.parsePumpRecords(body, now: now)
    }

    /// The boluses and basal rates in a treatments answer, oldest first.
    ///
    /// A bolus is any treatment with an `insulin` above zero, whatever its type (tconnectsync
    /// writes `Combo Bolus`, careportal and other uploaders their own). The pump's own record
    /// wins, as for the changes: when the answer holds a bolus the pump recorded (it carries the
    /// pump's event number), a typed one is not counted, so a bolus also noted by hand is not
    /// there twice.
    ///
    /// A basal rate is a `Temp Basal` the pump recorded. Only those: a pump's own log is the
    /// whole basal, while a temporary rate from another uploader lies on top of a profile this
    /// app does not read, and would add up to less than was given.
    ///
    /// A record without a readable time, dated more than ten minutes ahead of `now`, or with a
    /// figure that is not a number or out of range is skipped; anything not an array is refused.
    public static func parsePumpRecords(_ data: Data, now: Date = Date()) throws -> PumpRecords {
        guard let root = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]),
              let array = root as? [Any]
        else { throw NightscoutError.notNightscout }
        let latest = now.addingTimeInterval(changeFutureSlack)
        var boluses: [(bolus: PumpBolus, fromPump: Bool)] = []
        var basal: [BasalRate] = []
        for case let entry as [String: Any] in array {
            guard let created = entry["created_at"] as? String, let at = parseDate(created), at <= latest else { continue }
            let fromPump = hasPumpEventID(entry["pump_event_id"])
            if let units = number(entry["insulin"]), units.isFinite, units > 0, units <= maxBolusUnits {
                let carbs = number(entry["carbs"]).flatMap { $0.isFinite && $0 >= 0.5 && $0 <= 1000 ? Int($0.rounded()) : nil }
                boluses.append((PumpBolus(at: at, units: units, carbs: carbs, kind: bolusKind(notes: entry["notes"])), fromPump))
            } else if fromPump, entry["eventType"] as? String == "Temp Basal",
                      let rate = number(entry["absolute"]) ?? number(entry["rate"]), rate.isFinite, rate >= 0, rate <= maxBasalRate {
                let minutes = number(entry["duration"]).flatMap { $0.isFinite && $0 > 0 ? min($0, 24 * 60) : nil } ?? 0
                basal.append(BasalRate(at: at, unitsPerHour: rate, duration: minutes * 60))
            }
        }
        let ownRecord = boluses.contains { $0.fromPump }
        return PumpRecords(
            boluses: boluses.filter { !ownRecord || $0.fromPump }.map(\.bolus).sorted { $0.at < $1.at },
            basal: basal.sorted { $0.at < $1.at }
        )
    }

    /// tconnectsync names the bolus in `notes`: "Automatic Bolus" and "Eating Soon Automatic Bolus"
    /// are the pump's own, "Extended Bolus" and "BLE Extended Bolus" are given over time, each
    /// perhaps with a remark in brackets after it. Anything else is a bolus with nothing to add.
    static func bolusKind(notes: Any?) -> PumpBolus.Kind {
        guard let text = (notes as? String)?.lowercased() else { return .plain }
        let name = text.split(separator: "(").first.map(String.init) ?? ""
        if name.contains("automatic bolus") { return .automatic }
        if name.contains("extended bolus") { return .extended }
        return .plain
    }
}

extension ReadingFeed {
    /// One day's readings, newest first; the demo's are the demo curve up to now.
    public func readings(_ source: FollowSource, day: DateInterval, now: Date = Date()) async throws -> [Reading] {
        switch source {
        case .demo:
            let end = min(day.end, now)
            guard end > day.start else { return [] }
            let steps = Int(end.timeIntervalSince(day.start) / DemoCurve.interval) + 1
            return DemoCurve.latest(now: end, count: steps).filter { $0.at >= day.start && $0.at < day.end }
        case .nightscout(let site, let token):
            return try await client.readings(site: site.absoluteString, token: token, day: day)
        }
    }

    /// One day's insulin records for the source; the demo's are made up.
    public func pumpRecords(_ source: FollowSource, day: DateInterval, now: Date = Date()) async throws -> PumpRecords {
        switch source {
        case .demo:
            return PumpRecords.demo(day: day, now: now)
        case .nightscout(let site, let token):
            return try await client.pumpRecords(site: site.absoluteString, token: token, day: day, now: now)
        }
    }
}
