import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import FollowCore

/// Answers each request with the next canned reply and records what was sent.
final class ScriptedTransport: HTTPTransport, @unchecked Sendable {
    enum Reply {
        case answer(Int, String)
        case fail
    }

    private var replies: [Reply]
    private(set) var requests: [URLRequest] = []

    init(_ replies: [Reply]) {
        self.replies = replies
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        requests.append(request)
        guard !replies.isEmpty else { throw NightscoutError.unreachable }
        switch replies.removeFirst() {
        case .answer(let status, let body): return (Data(body.utf8), status)
        case .fail: throw NightscoutError.timedOut
        }
    }
}

private func json(_ request: URLRequest) throws -> [String: Any] {
    let body = try XCTUnwrap(request.httpBody)
    return try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
}

final class RelayClientTests: XCTestCase {
    let site = URL(string: "https://ns.example.org")!
    let started = Date(timeIntervalSince1970: 1_793_016_000)

    func registration(liveOn: Bool = true, alertsOn: Bool = true, source: FollowSource? = nil) -> RelayRegistration {
        RelayRegistration.make(
            source: source ?? .nightscout(site: site, token: "fixture-token"),
            settings: FollowSettings(unit: .mmolL, liveActivityOn: liveOn, alertsOn: alertsOn, curveWindow: .sixHours),
            tokens: LivePushTokens(pushToStart: "aa01", activity: "bb02", activityStartedAt: started, device: "cc03"),
            language: .da,
            environment: .sandbox
        )
    }

    func testTheBaseURLIsTheRelay() {
        XCTAssertEqual(RelayConfig.baseURL.absoluteString, "https://frejsi-poller-cniydvxtxktqa.azurewebsites.net/api")
    }

    func testCreateSendsEveryFieldOfTheContract() async throws {
        let transport = ScriptedTransport([.answer(200, #"{"subscriptionId":"sub-1","deviceSecret":"secret-1"}"#)])
        let registered = try await RelayClient(transport: transport).sync(registration(), credentials: nil)
        XCTAssertEqual(registered.credentials, RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1"))
        XCTAssertFalse(registered.reviewOn, "a relay that says nothing about the review has it off")

        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://frejsi-poller-cniydvxtxktqa.azurewebsites.net/api/live/register")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertNil(request.value(forHTTPHeaderField: "x-device-secret"))
        let body = try json(request)
        XCTAssertNil(body["subscriptionId"], "absent on create")
        XCTAssertEqual(body["nightscoutUrl"] as? String, "https://ns.example.org")
        XCTAssertEqual(body["nightscoutToken"] as? String, "fixture-token")
        XCTAssertEqual(body["pushToStartToken"] as? String, "aa01")
        XCTAssertEqual(body["activityPushToken"] as? String, "bb02")
        XCTAssertEqual(body["activityStartedAt"] as? String, "2026-10-26T12:00:00Z")
        XCTAssertEqual(body["deviceToken"] as? String, "cc03")
        XCTAssertEqual(body["apnsEnvironment"] as? String, "sandbox")
        XCTAssertEqual(body["unit"] as? String, "mmolL")
        XCTAssertEqual(body["alertsOn"] as? Bool, true)
        XCTAssertEqual(body["lowAlertsOn"] as? Bool, true)
        XCTAssertEqual(body["highAlertsOn"] as? Bool, true)
        XCTAssertEqual(body["language"] as? String, "da")
        let thresholds = try XCTUnwrap(body["thresholds"] as? [String: Any])
        // The low and the high reminder's levels; the urgent values repeat them (the relay does
        // not act on those, and the colours stay on the phone).
        XCTAssertEqual(thresholds["urgentLowMgdl"] as? Int, 80)
        XCTAssertEqual(thresholds["lowMgdl"] as? Int, 80)
        XCTAssertEqual(thresholds["highMgdl"] as? Int, 180)
        XCTAssertEqual(thresholds["urgentHighMgdl"] as? Int, 180)
        // Both trend reminders are off: present as null, which turns them off at the relay too.
        XCTAssertTrue(body["risingFastMgdl"] is NSNull)
        XCTAssertTrue(body["fallingFastMgdl"] is NSNull)
        XCTAssertEqual(Set(body.keys), [
            "nightscoutUrl", "nightscoutToken", "pushToStartToken", "activityPushToken", "activityStartedAt",
            "deviceToken", "apnsEnvironment", "unit", "thresholds", "alertsOn", "language",
            "lowAlertsOn", "highAlertsOn", "risingFastMgdl", "fallingFastMgdl",
        ])
    }

    func testTheLowAndTheHighReminderAreSentEachWithItsOwnSwitch() throws {
        var settings = FollowSettings(unit: .mmolL, liveActivityOn: true, alertsOn: false, curveWindow: .sixHours)
        let tokens = LivePushTokens(pushToStart: "aa01", activity: "bb02", activityStartedAt: started, device: "cc03")
        func body() throws -> [String: Any] {
            let registration = RelayRegistration.make(
                source: .nightscout(site: site, token: "fixture-token"), settings: settings,
                tokens: tokens, language: .da, environment: .sandbox
            )
            return try json(RelayClient(transport: ScriptedTransport([])).registerRequest(registration, credentials: nil))
        }
        // Both off: no reminder, and no device token for the relay to send one to.
        var sent = try body()
        XCTAssertEqual(sent["alertsOn"] as? Bool, false)
        XCTAssertEqual(sent["lowAlertsOn"] as? Bool, false)
        XCTAssertEqual(sent["highAlertsOn"] as? Bool, false)
        XCTAssertTrue(sent["deviceToken"] is NSNull)

        // Only low: `alertsOn` is on with it, since the reminder for no new readings goes with either.
        settings.setOn(true, for: .low)
        sent = try body()
        XCTAssertEqual(sent["alertsOn"] as? Bool, true)
        XCTAssertEqual(sent["lowAlertsOn"] as? Bool, true)
        XCTAssertEqual(sent["highAlertsOn"] as? Bool, false)
        XCTAssertEqual(sent["deviceToken"] as? String, "cc03")

        // Only high.
        settings.setOn(false, for: .low)
        settings.setOn(true, for: .high)
        sent = try body()
        XCTAssertEqual(sent["alertsOn"] as? Bool, true)
        XCTAssertEqual(sent["lowAlertsOn"] as? Bool, false)
        XCTAssertEqual(sent["highAlertsOn"] as? Bool, true)
        XCTAssertEqual(sent["deviceToken"] as? String, "cc03")
    }

    func testTheRemindersOwnLevelsAreWhatTheRelayGets() throws {
        var settings = FollowSettings(unit: .mmolL, liveActivityOn: true, alertsOn: true, curveWindow: .sixHours)
        settings.setLevel(70, of: .low)
        settings.setLevel(250, of: .high)
        let tokens = LivePushTokens(pushToStart: "aa01", activity: "bb02", activityStartedAt: started, device: "cc03")
        let registration = RelayRegistration.make(
            source: .nightscout(site: site, token: "fixture-token"), settings: settings,
            tokens: tokens, language: .da, environment: .sandbox
        )
        XCTAssertEqual(registration.thresholds, GlucoseThresholds(urgentLowMgdl: 70, lowMgdl: 70, highMgdl: 250, urgentHighMgdl: 250))
        let body = try json(RelayClient(transport: ScriptedTransport([])).registerRequest(registration, credentials: nil))
        let thresholds = try XCTUnwrap(body["thresholds"] as? [String: Any])
        XCTAssertEqual(thresholds["lowMgdl"] as? Int, 70)
        XCTAssertEqual(thresholds["highMgdl"] as? Int, 250)
        // In the order the relay's contract asks for: urgent low ≤ low < high ≤ urgent high.
        XCTAssertEqual(thresholds["urgentLowMgdl"] as? Int, 70)
        XCTAssertEqual(thresholds["urgentHighMgdl"] as? Int, 250)
    }

    func testWithRemindersOffTheRelayGetsNoReminderAndNoDeviceToken() throws {
        var settings = FollowSettings(unit: .mmolL, liveActivityOn: true, alertsOn: true, curveWindow: .sixHours)
        settings.setOn(true, for: .risingFast)
        settings.setOn(true, for: .fallingFast)
        let tokens = LivePushTokens(pushToStart: "aa01", activity: "bb02", activityStartedAt: started, device: "cc03")
        func body() throws -> [String: Any] {
            let registration = RelayRegistration.make(
                source: .nightscout(site: site, token: "fixture-token"), settings: settings,
                tokens: tokens, language: .da, environment: .sandbox
            )
            return try json(RelayClient(transport: ScriptedTransport([])).registerRequest(registration, credentials: nil))
        }
        var sent = try body()
        XCTAssertEqual(sent["alertsOn"] as? Bool, true)
        XCTAssertEqual(sent["risingFastMgdl"] as? Int, 144)
        XCTAssertEqual(sent["deviceToken"] as? String, "cc03")

        settings.remindersOn = false
        sent = try body()
        XCTAssertEqual(sent["alertsOn"] as? Bool, false, "nor the reminder for no new readings")
        XCTAssertEqual(sent["lowAlertsOn"] as? Bool, false)
        XCTAssertEqual(sent["highAlertsOn"] as? Bool, false)
        XCTAssertTrue(sent["risingFastMgdl"] is NSNull)
        XCTAssertTrue(sent["fallingFastMgdl"] is NSNull)
        XCTAssertTrue(sent["deviceToken"] is NSNull, "nothing to send a reminder to")
        // The Live Activity is no reminder: its tokens stay.
        XCTAssertEqual(sent["activityPushToken"] as? String, "bb02")
        XCTAssertEqual(sent["pushToStartToken"] as? String, "aa01")

        settings.remindersOn = true
        sent = try body()
        XCTAssertEqual(sent["lowAlertsOn"] as? Bool, true, "each reminder is where it was")
        XCTAssertEqual(sent["fallingFastMgdl"] as? Int, 108)
    }

    func testATrendReminderSendsItsLevelAndTheDeviceToken() throws {
        // Only falling fast is on, the low/high reminders are off.
        var settings = FollowSettings(unit: .mmolL, liveActivityOn: true, alertsOn: false, curveWindow: .sixHours)
        let tokens = LivePushTokens(pushToStart: "aa01", activity: "bb02", activityStartedAt: started, device: "cc03")
        func make() -> RelayRegistration {
            RelayRegistration.make(
                source: .nightscout(site: site, token: "fixture-token"), settings: settings,
                tokens: tokens, language: .da, environment: .sandbox
            )
        }
        XCTAssertNil(make().deviceToken, "no reminder the relay sends is on")
        settings.setOn(true, for: .fallingFast)
        let registration = make()
        XCTAssertEqual(registration.deviceToken, "cc03", "the relay needs the token for this reminder alone")
        XCTAssertFalse(registration.alertsOn)
        XCTAssertNil(registration.risingFastMgdl)
        XCTAssertEqual(registration.fallingFastMgdl, 108)

        let body = try json(RelayClient(transport: ScriptedTransport([])).registerRequest(registration, credentials: nil))
        XCTAssertTrue(body["risingFastMgdl"] is NSNull)
        XCTAssertEqual(body["fallingFastMgdl"] as? Int, 108)
        XCTAssertEqual(body["alertsOn"] as? Bool, false)

        settings.setOn(true, for: .risingFast)
        XCTAssertEqual(make().risingFastMgdl, 144)
    }

    func testUpdateSendsTheSecretAndKeepsTheStoredToken() async throws {
        let transport = ScriptedTransport([.answer(200, #"{"subscriptionId":"sub-1"}"#)])
        let old = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1")
        let credentials = try await RelayClient(transport: transport).sync(registration(), credentials: old).credentials
        XCTAssertEqual(credentials, old, "the secret is kept: an update does not return it")

        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-device-secret"), "secret-1")
        let body = try json(request)
        XCTAssertEqual(body["subscriptionId"] as? String, "sub-1")
        XCTAssertNil(body["nightscoutToken"], "omitted on update")
        XCTAssertEqual(body["nightscoutUrl"] as? String, "https://ns.example.org")
    }

    func testAForgottenPhoneRegistersAgain() async throws {
        let transport = ScriptedTransport([
            .answer(401, #"{"error":"bad-device-secret"}"#),
            .answer(200, #"{"subscriptionId":"sub-2","deviceSecret":"secret-2"}"#),
        ])
        let old = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "stale")
        let credentials = try await RelayClient(transport: transport).sync(registration(), credentials: old).credentials
        XCTAssertEqual(credentials, RelayCredentials(subscriptionId: "sub-2", deviceSecret: "secret-2"))
        XCTAssertEqual(transport.requests.count, 2)
        let retry = try json(transport.requests[1])
        XCTAssertNil(retry["subscriptionId"])
        XCTAssertEqual(retry["nightscoutToken"] as? String, "fixture-token", "a new subscription needs the token")
        XCTAssertNil(transport.requests[1].value(forHTTPHeaderField: "x-device-secret"))
    }

    func testTheRegisterAnswerSaysWhetherTheReviewIsOn() async throws {
        let old = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1")
        // (the answer, with credentials or as a new subscription, the review on)
        let cases: [(String, RelayCredentials?, Bool)] = [
            (#"{"subscriptionId":"sub-1","deviceSecret":"secret-1","reviewOn":true}"#, nil, true),
            (#"{"subscriptionId":"sub-1","deviceSecret":"secret-1","reviewOn":false}"#, nil, false),
            (#"{"subscriptionId":"sub-1","deviceSecret":"secret-1"}"#, nil, false),
            (#"{"subscriptionId":"sub-1","reviewOn":true}"#, old, true),
            (#"{"subscriptionId":"sub-1","reviewOn":false}"#, old, false),
            (#"{"subscriptionId":"sub-1"}"#, old, false),
            // Anything but a boolean is no, and the registration still stands.
            (#"{"subscriptionId":"sub-1","reviewOn":null}"#, old, false),
            (#"{"subscriptionId":"sub-1","reviewOn":"yes"}"#, old, false),
        ]
        for (answer, credentials, expected) in cases {
            let client = RelayClient(transport: ScriptedTransport([.answer(200, answer)]))
            let registered = try await client.sync(registration(), credentials: credentials)
            XCTAssertEqual(registered.reviewOn, expected, answer)
            XCTAssertEqual(registered.credentials, old, answer)
        }
    }

    func testAPhoneThatRegistersAgainGetsTheNewAnswer() async throws {
        let transport = ScriptedTransport([
            .answer(401, #"{"error":"bad-device-secret"}"#),
            .answer(200, #"{"subscriptionId":"sub-2","deviceSecret":"secret-2","reviewOn":true}"#),
        ])
        let stale = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "stale")
        let registered = try await RelayClient(transport: transport).sync(registration(), credentials: stale)
        XCTAssertEqual(registered, RelayRegistered(credentials: RelayCredentials(subscriptionId: "sub-2", deviceSecret: "secret-2"), reviewOn: true))
    }

    func testLiveActivityOffSendsNoActivityTokens() throws {
        let off = registration(liveOn: false, alertsOn: false)
        XCTAssertNil(off.pushToStartToken)
        XCTAssertNil(off.activityPushToken)
        XCTAssertNil(off.activityStartedAt)
        XCTAssertNil(off.deviceToken)
        XCTAssertFalse(off.alertsOn)

        let request = RelayClient(transport: ScriptedTransport([])).registerRequest(off, credentials: nil)
        let body = try json(request)
        // Present as null, as the contract spells them, not missing.
        XCTAssertTrue(body["pushToStartToken"] is NSNull)
        XCTAssertTrue(body["activityPushToken"] is NSNull)
        XCTAssertTrue(body["activityStartedAt"] is NSNull)
        XCTAssertTrue(body["deviceToken"] is NSNull)
    }

    func testAWakeWithoutAWindowLeavesOutTheTokensItDoesNotHave() throws {
        // Absent keeps what the relay holds; null would clear it (the reminders' device token, say).
        var wake = registration(liveOn: false, alertsOn: false)
        wake.keepsUnknownTokens = true
        let client = RelayClient(transport: ScriptedTransport([]))
        let credentials = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1")
        let body = try json(client.registerRequest(wake, credentials: credentials))
        for key in ["pushToStartToken", "activityPushToken", "activityStartedAt", "deviceToken"] {
            XCTAssertNil(body[key], "\(key) is left out")
        }
        XCTAssertEqual(body["subscriptionId"] as? String, "sub-1")

        // What it does have is sent as always.
        var known = registration()
        known.keepsUnknownTokens = true
        let sent = try json(client.registerRequest(known, credentials: credentials))
        var plain = registration()
        plain.keepsUnknownTokens = false
        let usual = try json(client.registerRequest(plain, credentials: credentials))
        for key in ["pushToStartToken", "activityPushToken", "activityStartedAt", "deviceToken"] {
            XCTAssertNotNil(sent[key] as? String, key)
            XCTAssertEqual(sent[key] as? String, usual[key] as? String, key)
        }
    }

    func testTheDemoRegistersWithoutAToken() throws {
        let demo = registration(source: .demo)
        XCTAssertEqual(demo.nightscoutUrl, "demo")
        XCTAssertNil(demo.nightscoutToken)
        let body = try json(RelayClient(transport: ScriptedTransport([])).registerRequest(demo, credentials: nil))
        XCTAssertEqual(body["nightscoutUrl"] as? String, "demo")
        XCTAssertNil(body["nightscoutToken"])
    }

    func testErrorsFromTheContract() async {
        let cases: [(Int, String, RelayError)] = [
            (400, #"{"error":"validation"}"#, .validation),
            (400, #"{"error":"not-https"}"#, .notHTTPS),
            (422, #"{"error":"nightscout-refused"}"#, .nightscoutRefused),
            (422, #"{"error":"nightscout-unreachable"}"#, .nightscoutUnreachable),
            (429, #"{"error":"rate-limited"}"#, .rateLimited),
            (500, "oops", .status(500)),
            (200, "{}", .badResponse),
            (200, #"{"subscriptionId":"sub-1"}"#, .badResponse), // a create must return the secret
        ]
        for (status, body, expected) in cases {
            let client = RelayClient(transport: ScriptedTransport([.answer(status, body)]))
            do {
                _ = try await client.sync(registration(), credentials: nil)
                XCTFail("\(status) \(body) should fail")
            } catch {
                XCTAssertEqual(error as? RelayError, expected, "\(status) \(body)")
            }
        }
    }

    func testOnlyPassingFailuresAreRetried() {
        for transient in [RelayError.unreachable, .rateLimited, .nightscoutUnreachable, .status(503)] {
            XCTAssertTrue(transient.isTransient, "\(transient)")
        }
        for lasting in [RelayError.validation, .notHTTPS, .badDeviceSecret, .nightscoutRefused, .badResponse, .status(404)] {
            XCTAssertFalse(lasting.isTransient, "\(lasting)")
        }
    }

    func testNoConnectionIsUnreachable() async {
        let client = RelayClient(transport: ScriptedTransport([.fail]))
        do {
            _ = try await client.sync(registration(), credentials: nil)
            XCTFail("should fail")
        } catch {
            XCTAssertEqual(error as? RelayError, .unreachable)
        }
    }

    func testDeleteSendsTheSecret() async throws {
        let transport = ScriptedTransport([.answer(204, "")])
        try await RelayClient(transport: transport).delete(RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1"))
        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.url?.absoluteString, "https://frejsi-poller-cniydvxtxktqa.azurewebsites.net/api/live/register/sub-1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-device-secret"), "secret-1")
        XCTAssertNil(request.httpBody)
    }

    func testDeletingWhatIsAlreadyGoneSucceeds() async throws {
        try await RelayClient(transport: ScriptedTransport([.answer(404, "")])).delete(RelayCredentials(subscriptionId: "x", deviceSecret: "y"))
    }

    func testDeleteWithAWrongSecretFails() async {
        do {
            try await RelayClient(transport: ScriptedTransport([.answer(401, #"{"error":"bad-device-secret"}"#)]))
                .delete(RelayCredentials(subscriptionId: "x", deviceSecret: "y"))
            XCTFail("should fail")
        } catch {
            XCTAssertEqual(error as? RelayError, .badDeviceSecret)
        }
    }
}
