import Foundation

/// The user's choices, kept as JSON in the app group. Anything missing or unreadable falls back to
/// its default, so an older or damaged copy never stops the app from starting.
public struct FollowSettings: Codable, Equatable, Sendable {
    /// mmol/L unless the user picks mg/dL.
    public var unit: GlucoseUnit
    /// On by default after onboarding (plan §3). On means one is always showing: the app starts one
    /// at launch and on every return to the foreground when none is running.
    public var liveActivityOn: Bool
    /// The low and the high reminder (`RangeReminder`), each with its own switch: off until the
    /// user turns it on and allows notifications.
    public var lowAlertsOn: Bool
    public var highAlertsOn: Bool
    /// The level each of the two applies from, in mg/dL: their own, apart from the colours.
    public var lowAlertMgdl: Int
    public var highAlertMgdl: Int
    /// The one switch over every reminder (owner, 2026-12-18): low, high, rising fast, falling
    /// fast and the change reminders. Off, none of them is sent or scheduled, and each keeps its
    /// own switch and level for when this is on again. On unless the user turns it off.
    public var remindersOn: Bool
    public var curveWindow: CurveWindow
    /// How many days the reservoir and the site last before the countdown says they are due.
    public var cartridgeDays: Int
    public var cannulaDays: Int
    public var sensorDays: Int
    /// The hours the sensor keeps working after its days are over (a Dexcom G7: twelve); 0 for none.
    public var sensorGraceHours: Int
    /// A notification when a part is due. Off until the user turns it on and allows notifications.
    public var changeRemindersOn: Bool
    /// The rising-fast and falling-fast reminders (`TrendReminder`): each off until the user turns
    /// it on, each with the level it applies from, in mg/dL.
    public var risingFastOn: Bool
    public var risingFastMgdl: Int
    public var fallingFastOn: Bool
    public var fallingFastMgdl: Int

    public static let defaults = FollowSettings(unit: .mmolL, liveActivityOn: true, alertsOn: false, curveWindow: .sixHours)

    /// `alertsOn` turns the low and the high reminder on or off together.
    public init(
        unit: GlucoseUnit, liveActivityOn: Bool, alertsOn: Bool, curveWindow: CurveWindow,
        cartridgeDays: Int = PumpCountdown.defaultDays, cannulaDays: Int = PumpCountdown.defaultDays,
        sensorDays: Int = PumpCountdown.defaultSensorDays, changeRemindersOn: Bool = false,
        sensorGraceHours: Int = PumpCountdown.defaultSensorGraceHours,
        risingFastOn: Bool = false, risingFastMgdl: Int = TrendReminder.risingFast.defaultMgdl,
        fallingFastOn: Bool = false, fallingFastMgdl: Int = TrendReminder.fallingFast.defaultMgdl,
        lowAlertMgdl: Int = RangeReminder.low.defaultMgdl, highAlertMgdl: Int = RangeReminder.high.defaultMgdl,
        remindersOn: Bool = true
    ) {
        self.unit = unit
        self.liveActivityOn = liveActivityOn
        self.lowAlertsOn = alertsOn
        self.highAlertsOn = alertsOn
        (self.lowAlertMgdl, self.highAlertMgdl) = RangeReminder.levels(low: lowAlertMgdl, high: highAlertMgdl)
        self.remindersOn = remindersOn
        self.curveWindow = curveWindow
        self.cartridgeDays = Self.clampDays(cartridgeDays)
        self.cannulaDays = Self.clampDays(cannulaDays)
        self.sensorDays = Self.clampDays(sensorDays)
        self.sensorGraceHours = Self.clampGrace(sensorGraceHours)
        self.changeRemindersOn = changeRemindersOn
        self.risingFastOn = risingFastOn
        self.risingFastMgdl = TrendReminder.clamp(risingFastMgdl)
        self.fallingFastOn = fallingFastOn
        self.fallingFastMgdl = TrendReminder.clamp(fallingFastMgdl)
    }

    /// The change reminders are on, and reminders as a whole are (`remindersOn`): the phone
    /// schedules them.
    public var changeRemindersActive: Bool {
        remindersOn && changeRemindersOn
    }

    /// The grace period of one part: the sensor's, and none for the reservoir and the site.
    public func graceHours(for part: PumpPart) -> Int {
        part == .sensor ? sensorGraceHours : 0
    }

    /// When a part is due and, with a grace period, when it stops working.
    public func times(for part: PumpPart, lastAt: Date?) -> (dueAt: Date?, endsAt: Date?) {
        let dueAt = PumpCountdown.dueAt(lastAt: lastAt, days: days(for: part))
        return (dueAt, PumpCountdown.endsAt(dueAt: dueAt, graceHours: graceHours(for: part)))
    }

    public mutating func setSensorGraceHours(_ hours: Int) {
        sensorGraceHours = Self.clampGrace(hours)
    }

    static func clampGrace(_ hours: Int) -> Int {
        min(max(hours, PumpCountdown.graceRange.lowerBound), PumpCountdown.graceRange.upperBound)
    }

    /// The interval for one part.
    public func days(for part: PumpPart) -> Int {
        switch part {
        case .cartridge: return cartridgeDays
        case .cannula: return cannulaDays
        case .sensor: return sensorDays
        }
    }

    public mutating func setDays(_ days: Int, for part: PumpPart) {
        switch part {
        case .cartridge: cartridgeDays = Self.clampDays(days)
        case .cannula: cannulaDays = Self.clampDays(days)
        case .sensor: sensorDays = Self.clampDays(days)
        }
    }

    static func clampDays(_ days: Int) -> Int {
        min(max(days, PumpCountdown.dayChoices.lowerBound), PumpCountdown.dayChoices.upperBound)
    }

    /// A copy saved by an earlier build may still hold `autoStartLiveActivity`; it is ignored.
    private enum CodingKeys: String, CodingKey {
        case unit, liveActivityOn, lowAlertsOn, highAlertsOn, curveWindow, cartridgeDays, cannulaDays, sensorDays, sensorGraceHours, changeRemindersOn
        case risingFastOn, risingFastMgdl, fallingFastOn, fallingFastMgdl
        case lowAlertMgdl, highAlertMgdl, remindersOn
    }

    /// The decoder's `userInfo` key for the colour thresholds in force (`load`).
    private static let earlierLevelsKey = CodingUserInfoKey(rawValue: "earlierLevels")!

    /// What a build with one switch for the low and the high reminder saved.
    private enum EarlierKeys: String, CodingKey {
        case alertsOn
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let fallback = Self.defaults
        unit = (try? container.decodeIfPresent(GlucoseUnit.self, forKey: .unit)) ?? fallback.unit
        liveActivityOn = (try? container.decodeIfPresent(Bool.self, forKey: .liveActivityOn)) ?? fallback.liveActivityOn
        // A copy from a build with the one switch: each reminder starts where that switch was.
        let both = (try? decoder.container(keyedBy: EarlierKeys.self).decodeIfPresent(Bool.self, forKey: .alertsOn)) ?? fallback.alertsOn
        lowAlertsOn = (try? container.decodeIfPresent(Bool.self, forKey: .lowAlertsOn)) ?? both
        highAlertsOn = (try? container.decodeIfPresent(Bool.self, forKey: .highAlertsOn)) ?? both
        // A copy from a build where the two followed the colours: each level starts at the colour
        // threshold it followed, so updating the app moves no reminder.
        let earlier = decoder.userInfo[Self.earlierLevelsKey] as? GlucoseThresholds
        let low = (try? container.decodeIfPresent(Int.self, forKey: .lowAlertMgdl)) ?? earlier?.lowMgdl ?? fallback.lowAlertMgdl
        let high = (try? container.decodeIfPresent(Int.self, forKey: .highAlertMgdl)) ?? earlier?.highMgdl ?? fallback.highAlertMgdl
        (lowAlertMgdl, highAlertMgdl) = RangeReminder.levels(low: low, high: high)
        remindersOn = (try? container.decodeIfPresent(Bool.self, forKey: .remindersOn)) ?? fallback.remindersOn
        curveWindow = (try? container.decodeIfPresent(CurveWindow.self, forKey: .curveWindow)) ?? fallback.curveWindow
        cartridgeDays = Self.clampDays((try? container.decodeIfPresent(Int.self, forKey: .cartridgeDays)) ?? fallback.cartridgeDays)
        cannulaDays = Self.clampDays((try? container.decodeIfPresent(Int.self, forKey: .cannulaDays)) ?? fallback.cannulaDays)
        sensorDays = Self.clampDays((try? container.decodeIfPresent(Int.self, forKey: .sensorDays)) ?? fallback.sensorDays)
        sensorGraceHours = Self.clampGrace((try? container.decodeIfPresent(Int.self, forKey: .sensorGraceHours)) ?? fallback.sensorGraceHours)
        changeRemindersOn = (try? container.decodeIfPresent(Bool.self, forKey: .changeRemindersOn)) ?? fallback.changeRemindersOn
        risingFastOn = (try? container.decodeIfPresent(Bool.self, forKey: .risingFastOn)) ?? fallback.risingFastOn
        risingFastMgdl = TrendReminder.clamp((try? container.decodeIfPresent(Int.self, forKey: .risingFastMgdl)) ?? fallback.risingFastMgdl)
        fallingFastOn = (try? container.decodeIfPresent(Bool.self, forKey: .fallingFastOn)) ?? fallback.fallingFastOn
        fallingFastMgdl = TrendReminder.clamp((try? container.decodeIfPresent(Int.self, forKey: .fallingFastMgdl)) ?? fallback.fallingFastMgdl)
    }

    /// The stored copy, or the defaults when there is none or it cannot be read. `earlierLevels`
    /// are the colour thresholds in force: a copy saved before the low and the high reminder had
    /// levels of their own gets its two from them.
    public static func load(_ data: Data?, earlierLevels: GlucoseThresholds? = nil) -> FollowSettings {
        guard let data else { return defaults }
        let decoder = JSONDecoder()
        if let earlierLevels { decoder.userInfo[earlierLevelsKey] = earlierLevels }
        return (try? decoder.decode(FollowSettings.self, from: data)) ?? defaults
    }

    public func encoded() -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(self)) ?? Data()
    }
}
