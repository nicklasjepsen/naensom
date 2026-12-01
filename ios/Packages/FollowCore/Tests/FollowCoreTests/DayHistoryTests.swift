import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import FollowCore

/// Answers every request with one body, and records the requests.
final class DayTransport: HTTPTransport, @unchecked Sendable {
    let body: String
    let status: Int
    private(set) var requests: [URLRequest] = []

    init(body: String = "[]", status: Int = 200) {
        self.body = body
        self.status = status
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        requests.append(request)
        return (Data(body.utf8), status)
    }
}

final class DayHistoryTests: XCTestCase {
    let iso = ISO8601DateFormatter()
    /// Monday 30 November 2026, as a day in UTC.
    var day: DateInterval { DateInterval(start: date("2026-11-30T00:00:00Z"), duration: 86_400) }
    /// The afternoon after it.
    var later: Date { date("2026-12-01T15:00:00Z") }

    func date(_ text: String) -> Date { iso.date(from: text)! }

    private func query(_ request: URLRequest) -> [String: String] {
        let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
    }

    private func rates(_ list: [(String, Double, Double)]) -> [BasalRate] {
        list.map { BasalRate(at: date($0.0), unitsPerHour: $0.1, duration: $0.2 * 60) }
    }

    // MARK: - What is read

    /// What tconnectsync writes for a Tandem pump: every bolus as `Combo Bolus` with its name in
    /// `notes`, the basal as one `Temp Basal` per rate, and the pump's event number on each.
    let treatments = #"""
    [{"eventType":"Temp Basal","reason":"Algorithm","duration":5,"absolute":0.4,"rate":0.4,
      "created_at":"2026-11-30T12:10:00.000Z","enteredBy":"Pump (tconnectsync)","pump_event_id":"501","carbs":null,"insulin":null},
     {"eventType":"Combo Bolus","created_at":"2026-11-30T12:05:10.000Z","carbs":40,"insulin":3.1,
      "notes":"BLE Standard Bolus","enteredBy":"Pump (tconnectsync)","pump_event_id":"498,495,496,497","glucose":142},
     {"eventType":"Temp Basal","reason":"Suspended","duration":0,"absolute":0,"rate":0,
      "created_at":"2026-11-30T12:05:00.000Z","enteredBy":"Pump (tconnectsync)","pump_event_id":"494"},
     {"eventType":"Combo Bolus","created_at":"2026-11-30T09:42:00.000Z","carbs":0,"insulin":0.45,
      "notes":"Automatic Bolus","enteredBy":"Pump (tconnectsync)","pump_event_id":"431"},
     {"eventType":"Combo Bolus","created_at":"2026-11-30T08:15:00.000Z","carbs":null,"insulin":0.9,
      "notes":"Extended Bolus (Declined Correction)","enteredBy":"Pump (tconnectsync)","pump_event_id":"402"},
     {"eventType":"Basal Suspension","reason":"User","notes":"User","created_at":"2026-11-30T12:05:00.000Z","pump_event_id":"493"},
     {"eventType":"Sleep","duration":480,"notes":"Sleep","created_at":"2026-11-30T05:00:00.000Z","pump_event_id":"300"},
     {"eventType":"Site Change","notes":"Cannula Filled (0.3u primed)","created_at":"2026-11-30T07:00:00.000Z","pump_event_id":"350"}]
    """#

    func testReadsBolusesAndThePumpsBasalRatesOldestFirst() throws {
        let records = try NightscoutClient.parsePumpRecords(Data(treatments.utf8), now: later)
        XCTAssertEqual(records.boluses, [
            PumpBolus(at: date("2026-11-30T08:15:00Z"), units: 0.9, carbs: nil, kind: .extended),
            PumpBolus(at: date("2026-11-30T09:42:00Z"), units: 0.45, carbs: nil, kind: .automatic),
            PumpBolus(at: date("2026-11-30T12:05:10Z"), units: 3.1, carbs: 40, kind: .plain),
        ])
        // A suspended pump is a rate of zero, and it counts as a record like any other.
        XCTAssertEqual(records.basal, rates([("2026-11-30T12:05:00Z", 0, 0), ("2026-11-30T12:10:00Z", 0.4, 5)]))
    }

    func testThePumpsOwnBolusWinsOverATypedOne() throws {
        let both = #"""
        [{"eventType":"Meal Bolus","created_at":"2026-11-30T12:00:00.000Z","insulin":3,"carbs":40,"enteredBy":"careportal"},
         {"eventType":"Combo Bolus","created_at":"2026-11-30T12:05:10.000Z","insulin":3.1,"carbs":40,"notes":"Standard Bolus","pump_event_id":498}]
        """#
        let records = try NightscoutClient.parsePumpRecords(Data(both.utf8), now: later)
        XCTAssertEqual(records.boluses.map(\.units), [3.1])
        // With no pump record in the answer, the typed bolus is what there is.
        let typed = #"[{"eventType":"Correction Bolus","created_at":"2026-11-30T12:00:00.000Z","insulin":1.5,"enteredBy":"careportal"}]"#
        XCTAssertEqual(try NightscoutClient.parsePumpRecords(Data(typed.utf8), now: later).boluses.map(\.units), [1.5])
    }

    func testATemporaryRateFromAnotherUploaderIsNotTheBasal() throws {
        // It lies on top of a profile the app does not read, and would add up to too little.
        let loop = #"[{"eventType":"Temp Basal","duration":30,"absolute":0.8,"rate":0.8,"created_at":"2026-11-30T12:00:00.000Z","enteredBy":"loop://iPhone"}]"#
        let records = try NightscoutClient.parsePumpRecords(Data(loop.utf8), now: later)
        XCTAssertTrue(records.basal.isEmpty)
        XCTAssertNil(InsulinDay(records, day: day, now: later).basalUnits)
    }

    func testSkipsWhatIsNotAFigureAndRefusesWhatIsNotAnArray() throws {
        let odd = #"""
        [{"eventType":"Combo Bolus","created_at":"2026-12-01T16:00:00.000Z","insulin":2,"pump_event_id":"1"},
         {"eventType":"Combo Bolus","created_at":"not a time","insulin":2,"pump_event_id":"2"},
         {"eventType":"Combo Bolus","created_at":"2026-11-30T10:00:00.000Z","insulin":"2","pump_event_id":"3"},
         {"eventType":"Combo Bolus","created_at":"2026-11-30T10:00:00.000Z","insulin":0,"carbs":20,"pump_event_id":"4"},
         {"eventType":"Combo Bolus","created_at":"2026-11-30T10:00:00.000Z","insulin":500,"pump_event_id":"5"},
         {"eventType":"Combo Bolus","created_at":"2026-11-30T10:00:00.000Z","insulin":true,"pump_event_id":"6"},
         {"eventType":"Temp Basal","created_at":"2026-11-30T10:00:00.000Z","absolute":-1,"duration":5,"pump_event_id":"7"},
         {"eventType":"Temp Basal","created_at":"2026-11-30T10:00:00.000Z","absolute":900,"duration":5,"pump_event_id":"8"},
         "nonsense", 7]
        """#
        // The first is dated an hour ahead of now: it did not happen yet.
        let records = try NightscoutClient.parsePumpRecords(Data(odd.utf8), now: later)
        XCTAssertEqual(records, PumpRecords())
        XCTAssertThrowsError(try NightscoutClient.parsePumpRecords(Data(#"{"status":401}"#.utf8), now: later)) {
            XCTAssertEqual($0 as? NightscoutError, .notNightscout)
        }
    }

    func testABasalRateWithoutADurationIsKeptAndUsesTheRateFieldWhenAbsoluteIsMissing() throws {
        let body = #"[{"eventType":"Temp Basal","rate":0.55,"created_at":"2026-11-30T10:00:00.000Z","pump_event_id":"7"}]"#
        XCTAssertEqual(try NightscoutClient.parsePumpRecords(Data(body.utf8), now: later).basal, rates([("2026-11-30T10:00:00Z", 0.55, 0)]))
    }

    func testNamesTheBolusFromItsNotes() {
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "Automatic Bolus"), .automatic)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "Eating Soon Automatic Bolus"), .automatic)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "Extended Bolus"), .extended)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "BLE Extended Bolus (Override)"), .extended)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "Standard Bolus (Declined Correction)"), .plain)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: "Quick Bolus"), .plain)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: nil), .plain)
        XCTAssertEqual(NightscoutClient.bolusKind(notes: 3), .plain)
    }

    // MARK: - What is asked

    func testAsksTreatmentsForTheDayAndTheSixHoursBeforeItWithGetAndTheTokenInTheHeader() async throws {
        let transport = DayTransport(body: treatments)
        let records = try await NightscoutClient(transport: transport).pumpRecords(site: "https://ns.example.org", token: "secret", day: day, now: later)
        XCTAssertEqual(records.boluses.count, 3)
        XCTAssertEqual(transport.requests.count, 1)
        let request = transport.requests[0]
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/v1/treatments.json")
        XCTAssertEqual(request.value(forHTTPHeaderField: "api-secret"), "secret")
        XCTAssertFalse(request.url!.absoluteString.contains("secret"))
        XCTAssertEqual(query(request), [
            "find[created_at][$gte]": "2026-11-29T18:00:00.000Z",
            "find[created_at][$lt]": "2026-12-01T00:00:00.000Z",
            "count": "2000",
        ])
    }

    func testAsksTheReadingsOfTheDayByTime() async throws {
        let entries = #"[{"sgv":120,"date":1796040300000,"direction":"Flat"},{"sgv":118,"date":1796040000000,"direction":"Flat"}]"#
        let transport = DayTransport(body: entries)
        let readings = try await NightscoutClient(transport: transport).readings(site: "ns.example.org", token: "secret", day: day)
        XCTAssertEqual(readings.map(\.mgdl), [120, 118])
        let request = transport.requests[0]
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/v1/entries/sgv.json")
        XCTAssertEqual(request.value(forHTTPHeaderField: "api-secret"), "secret")
        XCTAssertEqual(query(request), [
            "find[date][$gte]": String(Int64(day.start.timeIntervalSince1970 * 1000)),
            "find[date][$lt]": String(Int64(day.end.timeIntervalSince1970 * 1000)),
            "count": String(ReadingHistory.fetchLimit),
        ])
    }

    func testARefusedTokenThrowsLikeTheReadings() async {
        let client = NightscoutClient(transport: DayTransport(status: 401))
        do {
            _ = try await client.pumpRecords(site: "ns.example.org", token: "t", day: day, now: later)
            XCTFail("expected tokenRefused")
        } catch {
            XCTAssertEqual(error as? NightscoutError, .tokenRefused)
        }
        do {
            _ = try await client.readings(site: "ns.example.org", token: "t", day: day)
            XCTFail("expected tokenRefused")
        } catch {
            XCTAssertEqual(error as? NightscoutError, .tokenRefused)
        }
    }

    // MARK: - What the day adds up to

    func testBolusesOfTheDayOnlyAndTheirSum() {
        let records = PumpRecords(boluses: [
            PumpBolus(at: date("2026-11-29T23:59:59Z"), units: 5),
            PumpBolus(at: date("2026-11-30T00:00:00Z"), units: 0.45, kind: .automatic),
            PumpBolus(at: date("2026-11-30T12:05:00Z"), units: 3.1, carbs: 40),
            PumpBolus(at: date("2026-11-30T18:15:00Z"), units: 1.23),
            PumpBolus(at: date("2026-12-01T00:00:00Z"), units: 7),
        ])
        let insulin = InsulinDay(records, day: day, now: later)
        XCTAssertEqual(insulin.boluses.map(\.units), [0.45, 3.1, 1.23])
        XCTAssertEqual(insulin.bolusUnits, 4.78)
        XCTAssertNil(insulin.basalUnits)
        XCTAssertEqual(insulin.totalUnits, 4.78)
        XCTAssertEqual(insulin.bolusFraction, 1)
        XCTAssertEqual(insulin.recordedUntil, date("2026-11-30T18:15:00Z"))
        XCTAssertFalse(insulin.isEmpty)
    }

    func testARateStandsUntilTheNextRecordWhateverDurationWasWritten() {
        // tconnectsync cuts the last record of each upload short (here to nothing, and to two
        // minutes); the pump went on at that rate until it recorded the next one.
        let records = PumpRecords(basal: rates([
            ("2026-11-30T10:00:00Z", 0.6, 5),
            ("2026-11-30T10:05:00Z", 1.2, 0),
            ("2026-11-30T10:10:00Z", 0.6, 2),
            ("2026-11-30T10:15:00Z", 0, 5),
            ("2026-11-30T10:20:00Z", 0.6, 5),
        ]))
        let insulin = InsulinDay(records, day: day, now: later)
        // 5 min at 0.6, 5 at 1.2, 5 at 0.6, 5 at 0, 5 at 0.6.
        XCTAssertEqual(insulin.basalUnits ?? -1, 0.25, accuracy: 0.0001)
        XCTAssertEqual(insulin.basalCovered, 25 * 60, accuracy: 0.001)
        XCTAssertFalse(insulin.isBasalComplete)
        // The last rate stands for the five minutes written on it.
        XCTAssertEqual(insulin.recordedUntil, date("2026-11-30T10:25:00Z"))
    }

    func testAHoleInTheRecordsIsNotARateThatHeld() {
        let records = PumpRecords(basal: rates([
            ("2026-11-30T10:00:00Z", 1.2, 5),
            // Nothing for three hours: only a quarter of an hour of the first rate counts.
            ("2026-11-30T13:00:00Z", 0.6, 60),
            // A rate written to last an hour stands for the hour, up to the next record.
            ("2026-11-30T14:00:00Z", 0.6, 5),
        ]))
        let insulin = InsulinDay(records, day: day, now: later)
        XCTAssertEqual(insulin.basalCovered, (15 + 60 + 5) * 60, accuracy: 0.001)
        XCTAssertEqual(insulin.basalUnits ?? -1, 0.95, accuracy: 0.0001) // 0.3 + 0.6 + 0.05
    }

    func testOnlyTheDayCountsAndTheRateAtMidnightComesFromTheHoursBefore() {
        let records = PumpRecords(basal: rates([
            ("2026-11-29T22:00:00Z", 0.5, 240), // two hours of it lie in the day
            ("2026-11-30T02:00:00Z", 1.0, 1320), // and the rest of the day, written to run past it
        ]))
        let insulin = InsulinDay(records, day: day, now: later)
        XCTAssertEqual(insulin.basalUnits ?? -1, 23.0, accuracy: 0.0001)
        XCTAssertEqual(insulin.basalCovered, 86_400, accuracy: 0.001)
        XCTAssertTrue(insulin.isBasalComplete)
        XCTAssertEqual(insulin.elapsed, 86_400)
    }

    func testTodayStopsAtNow() {
        let noon = date("2026-11-30T12:00:00Z")
        let records = PumpRecords(
            boluses: [PumpBolus(at: date("2026-11-30T07:00:00Z"), units: 2), PumpBolus(at: date("2026-11-30T12:00:01Z"), units: 9)],
            basal: rates([("2026-11-30T00:00:00Z", 0.5, 1440), ("2026-11-30T12:30:00Z", 3, 60)])
        )
        let insulin = InsulinDay(records, day: day, now: noon)
        XCTAssertEqual(insulin.boluses.map(\.units), [2])
        XCTAssertEqual(insulin.basalUnits ?? -1, 6.0, accuracy: 0.0001)
        XCTAssertEqual(insulin.elapsed, 12 * 3600)
        XCTAssertTrue(insulin.isBasalComplete)
        XCTAssertEqual(insulin.totalUnits, 8.0)
        XCTAssertEqual(insulin.bolusFraction, 0.25, accuracy: 0.0001)
        // The rate written to last all day reaches now, later than the morning's bolus.
        XCTAssertEqual(insulin.recordedUntil, noon)
        // A rate cut short to nothing still says the records reach its own time.
        let short = InsulinDay(PumpRecords(basal: rates([("2026-11-30T11:40:00Z", 0.5, 0)])), day: day, now: noon)
        XCTAssertEqual(short.recordedUntil, date("2026-11-30T11:40:00Z"))
        XCTAssertEqual(short.basalUnits, 0)
    }

    func testTheSameRateReadTwiceCountsOnce() {
        let twice = rates([("2026-11-30T10:00:00Z", 0.6, 60), ("2026-11-30T10:00:00Z", 0.6, 60)])
        XCTAssertEqual(InsulinDay(PumpRecords(basal: twice), day: day, now: later).basalUnits ?? -1, 0.6, accuracy: 0.0001)
    }

    func testTheTotalIsTheTwoFiguresAsShown() {
        let records = PumpRecords(
            boluses: [PumpBolus(at: date("2026-11-30T07:00:00Z"), units: 1.004), PumpBolus(at: date("2026-11-30T08:00:00Z"), units: 1.004)],
            basal: rates([("2026-11-30T10:00:00Z", 1.004, 60)])
        )
        let insulin = InsulinDay(records, day: day, now: later)
        XCTAssertEqual(insulin.bolusUnits, 2.01)
        XCTAssertEqual(insulin.basalUnits, 1.0)
        XCTAssertEqual(insulin.totalUnits, 3.01)
    }

    func testADayWithNothingIsEmpty() {
        let insulin = InsulinDay(PumpRecords(), day: day, now: later)
        XCTAssertTrue(insulin.isEmpty)
        XCTAssertEqual(insulin.totalUnits, 0)
        XCTAssertEqual(insulin.bolusFraction, 0)
        XCTAssertNil(insulin.recordedUntil)
    }

    func testFormatsUnitsInHundredthsWithTheLocalesSeparator() {
        XCTAssertEqual(PumpStatus.formatUnits(2.4, locale: Locale(identifier: "da_DK")), "2,40")
        XCTAssertEqual(PumpStatus.formatUnits(6.836, locale: Locale(identifier: "en_GB")), "6.84")
        XCTAssertEqual(PumpStatus.formatIOB(1.2431, locale: Locale(identifier: "da_DK")), "1,24")
    }

    // MARK: - Time in target for a day

    func testTimeInTargetOverAWholeDay() {
        // One reading every five minutes: twelve hours in target, eight above, four below.
        let values = Array(repeating: 120, count: 144) + Array(repeating: 200, count: 96) + Array(repeating: 70, count: 48)
        let readings = values.enumerated().map { Reading(at: day.start.addingTimeInterval(Double($0.offset) * 300), mgdl: $0.element, direction: "Flat") }
        // Readings of the days on either side are not this day's.
        let around = [Reading(at: day.start.addingTimeInterval(-300), mgdl: 400, direction: "Flat"), Reading(at: day.end, mgdl: 40, direction: "Flat")]
        let summary = RangeSummary(readings + around, day: day, thresholds: .nightscoutDefaults, now: later)
        XCTAssertEqual(summary.covered, 86_400, accuracy: 0.001)
        XCTAssertTrue(summary.isComplete)
        XCTAssertEqual(summary.percentages, [.inTarget: 50, .above: 33, .below: 17])
        XCTAssertEqual(summary.highest?.mgdl, 200)
        XCTAssertEqual(summary.lowest?.mgdl, 70)
        XCTAssertEqual(ReadingHistory.points(readings + around, day: day).count, 288)
    }

    func testTimeInTargetTodayCountsUntilNow() {
        let nine = day.start.addingTimeInterval(9 * 3600)
        let readings = (0..<108).map { Reading(at: day.start.addingTimeInterval(Double($0) * 300), mgdl: 120, direction: "Flat") }
        let summary = RangeSummary(readings, day: day, thresholds: .nightscoutDefaults, now: nine)
        XCTAssertEqual(summary.window, 9 * 3600)
        XCTAssertEqual(summary.covered, 9 * 3600, accuracy: 0.001)
        XCTAssertTrue(summary.isComplete)
        // The last reading of a day gone by stands until midnight at most.
        let lastOnly = [Reading(at: day.end.addingTimeInterval(-120), mgdl: 120, direction: "Flat")]
        XCTAssertEqual(RangeSummary(lastOnly, day: day, thresholds: .nightscoutDefaults, now: later).covered, 120, accuracy: 0.001)
    }

    // MARK: - The demo

    func testTheDemoHasAWholeDayOfReadingsAndRecords() async throws {
        let feed = ReadingFeed(client: NightscoutClient(transport: DayTransport()))
        let readings = try await feed.readings(.demo, day: day, now: later)
        XCTAssertEqual(readings.count, 288)
        XCTAssertTrue(readings.allSatisfy { $0.at >= day.start && $0.at < day.end })
        let records = try await feed.pumpRecords(.demo, day: day, now: later)
        let insulin = InsulinDay(records, day: day, now: later)
        XCTAssertEqual(insulin.boluses.count, 7)
        XCTAssertEqual(insulin.bolusUnits, 12.4)
        XCTAssertEqual(insulin.basalUnits, 12.6) // six hours each at 0.45, 0.6, 0.55 and 0.5
        XCTAssertEqual(insulin.totalUnits, 25.0)
        XCTAssertTrue(insulin.isBasalComplete)
    }

    func testTheDemoStopsAtNowToday() async throws {
        let feed = ReadingFeed(client: NightscoutClient(transport: DayTransport()))
        let eight = day.start.addingTimeInterval(8 * 3600)
        let readings = try await feed.readings(.demo, day: day, now: eight)
        XCTAssertEqual(readings.count, 97) // midnight to eight, both ends
        XCTAssertEqual(readings.first?.at, eight)
        let insulin = InsulinDay(try await feed.pumpRecords(.demo, day: day, now: eight), day: day, now: eight)
        XCTAssertEqual(insulin.boluses.map(\.units), [2.35])
        XCTAssertEqual(insulin.basalUnits ?? -1, 3.9, accuracy: 0.0001) // six hours at 0.45, two at 0.6
        // A day that has not begun has nothing.
        let before = day.start.addingTimeInterval(-3600)
        let none = try await feed.readings(.demo, day: day, now: before)
        XCTAssertTrue(none.isEmpty)
        let nothing = try await feed.pumpRecords(.demo, day: day, now: before)
        XCTAssertTrue(InsulinDay(nothing, day: day, now: before).isEmpty)
    }
}
