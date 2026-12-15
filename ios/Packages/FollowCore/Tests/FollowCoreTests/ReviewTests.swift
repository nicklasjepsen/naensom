import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import FollowCore

/// The advisory review: what is asked of the relay, what it may answer (`shared/src/schemas/review.ts`),
/// and how a proposal is written. The figures are made up.
final class ReviewTests: XCTestCase {
    let credentials = RelayCredentials(subscriptionId: "sub-1", deviceSecret: "secret-1")
    let da = Locale(identifier: "da_DK")
    let en = Locale(identifier: "en_GB")

    static let twoProposals = """
    {
      "madeAt": "2026-12-14T09:30:15.250Z",
      "days": 14,
      "coveragePct": 93,
      "glucoseUnit": "mmolL",
      "observations": ["I målet 71 % af tiden.", "Lav på 5 af 14 nætter mellem 03 og 06."],
      "proposals": [
        {"setting": "basal", "from": "03:00", "to": "06:00", "current": 0.45, "proposed": 0.4, "reason": "Lav på 5 af 14 nætter."},
        {"setting": "carbRatio", "from": "18:00", "to": "24:00", "current": 12, "proposed": 11.5, "reason": "Høj efter aftensmaden."}
      ],
      "droppedProposals": 1,
      "other": ["Sensoren mangler målinger sidst på dagen."],
      "noProposalReason": null
    }
    """

    static let noProposal = """
    {"madeAt":"2026-12-14T09:30:15Z","days":14,"coveragePct":88,"glucoseUnit":"mgdL","observations":["In target 64% of the time."],"proposals":[],"droppedProposals":0,"other":[],"noProposalReason":"Lows and highs fall in the same hours."}
    """

    func client(_ replies: [ScriptedTransport.Reply]) -> (RelayClient, ScriptedTransport) {
        let transport = ScriptedTransport(replies)
        return (RelayClient(transport: transport), transport)
    }

    func proposal(_ setting: ReviewSetting, _ current: Double, _ proposed: Double, from: String = "03:00", to: String = "06:00") -> ReviewProposal {
        ReviewProposal(setting: setting, from: from, to: to, current: current, proposed: proposed, reason: "…")
    }

    // MARK: - The request

    func testTheRequestIsTheContracts() async throws {
        let (client, transport) = client([.answer(200, Self.twoProposals)])
        _ = try await client.review(credentials: credentials, timezone: "Europe/Copenhagen", records: true)

        XCTAssertEqual(transport.requests.count, 1)
        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://frejsi-poller-cniydvxtxktqa.azurewebsites.net/api/live/review")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-device-secret"), "secret-1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(request.timeoutInterval, 235, "the relay may take all of Azure's 230 seconds")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["subscriptionId"] as? String, "sub-1")
        XCTAssertEqual(body["timezone"] as? String, "Europe/Copenhagen")
        XCTAssertEqual(body["records"] as? Bool, true, "the user's OK to sending the records, said to the relay")
        XCTAssertEqual(Set(body.keys), ["subscriptionId", "timezone", "records"], "nothing else leaves the phone: no address, token or reading")
    }

    func testWithoutTheOKTheRelayIsToldToSendFiguresOnly() throws {
        let request = RelayClient(transport: ScriptedTransport([])).reviewRequest(credentials: credentials, timezone: "UTC", records: false)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["records"] as? Bool, false)
    }

    func testTheSecretIsNeverInTheBodyOrTheAddress() {
        let request = RelayClient(transport: ScriptedTransport([])).reviewRequest(credentials: credentials, timezone: "UTC", records: true)
        XCTAssertFalse(String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("secret-1"))
        XCTAssertFalse(request.url?.absoluteString.contains("secret-1") ?? true)
    }

    // MARK: - The answer

    func testAReviewWithProposalsIsRead() async throws {
        let (client, _) = client([.answer(200, Self.twoProposals)])
        let review = try await client.review(credentials: credentials, timezone: "Europe/Copenhagen", records: true)

        XCTAssertEqual(review.madeAt.timeIntervalSince1970, 1_797_240_615.25, accuracy: 0.001)
        XCTAssertEqual(review.days, 14)
        XCTAssertEqual(review.coveragePct, 93)
        XCTAssertEqual(review.glucoseUnit, .mmolL)
        XCTAssertEqual(review.observations.count, 2)
        XCTAssertEqual(review.proposals, [
            ReviewProposal(setting: .basal, from: "03:00", to: "06:00", current: 0.45, proposed: 0.4, reason: "Lav på 5 af 14 nætter."),
            ReviewProposal(setting: .carbRatio, from: "18:00", to: "24:00", current: 12, proposed: 11.5, reason: "Høj efter aftensmaden."),
        ])
        XCTAssertEqual(review.droppedProposals, 1)
        XCTAssertEqual(review.other, ["Sensoren mangler målinger sidst på dagen."])
        XCTAssertNil(review.noProposalReason)
        XCTAssertNil(review.shownNoProposalReason)
    }

    func testAReviewWithNoProposalIsRead() async throws {
        let (client, _) = client([.answer(200, Self.noProposal)])
        let review = try await client.review(credentials: credentials, timezone: "Europe/Copenhagen", records: true)
        XCTAssertEqual(review.madeAt.timeIntervalSince1970, 1_797_240_615, accuracy: 0.001, "a time without fractions of a second")
        XCTAssertEqual(review.glucoseUnit, .mgdL)
        XCTAssertTrue(review.proposals.isEmpty)
        XCTAssertTrue(review.other.isEmpty)
        XCTAssertEqual(review.shownNoProposalReason, "Lows and highs fall in the same hours.")
    }

    func testNoReasonIsNullAbsentOrBlank() throws {
        func review(_ reason: String) throws -> LiveReview {
            let text = Self.noProposal.replacingOccurrences(of: #","noProposalReason":"Lows and highs fall in the same hours.""#, with: reason)
            return try XCTUnwrap(LiveReview.decode(Data(text.utf8)), reason)
        }
        XCTAssertNil(try review(#","noProposalReason":null"#).noProposalReason)
        XCTAssertNil(try review("").noProposalReason, "left out reads as none")
        let blank = try review(#","noProposalReason":"  ""#)
        XCTAssertEqual(blank.noProposalReason, "  ")
        XCTAssertNil(blank.shownNoProposalReason, "blanks are no reason to show")
    }

    func testAReasonIsNotShownBesideProposals() throws {
        let text = Self.twoProposals.replacingOccurrences(of: #""noProposalReason": null"#, with: #""noProposalReason": "None.""#)
        let review = try XCTUnwrap(LiveReview.decode(Data(text.utf8)))
        XCTAssertEqual(review.noProposalReason, "None.")
        XCTAssertNil(review.shownNoProposalReason)
    }

    func testWhatIsNotAReviewIsABadResponse() async {
        let broken: [(String, String)] = [
            ("not JSON", "oops"),
            ("an empty object", "{}"),
            ("a setting this build does not know", Self.twoProposals.replacingOccurrences(of: "carbRatio", with: "target")),
            ("a time that is no time", Self.twoProposals.replacingOccurrences(of: #""from": "03:00""#, with: #""from": "3""#)),
            ("a stretch that ends before it starts", Self.twoProposals.replacingOccurrences(of: #""to": "06:00""#, with: #""to": "02:00""#)),
            ("a value of zero", Self.twoProposals.replacingOccurrences(of: #""proposed": 0.4"#, with: #""proposed": 0"#)),
            ("a time that is no date", Self.twoProposals.replacingOccurrences(of: "2026-12-14T09:30:15.250Z", with: "yesterday")),
            ("a unit that is none", Self.twoProposals.replacingOccurrences(of: "mmolL", with: "mmol")),
            ("a fourth proposal", Self.noProposal.replacingOccurrences(
                of: #""proposals":[]"#,
                with: #""proposals":["# + Array(repeating: #"{"setting":"basal","from":"00:00","to":"03:00","current":1,"proposed":0.9,"reason":"x"}"#, count: 4).joined(separator: ",") + "]"
            )),
        ]
        for (what, body) in broken {
            let (client, _) = client([.answer(200, body)])
            do {
                _ = try await client.review(credentials: credentials, timezone: "UTC", records: true)
                XCTFail("\(what) should fail")
            } catch {
                XCTAssertEqual(error as? ReviewError, .badResponse, what)
            }
        }
    }

    func testTheClockIsHoursAndMinutesWithTheDaysEnd() {
        XCTAssertEqual(ReviewProposal.minutes("00:00"), 0)
        XCTAssertEqual(ReviewProposal.minutes("03:30"), 210)
        XCTAssertEqual(ReviewProposal.minutes("23:59"), 1439)
        XCTAssertEqual(ReviewProposal.minutes("24:00"), 1440)
        for wrong in ["24:01", "25:00", "12:60", "3:00", "03.00", "0300", "", "ab:cd", "03:00 "] {
            XCTAssertNil(ReviewProposal.minutes(wrong), wrong)
        }
    }

    func testTheReviewKeptOnThePhoneReadsBackTheSame() throws {
        for text in [Self.twoProposals, Self.noProposal] {
            let review = try XCTUnwrap(LiveReview.decode(Data(text.utf8)))
            let kept = review.encoded()
            XCTAssertEqual(LiveReview.decode(kept), review)
            // The same shape as the relay's answer, `null` for no reason included.
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: kept) as? [String: Any])
            XCTAssertEqual(Set(object.keys), [
                "madeAt", "days", "coveragePct", "glucoseUnit", "observations", "proposals", "droppedProposals", "other", "noProposalReason",
            ])
        }
        XCTAssertNil(LiveReview.decode(nil))
        XCTAssertNil(LiveReview.decode(Data()))
    }

    // MARK: - Errors

    func testEveryErrorCodeOfTheContract() async {
        let contract: [(Int, String, ReviewErrorCode)] = [
            (400, "validation", .validation),
            (401, "bad-device-secret", .badDeviceSecret),
            (403, "not-allowed", .notAllowed),
            (404, "off", .off),
            (409, "too-little-data", .tooLittleData),
            (422, "no-profile", .noProfile),
            (422, "nightscout-refused", .nightscoutRefused),
            (422, "nightscout-unreachable", .nightscoutUnreachable),
            (429, "rate-limited", .rateLimited),
            (429, "cap-reached", .capReached),
            (502, "ai-rejected", .aiRejected),
            (503, "ai-unavailable", .aiUnavailable),
        ]
        XCTAssertEqual(Set(contract.map(\.2)), Set(ReviewErrorCode.allCases), "every code, and no other")
        for (status, code, expected) in contract {
            XCTAssertEqual(expected.rawValue, code)
            let (client, _) = client([.answer(status, #"{"error":"\#(code)"}"#)])
            do {
                _ = try await client.review(credentials: credentials, timezone: "UTC", records: true)
                XCTFail("\(status) \(code) should fail")
            } catch {
                XCTAssertEqual(error as? ReviewError, .refused(expected), "\(status) \(code)")
            }
        }
    }

    func testAnAnswerWithoutAKnownCodeGoesByItsStatus() async {
        let cases: [(Int, String, ReviewError)] = [
            // A relay from before the review has no such address.
            (404, "", .refused(.off)),
            (401, "", .refused(.badDeviceSecret)),
            (403, "<html>", .refused(.notAllowed)),
            (409, "{}", .refused(.tooLittleData)),
            (422, #"{"error":"something-new"}"#, .refused(.nightscoutUnreachable)),
            (429, "", .refused(.rateLimited)),
            (400, #"{"error":"not-https"}"#, .refused(.validation)),
            (500, "oops", .status(500)),
            (502, "", .status(502)),
            (503, "", .status(503)),
        ]
        for (status, body, expected) in cases {
            let (client, _) = client([.answer(status, body)])
            do {
                _ = try await client.review(credentials: credentials, timezone: "UTC", records: true)
                XCTFail("\(status) should fail")
            } catch {
                XCTAssertEqual(error as? ReviewError, expected, "\(status) \(body)")
            }
        }
    }

    func testNoConnectionIsUnreachable() async {
        let (client, transport) = client([.fail])
        do {
            _ = try await client.review(credentials: credentials, timezone: "UTC", records: true)
            XCTFail("should fail")
        } catch {
            XCTAssertEqual(error as? ReviewError, .unreachable)
        }
        XCTAssertEqual(transport.requests.count, 1, "asked once: a review is never asked for again by itself")
    }

    // MARK: - How a proposal is written

    func testTheLineInDanishAndEnglish() {
        let basal = proposal(.basal, 0.45, 0.4)
        XCTAssertEqual(basal.line(glucoseUnit: .mmolL, language: .da, locale: da), "Basal 03:00–06:00: 0,45 → 0,40 E/t")
        XCTAssertEqual(basal.line(glucoseUnit: .mmolL, language: .en, locale: en), "Basal 03:00–06:00: 0.45 → 0.40 U/h")

        let ratio = proposal(.carbRatio, 12, 11.5, from: "18:00", to: "24:00")
        XCTAssertEqual(ratio.line(glucoseUnit: .mmolL, language: .da, locale: da), "Kulhydratforhold 18:00–24:00: 12,0 → 11,5 g/E")
        XCTAssertEqual(ratio.line(glucoseUnit: .mmolL, language: .en, locale: en), "Carb ratio 18:00–24:00: 12.0 → 11.5 g/U")

        let factor = proposal(.correctionFactor, 2.5, 2.7, from: "00:00", to: "24:00")
        XCTAssertEqual(factor.line(glucoseUnit: .mmolL, language: .da, locale: da), "Korrektionsfaktor 00:00–24:00: 2,5 → 2,7 mmol/L pr. E")
        XCTAssertEqual(factor.line(glucoseUnit: .mmolL, language: .en, locale: en), "Correction factor 00:00–24:00: 2.5 → 2.7 mmol/L per U")
        let inMgdl = proposal(.correctionFactor, 45, 48, from: "00:00", to: "24:00")
        XCTAssertEqual(inMgdl.line(glucoseUnit: .mgdL, language: .da, locale: da), "Korrektionsfaktor 00:00–24:00: 45 → 48 mg/dL pr. E")
        XCTAssertEqual(inMgdl.line(glucoseUnit: .mgdL, language: .en, locale: en), "Correction factor 00:00–24:00: 45 → 48 mg/dL per U")
    }

    func testTheUnits() {
        XCTAssertEqual(ReviewSetting.basal.unit(glucoseUnit: .mmolL, language: .da), "E/t")
        XCTAssertEqual(ReviewSetting.basal.unit(glucoseUnit: .mgdL, language: .en), "U/h")
        XCTAssertEqual(ReviewSetting.carbRatio.unit(glucoseUnit: .mmolL, language: .da), "g/E")
        XCTAssertEqual(ReviewSetting.carbRatio.unit(glucoseUnit: .mgdL, language: .en), "g/U")
        XCTAssertEqual(ReviewSetting.correctionFactor.unit(glucoseUnit: .mmolL, language: .da), "mmol/L pr. E")
        XCTAssertEqual(ReviewSetting.correctionFactor.unit(glucoseUnit: .mmolL, language: .en), "mmol/L per U")
        XCTAssertEqual(ReviewSetting.correctionFactor.unit(glucoseUnit: .mgdL, language: .da), "mg/dL pr. E")
        XCTAssertEqual(ReviewSetting.correctionFactor.unit(glucoseUnit: .mgdL, language: .en), "mg/dL per U")
    }

    func testBothValuesGetTheSameDecimalsAndNeverLookAlike() {
        func values(_ setting: ReviewSetting, _ current: Double, _ proposed: Double, unit: GlucoseUnit = .mmolL) -> [String] {
            let pair = proposal(setting, current, proposed).values(glucoseUnit: unit, locale: da)
            return [pair.current, pair.proposed]
        }
        XCTAssertEqual(values(.basal, 0.45, 0.4), ["0,45", "0,40"])
        XCTAssertEqual(values(.basal, 1, 1.1), ["1,00", "1,10"])
        // A pump with a finer step: the third decimal is shown for both, not rounded away.
        XCTAssertEqual(values(.basal, 0.45, 0.425), ["0,450", "0,425"])
        XCTAssertEqual(values(.basal, 0.452, 0.448), ["0,452", "0,448"])
        XCTAssertEqual(values(.carbRatio, 12, 11), ["12", "11"])
        XCTAssertEqual(values(.carbRatio, 12, 11.5), ["12,0", "11,5"])
        XCTAssertEqual(values(.carbRatio, 12.25, 11.5), ["12,25", "11,50"])
        XCTAssertEqual(values(.correctionFactor, 3, 2.7), ["3,0", "2,7"])
        XCTAssertEqual(values(.correctionFactor, 2.55, 2.3), ["2,55", "2,30"])
        XCTAssertEqual(values(.correctionFactor, 45, 48, unit: .mgdL), ["45", "48"])
        XCTAssertEqual(values(.correctionFactor, 45.5, 48, unit: .mgdL), ["45,5", "48,0"])
    }

    func testTheDaysEndIsWrittenAsItIs() {
        XCTAssertEqual(proposal(.basal, 0.5, 0.45, from: "21:00", to: "24:00").title(in: .da), "Basal 21:00–24:00")
        XCTAssertEqual(proposal(.carbRatio, 10, 9, from: "00:00", to: "06:30").title(in: .en), "Carb ratio 00:00–06:30")
    }
}
