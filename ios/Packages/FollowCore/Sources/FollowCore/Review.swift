import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The advisory review (plan `docs/superpowers/plans/2026-12-14-ios-advisory-review.md`; contract
// `shared/src/schemas/review.ts`): on request the relay reads the last 14 days from the site,
// works out statistics, asks an AI model, checks every proposal in code and answers this. The app
// shows it and changes nothing anywhere: a proposal is something to go through with the diabetes
// team, never a dose to give now.

/// A pump setting a proposal can be about.
public enum ReviewSetting: String, Codable, Sendable, CaseIterable {
    case basal
    case carbRatio
    case correctionFactor

    /// The setting's name, as the pump's own menus write it.
    public func name(in language: Language) -> String {
        switch (self, language) {
        case (.basal, _): return "Basal"
        case (.carbRatio, .da): return "Kulhydratforhold"
        case (.carbRatio, .en): return "Carb ratio"
        case (.correctionFactor, .da): return "Korrektionsfaktor"
        case (.correctionFactor, .en): return "Correction factor"
        }
    }

    /// The unit its values are in: "E/t", "g/E" and "mmol/L pr. E" in Danish, "U/h", "g/U" and
    /// "mmol/L per U" in English; the correction factor follows the review's glucose unit.
    public func unit(glucoseUnit: GlucoseUnit, language: Language) -> String {
        let units = PumpStatus.unitLabel(language)
        switch self {
        case .basal: return language == .da ? "\(units)/t" : "\(units)/h"
        case .carbRatio: return "g/\(units)"
        case .correctionFactor: return "\(glucoseUnit.label) \(language == .da ? "pr." : "per") \(units)"
        }
    }

    /// The fewest decimals a value is written with: a basal rate "0,40", a correction factor in
    /// mmol/L "2,5", the others whole.
    func leastDecimals(glucoseUnit: GlucoseUnit) -> Int {
        switch self {
        case .basal: return 2
        case .carbRatio: return 0
        case .correctionFactor: return glucoseUnit == .mmolL ? 1 : 0
        }
    }
}

/// One proposed change that passed every check on the relay: a setting, the stretch of the day it
/// is for, the value in the pump's profile today, the proposed value, and the model's reason.
public struct ReviewProposal: Codable, Equatable, Sendable {
    public var setting: ReviewSetting
    /// "HH:MM"; `to` can be "24:00", the end of the day.
    public var from: String
    public var to: String
    public var current: Double
    public var proposed: Double
    public var reason: String

    public init(setting: ReviewSetting, from: String, to: String, current: Double, proposed: Double, reason: String) {
        self.setting = setting
        self.from = from
        self.to = to
        self.current = current
        self.proposed = proposed
        self.reason = reason
    }

    /// "Basal 03:00–06:00". The times are written as the relay sent them, "24:00" too.
    public func title(in language: Language) -> String {
        "\(setting.name(in: language)) \(from)–\(to)"
    }

    /// The two values, today's first, both with the same number of decimals: as many as they need
    /// (three at most, a pump's finest step) and never fewer than the setting is written with
    /// ("0,45" and "0,40"), in the locale's decimal separator.
    public func values(glucoseUnit: GlucoseUnit, locale: Locale) -> (current: String, proposed: String) {
        var decimals = setting.leastDecimals(glucoseUnit: glucoseUnit)
        while decimals < 3, !Self.isExact(current, decimals) || !Self.isExact(proposed, decimals) {
            decimals += 1
        }
        let separator = locale.decimalSeparator ?? "."
        func text(_ value: Double) -> String {
            let fixed = Self.fixed(value, decimals)
            return separator == "." ? fixed : fixed.replacingOccurrences(of: ".", with: separator)
        }
        return (text(current), text(proposed))
    }

    /// The whole proposal in one line, built by code from the checked values and never by the
    /// model: "Basal 03:00–06:00: 0,45 → 0,40 E/t".
    public func line(glucoseUnit: GlucoseUnit, language: Language, locale: Locale) -> String {
        let values = values(glucoseUnit: glucoseUnit, locale: locale)
        let unit = setting.unit(glucoseUnit: glucoseUnit, language: language)
        return "\(title(in: language)): \(values.current) → \(values.proposed) \(unit)"
    }

    /// Whether the proposal can be shown: two times of day in order and two values above zero.
    var isValid: Bool {
        guard let start = Self.minutes(from), let end = Self.minutes(to), start < end, start < 24 * 60 else { return false }
        return current.isFinite && proposed.isFinite && current > 0 && proposed > 0
    }

    /// "HH:MM" as minutes from midnight, "24:00" included; nil for anything else.
    static func minutes(_ clock: String) -> Int? {
        let characters = Array(clock.utf8)
        guard characters.count == 5, characters[2] == UInt8(ascii: ":") else { return nil }
        let digits = [characters[0], characters[1], characters[3], characters[4]].map { Int($0) - 48 }
        guard digits.allSatisfy({ (0...9).contains($0) }) else { return nil }
        let hour = digits[0] * 10 + digits[1]
        let minute = digits[2] * 10 + digits[3]
        guard minute < 60, hour < 24 || (hour == 24 && minute == 0) else { return nil }
        return hour * 60 + minute
    }

    private static func fixed(_ value: Double, _ decimals: Int) -> String {
        String(format: "%.\(decimals)f", value)
    }

    private static func isExact(_ value: Double, _ decimals: Int) -> Bool {
        let scale = pow(10, Double(decimals))
        return abs((value * scale).rounded() / scale - value) < 1e-9
    }
}

/// A review as the relay answers it (`LiveReview` in the contract). The phone keeps the newest one
/// in the same shape; the relay keeps none.
public struct LiveReview: Codable, Equatable, Sendable {
    public static let maxProposals = 3

    public var madeAt: Date
    /// The days the review looked at.
    public var days: Int
    /// Share of that time with readings, in percent.
    public var coveragePct: Int
    /// The unit the texts' glucose figures and the correction factor are in.
    public var glucoseUnit: GlucoseUnit
    /// What the numbers show.
    public var observations: [String]
    public var proposals: [ReviewProposal]
    /// Proposals the model made that the relay's checks refused.
    public var droppedProposals: Int
    /// Other things to look at, not about settings.
    public var other: [String]
    /// Why there is no proposal, when there is none and the model said why.
    public var noProposalReason: String?

    public init(
        madeAt: Date, days: Int, coveragePct: Int, glucoseUnit: GlucoseUnit, observations: [String],
        proposals: [ReviewProposal], droppedProposals: Int, other: [String], noProposalReason: String?
    ) {
        self.madeAt = madeAt
        self.days = days
        self.coveragePct = coveragePct
        self.glucoseUnit = glucoseUnit
        self.observations = observations
        self.proposals = proposals
        self.droppedProposals = droppedProposals
        self.other = other
        self.noProposalReason = noProposalReason
    }

    private enum CodingKeys: String, CodingKey {
        case madeAt, days, coveragePct, glucoseUnit, observations, proposals, droppedProposals, other, noProposalReason
    }

    /// Strict, unlike the settings: a review that is not exactly what the contract says (a setting
    /// this build does not know, a fourth proposal, a time that is no time) is not shown in part.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let stamp = try container.decode(String.self, forKey: .madeAt)
        guard let madeAt = Self.date(stamp) else {
            throw DecodingError.dataCorruptedError(forKey: .madeAt, in: container, debugDescription: "not an ISO-8601 time")
        }
        self.madeAt = madeAt
        days = try container.decode(Int.self, forKey: .days)
        coveragePct = try container.decode(Int.self, forKey: .coveragePct)
        glucoseUnit = try container.decode(GlucoseUnit.self, forKey: .glucoseUnit)
        observations = try container.decode([String].self, forKey: .observations)
        proposals = try container.decode([ReviewProposal].self, forKey: .proposals)
        droppedProposals = try container.decode(Int.self, forKey: .droppedProposals)
        other = try container.decode([String].self, forKey: .other)
        noProposalReason = try container.decodeIfPresent(String.self, forKey: .noProposalReason)
        guard days > 0, (0...100).contains(coveragePct), droppedProposals >= 0,
              proposals.count <= Self.maxProposals, proposals.allSatisfy(\.isValid)
        else {
            throw DecodingError.dataCorruptedError(forKey: .proposals, in: container, debugDescription: "outside the contract")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(Self.stamp(madeAt), forKey: .madeAt)
        try container.encode(days, forKey: .days)
        try container.encode(coveragePct, forKey: .coveragePct)
        try container.encode(glucoseUnit, forKey: .glucoseUnit)
        try container.encode(observations, forKey: .observations)
        try container.encode(proposals, forKey: .proposals)
        try container.encode(droppedProposals, forKey: .droppedProposals)
        try container.encode(other, forKey: .other)
        try container.encode(noProposalReason, forKey: .noProposalReason)
    }

    /// The reason there is no proposal, when the review has none and gives one; nil otherwise,
    /// also for a reason that is only blanks.
    public var shownNoProposalReason: String? {
        guard proposals.isEmpty, let reason = noProposalReason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty
        else { return nil }
        return reason
    }

    /// The relay's answer, or nil when it is not a review.
    public static func decode(_ data: Data?) -> LiveReview? {
        guard let data else { return nil }
        return try? JSONDecoder().decode(LiveReview.self, from: data)
    }

    public func encoded() -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(self)) ?? Data()
    }

    /// "2026-12-14T09:30:00.123Z" and "2026-12-14T09:30:00Z" alike.
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }

    static func stamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

/// Why the relay did not answer a review, as the contract spells it (`LiveReviewErrorCode`).
public enum ReviewErrorCode: String, Sendable, CaseIterable {
    case validation
    case badDeviceSecret = "bad-device-secret"
    /// The review is not open to this Nightscout site.
    case notAllowed = "not-allowed"
    /// The review is not set up on the relay.
    case off
    /// Fewer than 14 days, or too many gaps.
    case tooLittleData = "too-little-data"
    /// The site has no pump profile to read.
    case noProfile = "no-profile"
    case nightscoutRefused = "nightscout-refused"
    case nightscoutUnreachable = "nightscout-unreachable"
    case rateLimited = "rate-limited"
    /// The day's reviews are used.
    case capReached = "cap-reached"
    /// The model's answer did not pass the relay's checks.
    case aiRejected = "ai-rejected"
    case aiUnavailable = "ai-unavailable"

    /// What a status means when its body names no code this build knows: the relay's own answer
    /// for that status where there is one, nil for a failing relay.
    static func fallback(status: Int) -> ReviewErrorCode? {
        switch status {
        case 400: return .validation
        case 401: return .badDeviceSecret
        case 403: return .notAllowed
        // A relay from before the review has no such address.
        case 404: return .off
        case 409: return .tooLittleData
        case 422: return .nightscoutUnreachable
        case 429: return .rateLimited
        default: return nil
        }
    }
}

/// What went wrong asking for a review. Never carries the address, a token or a value.
public enum ReviewError: Error, Equatable, Sendable {
    /// No connection, or no answer in time.
    case unreachable
    /// The relay said no, and why.
    case refused(ReviewErrorCode)
    case status(Int)
    /// An answer that is not a review.
    case badResponse
}

extension RelayClient {
    /// The relay's longest: reading 14 days and asking the model, twice at most, has to fit in the
    /// 230 seconds Azure gives an HTTP function. With the records in the input one answer has taken
    /// a minute and a half.
    public static let reviewTimeout: TimeInterval = 235

    /// Asks for a review of the site this phone is registered for. `timezone` is the phone's IANA
    /// zone (`TimeZone.current.identifier`): the day's blocks are counted in it. `records` says the
    /// user of this phone has agreed that the 14 days' readings and pump records themselves go to
    /// the AI service; without it the relay sends the model computed figures only. Nothing else is
    /// sent but the subscription id; the relay reads the site with the credential it holds.
    public func review(credentials: RelayCredentials, timezone: String, records: Bool) async throws -> LiveReview {
        let body: Data
        let status: Int
        do {
            (body, status) = try await transport.send(reviewRequest(credentials: credentials, timezone: timezone, records: records))
        } catch {
            throw ReviewError.unreachable
        }
        guard (200..<300).contains(status) else {
            let named = (try? JSONDecoder().decode(ReviewErrorAnswer.self, from: body)).flatMap { ReviewErrorCode(rawValue: $0.error) }
            if let code = named ?? ReviewErrorCode.fallback(status: status) { throw ReviewError.refused(code) }
            throw ReviewError.status(status)
        }
        guard let review = LiveReview.decode(body) else { throw ReviewError.badResponse }
        return review
    }

    // Internal so tests can check exactly what is sent.
    func reviewRequest(credentials: RelayCredentials, timezone: String, records: Bool) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent("live/review"))
        request.httpMethod = "POST"
        request.timeoutInterval = Self.reviewTimeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(credentials.deviceSecret, forHTTPHeaderField: "x-device-secret")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        request.httpBody = try? encoder.encode(ReviewBody(subscriptionId: credentials.subscriptionId, timezone: timezone, records: records))
        return request
    }

    private struct ReviewBody: Encodable {
        let subscriptionId: String
        let timezone: String
        let records: Bool
    }

    private struct ReviewErrorAnswer: Decodable {
        var error: String
    }
}
