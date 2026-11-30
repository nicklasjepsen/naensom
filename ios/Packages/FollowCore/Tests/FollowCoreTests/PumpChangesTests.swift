import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import FollowCore

/// Answers each request by its `find[eventType]`, and records every request.
final class ChangesTransport: HTTPTransport, @unchecked Sendable {
    let bodies: [String: String]
    let status: Int
    private(set) var requests: [URLRequest] = []

    init(bodies: [String: String], status: Int = 200) {
        self.bodies = bodies
        self.status = status
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        requests.append(request)
        let type = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "find[eventType]" }?.value ?? ""
        return (Data((bodies[type] ?? "[]").utf8), status)
    }
}

final class PumpChangesTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_794_657_600) // 2026-11-14T12:00:00Z

    /// What tconnectsync writes for one change: three Site Change fills a few minutes apart.
    let tconnect = #"""
    [
      {"eventType":"Site Change","created_at":"2026-11-12T09:02:00.000Z","notes":"Tubing Filled (12u primed)","pump_event_id":"903"},
      {"eventType":"Site Change","created_at":"2026-11-12T09:05:00.000Z","notes":"Cannula Filled (0.3u primed)","pump_event_id":"904"},
      {"eventType":"Site Change","created_at":"2026-11-12T09:00:00.000Z","notes":"Cartridge Filled (200u filled)","pump_event_id":"902"},
      {"eventType":"Site Change","created_at":"2026-11-10T08:00:00.000Z","notes":"Cartridge Filled (180u filled)","pump_event_id":"801"},
      {"eventType":"Site Change","created_at":"not a time","notes":"Cannula Filled"}
    ]
    """#

    func testReadsTconnectsyncFillsAsReservoirAndSite() async throws {
        let transport = ChangesTransport(bodies: ["Site Change": tconnect])
        let changes = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
        let iso = ISO8601DateFormatter()
        XCTAssertEqual(changes.cartridgeAt, iso.date(from: "2026-11-12T09:00:00Z"))
        XCTAssertEqual(changes.cannulaAt, iso.date(from: "2026-11-12T09:05:00Z"))
    }

    func testAsksOnlyForTheTwoChangeTypesWithGetAndTheTokenInTheHeader() async throws {
        let transport = ChangesTransport(bodies: [:])
        _ = try await NightscoutClient(transport: transport).pumpChanges(site: "https://ns.example.org", token: "secret", now: now)
        XCTAssertEqual(transport.requests.count, 4)
        for request in transport.requests {
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/v1/treatments.json")
            XCTAssertEqual(request.value(forHTTPHeaderField: "api-secret"), "secret")
            XCTAssertFalse(request.url!.absoluteString.contains("secret"))
        }
        let types = transport.requests.compactMap {
            URLComponents(url: $0.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "find[eventType]" }?.value
        }
        XCTAssertEqual(types, ["Site Change", "Insulin Change", "Sensor Start", "Sensor Change"])
    }

    func testReadsCareportalEntries() throws {
        let site = try NightscoutClient.parseChanges(Data(#"[{"eventType":"Site Change","created_at":"2026-11-13T20:00:00Z"}]"#.utf8), eventType: "Site Change")
        XCTAssertEqual(site.map(\.0), [.cannula])
        let insulin = try NightscoutClient.parseChanges(Data(#"[{"eventType":"Insulin Change","created_at":"2026-11-13T20:10:00Z"}]"#.utf8), eventType: "Insulin Change")
        XCTAssertEqual(insulin.map(\.0), [.cartridge])
    }

    func testReadsSensorStartsAsTheSensor() async throws {
        let transport = ChangesTransport(bodies: [
            "Sensor Start": #"[{"eventType":"Sensor Start","created_at":"2026-11-08T07:30:00.000Z","notes":"CGM Session Joined","pump_event_id":"700"}]"#,
            "Sensor Change": #"[{"eventType":"Sensor Change","created_at":"2026-11-05T07:30:00Z"}]"#,
        ])
        let changes = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
        XCTAssertEqual(changes.sensorAt, ISO8601DateFormatter().date(from: "2026-11-08T07:30:00Z"))
    }

    /// The pump joined the new session in the morning; a "sensor change" was typed into a follower
    /// app for 18:00 the same day. The sensor's days run from the pump's own record.
    func testThePumpsOwnSensorStartWinsOverATypedChangeDatedLater() async throws {
        let transport = ChangesTransport(bodies: [
            "Sensor Start": #"[{"eventType":"Sensor Start","created_at":"2026-11-10T06:43:36.000Z","notes":"CGM Session Joined","pump_event_id":"127991"}]"#,
            "Sensor Change": #"[{"eventType":"Sensor Change","created_at":"2026-11-10T17:00:00.000Z","enteredBy":"follower"}]"#,
            "Site Change": #"[{"eventType":"Site Change","created_at":"2026-11-13T08:00:00Z"}]"#,
        ])
        let changes = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        XCTAssertEqual(changes.sensorAt, withFraction.date(from: "2026-11-10T06:43:36.000Z"))
        // The typed site change still counts: the pump has reported no site.
        XCTAssertEqual(changes.cannulaAt, ISO8601DateFormatter().date(from: "2026-11-13T08:00:00Z"))
    }

    func testATypedSensorChangeCountsWhenThePumpHasReportedNone() async throws {
        let transport = ChangesTransport(bodies: [
            "Sensor Change": #"[{"eventType":"Sensor Change","created_at":"2026-11-05T07:30:00Z"}]"#,
        ])
        let changes = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
        XCTAssertEqual(changes.sensorAt, ISO8601DateFormatter().date(from: "2026-11-05T07:30:00Z"))
    }

    func testAPumpEventNumberAsTextOrNumberMarksThePumpsOwnRecord() throws {
        let body = #"[{"eventType":"Sensor Start","created_at":"2026-11-10T06:00:00Z","pump_event_id":700},{"eventType":"Sensor Start","created_at":"2026-11-09T06:00:00Z","pump_event_id":"699"},{"eventType":"Sensor Start","created_at":"2026-11-08T06:00:00Z","pump_event_id":null},{"eventType":"Sensor Start","created_at":"2026-11-07T06:00:00Z"}]"#
        let records = try NightscoutClient.parseChanges(Data(body.utf8), eventType: "Sensor Start", now: now)
        XCTAssertEqual(records.map(\.fromPump), [true, true, false, false])
    }

    func testSkipsAChangeDatedAheadOfNow() async throws {
        let transport = ChangesTransport(bodies: [
            "Sensor Start": #"[{"eventType":"Sensor Start","created_at":"2026-11-20T17:00:00.000Z"},{"eventType":"Sensor Start","created_at":"2026-11-10T17:00:00.000Z"}]"#,
        ])
        let changes = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
        XCTAssertEqual(changes.sensorAt, ISO8601DateFormatter().date(from: "2026-11-10T17:00:00Z"))
    }

    func testARefusedTokenThrows() async {
        let transport = ChangesTransport(bodies: [:], status: 401)
        do {
            _ = try await NightscoutClient(transport: transport).pumpChanges(site: "ns.example.org", token: "t", now: now)
            XCTFail("expected a refusal")
        } catch {
            XCTAssertEqual(error as? NightscoutError, .tokenRefused)
        }
    }

    func testCountdownUsesOneUnitAPersonWouldSay() {
        let at = { (hours: Double) in self.now.addingTimeInterval(hours * 3600) }
        XCTAssertEqual(PumpCountdown.to(nil, now: now), .unknown)
        XCTAssertEqual(PumpCountdown.to(at(22), now: now), .due(1, .day))
        XCTAssertEqual(PumpCountdown.to(at(30), now: now), .due(1, .day))
        XCTAssertEqual(PumpCountdown.to(at(40), now: now), .due(2, .day))
        XCTAssertEqual(PumpCountdown.to(at(5.4), now: now), .due(5, .hour))
        XCTAssertEqual(PumpCountdown.to(at(0.5), now: now), .due(30, .minute))
        XCTAssertEqual(PumpCountdown.to(at(0.01), now: now), .now)
        XCTAssertEqual(PumpCountdown.to(at(-3), now: now), .overdue(3, .hour))
    }

    func testASensorInItsGracePeriodCountsToWhenItStops() {
        let at = { (hours: Double) in self.now.addingTimeInterval(hours * 3600) }
        // Before its days are over: the usual countdown.
        XCTAssertEqual(PumpCountdown.to(at(30), now: now, endsAt: at(42)), .due(1, .day))
        XCTAssertEqual(PumpCountdown.to(at(0.5), now: now, endsAt: at(12.5)), .due(30, .minute))
        // From the due time: expired and still working, counted to the end of the grace.
        XCTAssertEqual(PumpCountdown.to(at(0), now: now, endsAt: at(12)), .grace(12, .hour))
        XCTAssertEqual(PumpCountdown.to(at(-1), now: now, endsAt: at(11)), .grace(11, .hour))
        XCTAssertEqual(PumpCountdown.to(at(-11.5), now: now, endsAt: at(0.5)), .grace(30, .minute))
        // The grace is over.
        XCTAssertEqual(PumpCountdown.to(at(-12), now: now, endsAt: at(0)), .now)
        XCTAssertEqual(PumpCountdown.to(at(-14), now: now, endsAt: at(-2)), .stopped(2, .hour))
        XCTAssertTrue(PumpCountdown.grace(11, .hour).isPastDue)
        XCTAssertTrue(PumpCountdown.stopped(2, .hour).isPastDue)
        XCTAssertEqual(PumpCountdown.grace(11, .hour).text(in: .da), "Udløbet, stopper om 11 timer")
        XCTAssertEqual(PumpCountdown.grace(1, .hour).text(in: .en), "Expired, stops in 1 hour")
        XCTAssertEqual(PumpCountdown.stopped(2, .hour).text(in: .da), "Stoppede for 2 timer siden")
        XCTAssertEqual(PumpCountdown.stopped(2, .day).text(in: .en), "Stopped 2 days ago")
    }

    func testOnlyTheSensorHasAGracePeriodAndItCanBeTurnedOff() {
        var settings = FollowSettings.defaults
        XCTAssertEqual(settings.sensorGraceHours, 12)
        XCTAssertEqual(settings.graceHours(for: .cartridge), 0)
        XCTAssertEqual(settings.graceHours(for: .cannula), 0)
        let sensor = settings.times(for: .sensor, lastAt: now)
        XCTAssertEqual(sensor.dueAt, now.addingTimeInterval(10 * 86_400))
        XCTAssertEqual(sensor.endsAt, now.addingTimeInterval(10 * 86_400 + 12 * 3600))
        XCTAssertNil(settings.times(for: .cannula, lastAt: now).endsAt)
        XCTAssertNil(settings.times(for: .sensor, lastAt: nil).endsAt)
        settings.setSensorGraceHours(0)
        XCTAssertNil(settings.times(for: .sensor, lastAt: now).endsAt)
        XCTAssertEqual(FollowSettings.load(settings.encoded()).sensorGraceHours, 0)
        settings.setSensorGraceHours(99)
        XCTAssertEqual(settings.sensorGraceHours, 24)
        // A copy saved before the grace period existed gets the default.
        XCTAssertEqual(FollowSettings.load(Data(#"{"sensorDays":14}"#.utf8)).sensorGraceHours, 12)
    }

    func testCountdownWordsInBothLanguages() {
        XCTAssertEqual(PumpCountdown.due(1, .day).text(in: .da), "Skiftes om 1 dag")
        XCTAssertEqual(PumpCountdown.due(2, .day).text(in: .en), "Change in 2 days")
        XCTAssertEqual(PumpCountdown.overdue(3, .hour).text(in: .da), "Skulle skiftes for 3 timer siden")
        XCTAssertEqual(PumpCountdown.overdue(1, .hour).text(in: .en), "Was due 1 hour ago")
        XCTAssertEqual(PumpCountdown.unknown.text(in: .da), "Intet skift fra pumpen endnu")
    }

    func testDueAtIsTheLastFillPlusTheDays() {
        XCTAssertEqual(PumpCountdown.dueAt(lastAt: now, days: 3), now.addingTimeInterval(3 * 86_400))
        XCTAssertNil(PumpCountdown.dueAt(lastAt: nil, days: 3))
    }

    func testDemoHasOneDueAndOnePastDue() {
        let demo = PumpChanges.demo(now: now)
        XCTAssertEqual(PumpCountdown.to(PumpCountdown.dueAt(lastAt: demo.cartridgeAt, days: 3), now: now), .due(1, .day))
        XCTAssertEqual(PumpCountdown.to(PumpCountdown.dueAt(lastAt: demo.cannulaAt, days: 3), now: now), .overdue(3, .hour))
        XCTAssertEqual(PumpCountdown.to(PumpCountdown.dueAt(lastAt: demo.sensorAt, days: 10), now: now), .due(4, .day))
    }

    func testSettingsKeepTheDaysAndFallBackToThree() {
        var settings = FollowSettings.defaults
        XCTAssertEqual(settings.days(for: .cartridge), 3)
        settings.setDays(2, for: .cannula)
        settings.setDays(99, for: .cartridge)
        XCTAssertEqual(settings.sensorDays, 10)
        XCTAssertEqual(settings.cannulaDays, 2)
        XCTAssertEqual(settings.cartridgeDays, 15)
        XCTAssertEqual(FollowSettings.load(settings.encoded()), settings)
        let old = FollowSettings.load(Data(#"{"alertsOn":true}"#.utf8))
        XCTAssertEqual(old.cartridgeDays, 3)
        XCTAssertEqual(old.cannulaDays, 3)
        XCTAssertEqual(old.sensorDays, 10)
    }
}
