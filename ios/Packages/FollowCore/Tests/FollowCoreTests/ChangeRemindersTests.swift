import XCTest
@testable import FollowCore

final class ChangeRemindersTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let day: TimeInterval = 86_400

    private var on: FollowSettings {
        var settings = FollowSettings.defaults
        settings.changeRemindersOn = true
        return settings
    }

    private func ago(_ interval: TimeInterval) -> Date { now.addingTimeInterval(-interval) }

    func testOffByDefaultAndKeptWhenSaved() {
        XCTAssertFalse(FollowSettings.defaults.changeRemindersOn)
        XCTAssertFalse(FollowSettings.load(Data(#"{"alertsOn":true}"#.utf8)).changeRemindersOn)
        XCTAssertTrue(FollowSettings.load(on.encoded()).changeRemindersOn)
    }

    func testNothingIsPlannedOrCurrentWhileRemindersAsAWholeAreOff() {
        var settings = on
        settings.remindersOn = false
        let changes = PumpChanges(cartridgeAt: ago(2 * day), cannulaAt: ago(5 * day), sensorAt: ago(4 * day))
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: settings, snoozes: [:], now: now), [])
        XCTAssertEqual(ChangeReminders.current(changes: changes, settings: settings, snoozes: [:], now: now), [])
        XCTAssertTrue(settings.changeRemindersOn, "its own switch is where it was")
        settings.remindersOn = true
        XCTAssertFalse(ChangeReminders.plan(changes: changes, settings: settings, snoozes: [:], now: now).isEmpty)
    }

    func testTheFourSnoozeChoices() {
        XCTAssertEqual(ChangeSnoozeChoice.allCases.map(\.interval), [600, 1800, 7200, 86_400])
    }

    func testAPartNotYetDueWaitsForItsDueTime() {
        let changes = PumpChanges(cartridgeAt: ago(2 * day), cannulaAt: ago(1 * day), sensorAt: ago(4 * day))
        let plan = ChangeReminders.plan(changes: changes, settings: on, snoozes: [:], now: now)
        XCTAssertEqual(plan, [
            ChangeReminder(part: .cartridge, lastAt: ago(2 * day), fireAt: now.addingTimeInterval(1 * day)),
            ChangeReminder(part: .cannula, lastAt: ago(1 * day), fireAt: now.addingTimeInterval(2 * day)),
            // The sensor's reminder comes when its ten days are over; it works twelve hours more.
            ChangeReminder(
                part: .sensor, lastAt: ago(4 * day), fireAt: now.addingTimeInterval(6 * day),
                worksUntil: now.addingTimeInterval(6 * day + 12 * 3600)
            ),
        ])
        XCTAssertEqual(ChangeReminders.current(changes: changes, settings: on, snoozes: [:], now: now), [])
    }

    func testASensorWithoutAGracePeriodIsRemindedLikeTheOtherParts() {
        var settings = on
        settings.setSensorGraceHours(0)
        let changes = PumpChanges(sensorAt: ago(4 * day))
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: settings, snoozes: [:], now: now), [
            ChangeReminder(part: .sensor, lastAt: ago(4 * day), fireAt: now.addingTimeInterval(6 * day)),
        ])
    }

    func testASnoozedSensorSaysHowLongItWorksOnlyWhileItsGraceRuns() {
        // Expired an hour ago: eleven hours of grace left.
        let lastAt = ago(10 * day + 3600)
        let changes = PumpChanges(sensorAt: lastAt)
        let endsAt = now.addingTimeInterval(11 * 3600)
        let soon = [PumpPart.sensor: ChangeSnooze(lastAt: lastAt, until: now.addingTimeInterval(2 * 3600))]
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: on, snoozes: soon, now: now), [
            ChangeReminder(part: .sensor, lastAt: lastAt, fireAt: now.addingTimeInterval(2 * 3600), worksUntil: endsAt),
        ])
        // Put off past the end of the grace: the reminder no longer says it works.
        let late = [PumpPart.sensor: ChangeSnooze(lastAt: lastAt, until: now.addingTimeInterval(day))]
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: on, snoozes: late, now: now), [
            ChangeReminder(part: .sensor, lastAt: lastAt, fireAt: now.addingTimeInterval(day)),
        ])
        XCTAssertNil(ChangeReminders.worksUntil(.cannula, lastAt: ago(day), settings: on, at: now))
    }

    func testNothingWaitsWhenRemindersAreOff() {
        let changes = PumpChanges(cartridgeAt: ago(2 * day), cannulaAt: ago(4 * day))
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: .defaults, snoozes: [:], now: now), [])
        XCTAssertEqual(ChangeReminders.current(changes: changes, settings: .defaults, snoozes: [:], now: now), [])
    }

    func testAPartAlreadyDueHasHadItsReminder() {
        let changes = PumpChanges(cartridgeAt: ago(3 * day + 3600))
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: on, snoozes: [:], now: now), [])
        XCTAssertEqual(ChangeReminders.current(changes: changes, settings: on, snoozes: [:], now: now), [.cartridge])
    }

    func testAPartThePumpNeverSentGetsNone() {
        XCTAssertEqual(ChangeReminders.plan(changes: PumpChanges(), settings: on, snoozes: [:], now: now), [])
    }

    func testASnoozedPartComesBackWhenTheSnoozeEnds() {
        let lastAt = ago(3 * day + 3600)
        let changes = PumpChanges(cannulaAt: lastAt)
        for choice in ChangeSnoozeChoice.allCases {
            let until = now.addingTimeInterval(choice.interval)
            let snoozes = [PumpPart.cannula: ChangeSnooze(lastAt: lastAt, until: until)]
            XCTAssertEqual(
                ChangeReminders.plan(changes: changes, settings: on, snoozes: snoozes, now: now),
                [ChangeReminder(part: .cannula, lastAt: lastAt, fireAt: until)]
            )
            // Put off: the reminder already on the lock screen goes.
            XCTAssertEqual(ChangeReminders.current(changes: changes, settings: on, snoozes: snoozes, now: now), [])
        }
    }

    func testASnoozeThatIsOverCountsForNothing() {
        let lastAt = ago(3 * day + 3600)
        let changes = PumpChanges(cannulaAt: lastAt)
        let snoozes = [PumpPart.cannula: ChangeSnooze(lastAt: lastAt, until: ago(60))]
        XCTAssertEqual(ChangeReminders.plan(changes: changes, settings: on, snoozes: snoozes, now: now), [])
        XCTAssertEqual(ChangeReminders.current(changes: changes, settings: on, snoozes: snoozes, now: now), [.cannula])
    }

    func testAChangeAfterTheSnoozeStartsOverFromTheNewChange() {
        let snoozes = [PumpPart.cartridge: ChangeSnooze(lastAt: ago(3 * day + 3600), until: now.addingTimeInterval(7200))]
        let changed = PumpChanges(cartridgeAt: ago(600))
        XCTAssertEqual(
            ChangeReminders.plan(changes: changed, settings: on, snoozes: snoozes, now: now),
            [ChangeReminder(part: .cartridge, lastAt: ago(600), fireAt: ago(600).addingTimeInterval(3 * day))]
        )
        XCTAssertEqual(ChangeReminders.kept(snoozes, changes: changed), [:])
        XCTAssertEqual(ChangeReminders.kept(snoozes, changes: PumpChanges(cartridgeAt: ago(3 * day + 3600))), snoozes)
        XCTAssertEqual(ChangeReminders.kept(snoozes, changes: PumpChanges()), [:])
    }

    func testASnoozeReachingPastALaterDueTimeWins() {
        // Snoozed for a day while due; then the part is set to last a day longer, due in 23 hours.
        let lastAt = ago(3 * day + 3600)
        var settings = on
        settings.setDays(4, for: .sensor)
        let until = now.addingTimeInterval(day)
        let plan = ChangeReminders.plan(
            changes: PumpChanges(sensorAt: lastAt), settings: settings,
            snoozes: [.sensor: ChangeSnooze(lastAt: lastAt, until: until)], now: now
        )
        // The snooze ends an hour past the new due time, inside the sensor's twelve hours of grace.
        XCTAssertEqual(plan, [
            ChangeReminder(part: .sensor, lastAt: lastAt, fireAt: until, worksUntil: lastAt.addingTimeInterval(4 * day + 12 * 3600)),
        ])
    }

    func testSnoozesSurviveBeingSaved() throws {
        let snoozes = [PumpPart.cannula.rawValue: ChangeSnooze(lastAt: ago(day), until: now.addingTimeInterval(600))]
        let data = try JSONEncoder().encode(snoozes)
        XCTAssertEqual(try JSONDecoder().decode([String: ChangeSnooze].self, from: data), snoozes)
    }
}
