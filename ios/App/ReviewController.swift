import Combine
import FollowCore
import Foundation
import os
import UIKit

/// What the advisory review keeps on this phone; "Remove this phone" takes all of it away.
/// The relay keeps no review, so the copy here is the only one.
enum ReviewStore {
    private static let onKey = "review.on"
    /// A new key since the OK also covers the records themselves (2026-12-15): an OK given to the
    /// earlier text, figures only, does not count, so the screen is shown once more.
    private static let consentKey = "review.consented.records"
    private static let earlierConsentKey = "review.consented"
    private static let lastKey = "review.last"

    /// The app's own defaults: the widget extension has no use for these two.
    private static var own: UserDefaults { .standard }

    /// What the relay's last register answer said: the review is open for the followed site.
    static var isOn: Bool {
        get { own.bool(forKey: onKey) }
        set { own.set(newValue, forKey: onKey) }
    }

    /// The user's OK to what a request sends where, given once before the first request: the 14
    /// days' readings and pump records go to the AI service.
    static var consented: Bool {
        get { own.bool(forKey: consentKey) }
        set { own.set(newValue, forKey: consentKey) }
    }

    /// The newest review, in the app group beside the settings, in the relay's own shape.
    static var last: LiveReview? {
        get { LiveReview.decode(ThresholdStore.defaults.data(forKey: lastKey)) }
        set {
            if let newValue {
                ThresholdStore.defaults.set(newValue.encoded(), forKey: lastKey)
            } else {
                ThresholdStore.defaults.removeObject(forKey: lastKey)
            }
        }
    }

    static func clear() {
        own.removeObject(forKey: onKey)
        own.removeObject(forKey: consentKey)
        own.removeObject(forKey: earlierConsentKey)
        ThresholdStore.defaults.removeObject(forKey: lastKey)
    }
}

/// The advisory review (plan 2026-12-14-ios-advisory-review §6): asks the relay for one when the
/// user does, and keeps the newest. It only shows what the relay answered: nothing here works out
/// a figure, and nothing is sent to a pump or a site. Held by `AppModel`, not by the screen, so a
/// request that takes two minutes is not lost when the sheet is closed meanwhile.
@MainActor
final class ReviewController: ObservableObject {
    @Published private(set) var last: LiveReview? = ReviewStore.last
    @Published private(set) var consented = ReviewStore.consented
    @Published private(set) var asking = false
    /// Why the last request gave no review; nil once one is asked for again or arrives.
    @Published private(set) var error: ReviewError?

    private let client = RelayClient(transport: URLSessionTransport())
    private let logger = Logger(subsystem: "ninja.jepsen.naensom", category: "review")
    /// Bumped by "Remove this phone", so an answer for the site that was removed never lands.
    private var generation = 0

    func consent() {
        consented = true
        ReviewStore.consented = true
    }

    /// One request, never repeated by itself: the relay counts each against the day's few. Answers
    /// what went wrong, or nil when the review arrived (or nothing was asked).
    @discardableResult
    func ask() async -> ReviewError? {
        guard consented, !asking else { return nil }
        guard let credentials = RelayCredentialStore.read() else {
            // Not registered yet: the relay would not know this phone.
            error = .refused(.badDeviceSecret)
            return error
        }
        asking = true
        error = nil
        let asked = generation
        // A short look at another app should not cost the request: iOS gives about half a minute.
        let background = UIApplication.shared.beginBackgroundTask(withName: "review")
        defer { UIApplication.shared.endBackgroundTask(background) }

        let failure: ReviewError?
        do {
            // `consented` is the OK to the records: nothing is asked without it (the guard above).
            let review = try await client.review(credentials: credentials, timezone: TimeZone.current.identifier, records: consented)
            guard asked == generation else { return nil }
            last = review
            ReviewStore.last = review
            failure = nil
            logger.notice("review received")
        } catch {
            guard asked == generation else { return nil }
            failure = error as? ReviewError ?? .unreachable
            // The code only: never a text, a figure or the address.
            logger.error("review failed: \(String(describing: failure), privacy: .public)")
        }
        error = failure
        asking = false
        return failure
    }

    /// "Remove this phone": the review, the OK and anything on its way.
    func clear() {
        generation += 1
        asking = false
        error = nil
        last = nil
        consented = false
        ReviewStore.clear()
    }
}
