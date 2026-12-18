import Foundation

/// The low and the high reminder (plan §1): a notification from the relay when a reading goes
/// below the low level or above the high one. Each has its own switch (owner, 2026-12-14), so a
/// phone can be reminded of lows alone, or of highs alone, and its own level (owner, 2026-12-18):
/// the levels are the reminders' own and do not follow the colours. The phone only keeps the
/// choice and sends it with its registration; the relay decides and sends
/// (`poller/src/live/alerts.ts`, `decideAlert`). With either one on, the relay also says when no
/// new readings have come.
public enum RangeReminder: String, CaseIterable, Sendable {
    case low
    case high

    /// 4.4 and 10.0 mmol/L until the user picks: Nightscout's own target edges, where the colours
    /// start too.
    public var defaultMgdl: Int {
        switch self {
        case .low: return GlucoseThresholds.nightscoutDefaults.lowMgdl
        case .high: return GlucoseThresholds.nightscoutDefaults.highMgdl
        }
    }

    /// Both levels inside a colour threshold's bounds with the low one under the high one, or the
    /// defaults when a stored pair is not (a damaged copy).
    static func levels(low: Int, high: Int) -> (low: Int, high: Int) {
        let bounds = GlucoseThresholds.minMgdl...GlucoseThresholds.maxMgdl
        guard bounds.contains(low), bounds.contains(high), low < high else {
            return (RangeReminder.low.defaultMgdl, RangeReminder.high.defaultMgdl)
        }
        return (low, high)
    }
}

extension FollowSettings {
    public func isOn(_ reminder: RangeReminder) -> Bool {
        switch reminder {
        case .low: return lowAlertsOn
        case .high: return highAlertsOn
        }
    }

    public mutating func setOn(_ on: Bool, for reminder: RangeReminder) {
        switch reminder {
        case .low: lowAlertsOn = on
        case .high: highAlertsOn = on
        }
    }

    /// On, and reminders as a whole are on (`remindersOn`): the relay sends this one.
    public func isActive(_ reminder: RangeReminder) -> Bool {
        remindersOn && isOn(reminder)
    }

    /// The level a reminder applies from, in mg/dL, whether or not it is on.
    public func level(of reminder: RangeReminder) -> Int {
        switch reminder {
        case .low: return lowAlertMgdl
        case .high: return highAlertMgdl
        }
    }

    /// The levels one reminder may take, in mg/dL: the low one stays under the high one.
    public func allowedLevels(for reminder: RangeReminder) -> ClosedRange<Int> {
        switch reminder {
        case .low: return GlucoseThresholds.minMgdl...(highAlertMgdl - 1)
        case .high: return (lowAlertMgdl + 1)...GlucoseThresholds.maxMgdl
        }
    }

    /// A level typed in: that value, kept on its side of the other reminder's level.
    public mutating func setLevel(_ mgdl: Int, of reminder: RangeReminder) {
        let range = allowedLevels(for: reminder)
        let next = min(max(mgdl, range.lowerBound), range.upperBound)
        switch reminder {
        case .low: lowAlertMgdl = next
        case .high: highAlertMgdl = next
        }
    }

    /// One stepper step in the shown unit, like a colour threshold: 0.1 mmol/L or 1 mg/dL.
    public mutating func stepLevel(of reminder: RangeReminder, by steps: Int) {
        setLevel(Glucose.stepped(level(of: reminder), by: steps, unit: unit, in: allowedLevels(for: reminder)), of: reminder)
    }

    /// What the relay gets as `thresholds`. It acts on the low and the high one only, for these
    /// two reminders, so both of its urgent values repeat them: the colours are drawn on the phone
    /// and never leave it.
    public var relayThresholds: GlucoseThresholds {
        GlucoseThresholds(urgentLowMgdl: lowAlertMgdl, lowMgdl: lowAlertMgdl, highMgdl: highAlertMgdl, urgentHighMgdl: highAlertMgdl)
    }

    /// The low or the high reminder is sent: what the relay's `alertsOn` means, and what turns on
    /// its reminder for no new readings.
    public var alertsOn: Bool {
        isActive(.low) || isActive(.high)
    }
}
