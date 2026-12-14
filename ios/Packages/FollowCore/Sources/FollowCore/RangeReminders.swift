import Foundation

/// The low and the high reminder (plan §1): a notification from the relay when a reading goes
/// below the low or above the high colour threshold. Each has its own switch (owner, 2026-12-14),
/// so a phone can be reminded of lows alone, or of highs alone. The phone only keeps the choice
/// and sends it with its registration; the relay decides and sends (`poller/src/live/alerts.ts`,
/// `decideAlert`). With either one on, the relay also says when no new readings have come.
public enum RangeReminder: String, CaseIterable, Sendable {
    case low
    case high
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

    /// The low or the high reminder is on: what the relay's `alertsOn` means, and what turns on
    /// its reminder for no new readings.
    public var alertsOn: Bool {
        lowAlertsOn || highAlertsOn
    }
}
