import Foundation

/// The rising-fast and falling-fast reminders (owner, 2026-12-03): a notification from the relay
/// when the site's arrow is a single or a double one, the arrow the app and the Live Activity draw.
/// Each is turned on by itself and has its own level: rising fast counts only above its level,
/// falling fast only below its own. The phone only keeps the choice and sends it with its
/// registration; the relay decides and sends (`poller/src/live/alerts.ts`, `decideTrend`).
public enum TrendReminder: String, CaseIterable, Sendable {
    case risingFast
    case fallingFast

    /// 8.0 mmol/L for rising fast and 6.0 mmol/L for falling fast (owner, 2026-12-03), until the user picks.
    public var defaultMgdl: Int {
        switch self {
        case .risingFast: return 144
        case .fallingFast: return 108
        }
    }

    /// The bounds a level may take: the same as a colour threshold's.
    public static let levelRange = GlucoseThresholds.minMgdl...GlucoseThresholds.maxMgdl

    static func clamp(_ mgdl: Int) -> Int {
        min(max(mgdl, levelRange.lowerBound), levelRange.upperBound)
    }
}

extension FollowSettings {
    public func isOn(_ reminder: TrendReminder) -> Bool {
        switch reminder {
        case .risingFast: return risingFastOn
        case .fallingFast: return fallingFastOn
        }
    }

    public mutating func setOn(_ on: Bool, for reminder: TrendReminder) {
        switch reminder {
        case .risingFast: risingFastOn = on
        case .fallingFast: fallingFastOn = on
        }
    }

    /// On, and reminders as a whole are on (`remindersOn`): the relay sends this one.
    public func isActive(_ reminder: TrendReminder) -> Bool {
        remindersOn && isOn(reminder)
    }

    /// The level a reminder applies from, in mg/dL, whether or not it is on.
    public func level(of reminder: TrendReminder) -> Int {
        switch reminder {
        case .risingFast: return risingFastMgdl
        case .fallingFast: return fallingFastMgdl
        }
    }

    /// One stepper step in the shown unit, like a colour threshold: 0.1 mmol/L or 1 mg/dL.
    public mutating func stepLevel(of reminder: TrendReminder, by steps: Int) {
        setLevel(Glucose.stepped(level(of: reminder), by: steps, unit: unit, in: TrendReminder.levelRange), of: reminder)
    }

    /// A level typed in: that value, kept inside the bounds.
    public mutating func setLevel(_ mgdl: Int, of reminder: TrendReminder) {
        let next = TrendReminder.clamp(mgdl)
        switch reminder {
        case .risingFast: risingFastMgdl = next
        case .fallingFast: fallingFastMgdl = next
        }
    }

    /// What the relay gets: the level while the reminder is sent, nothing while it is off or
    /// reminders as a whole are.
    public func relayLevel(of reminder: TrendReminder) -> Int? {
        isActive(reminder) ? level(of: reminder) : nil
    }

    /// Any reminder the relay sends is on, so it needs the app's device token.
    public var wantsRelayReminders: Bool {
        alertsOn || isActive(.risingFast) || isActive(.fallingFast)
    }
}

extension Glucose {
    /// `mgdl` moved by `steps` in the shown unit (0.1 mmol/L or 1 mg/dL), kept inside `range`. In
    /// mmol/L it steps from the value as shown, so 4.4 goes to 4.5 and never sticks on a rounding edge.
    public static func stepped(_ mgdl: Int, by steps: Int, unit: GlucoseUnit, in range: ClosedRange<Int>) -> Int {
        let target: Int
        switch unit {
        case .mgdL:
            target = mgdl + steps
        case .mmolL:
            target = toMgdl(((toMmolL(mgdl) * 10).rounded() + Double(steps)) / 10)
        }
        return min(max(target, range.lowerBound), range.upperBound)
    }
}
