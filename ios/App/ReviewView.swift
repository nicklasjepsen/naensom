import FollowCore
import SwiftUI

/// The advisory review, behind its own round button on the main screen (plan
/// 2026-12-14-ios-advisory-review §1, §6): the last review with when it was made, and a button to
/// ask for a new one. A review has three parts: what the numbers show, proposed changes to pump
/// settings, and other things to look at.
///
/// It shows what the relay answered and nothing else. A proposal's two values are written by code
/// from the figures the relay checked (`ReviewProposal.values`), never taken from the model's
/// text. The screen must not look more certain than a proposal is: no ticks, no colour for more or
/// less, and the standing text is there with every review. Nothing here changes a pump or a site,
/// and nothing is a dose to give now (`CLAUDE.md`, hard rules).
struct ReviewView: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @EnvironmentObject private var review: ReviewController
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Group {
                    if review.consented {
                        content
                    } else {
                        ReviewConsent { review.consent() }
                    }
                }
                .padding()
            }
            .navigationTitle(L("review.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("common.done")) { dismiss() }
                }
            }
        }
        .environment(\.locale, AppLanguage.locale)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let last = review.last {
                ReviewMade(review: last)
            } else {
                Text(L("review.intro"))
            }
            ask
            if let last = review.last {
                StandingText(days: last.days, hasProposals: !last.proposals.isEmpty)
                if !last.observations.isEmpty {
                    ReviewTexts(title: L("review.observations"), texts: last.observations)
                }
                ReviewProposals(review: last)
                if !last.other.isEmpty {
                    ReviewTexts(title: L("review.other"), texts: last.other)
                }
            }
            if follow.source?.isDemo == true {
                Label(L("review.demo"), systemImage: "theatermasks")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The button, and under it what is happening or why the last request gave nothing.
    private var ask: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                app.askForReview()
            } label: {
                Text(review.last == nil ? L("review.ask") : L("review.askAgain"))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(review.asking)
            if review.asking {
                HStack(alignment: .top, spacing: 10) {
                    ProgressView()
                    Text(L("review.waiting"))
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            } else if let error = review.error {
                Label(Self.describe(error), systemImage: "info.circle")
            }
        }
    }

    /// Every way a request can give no review, in plain words. Never the relay's own text.
    static func describe(_ error: ReviewError) -> String {
        switch error {
        case .refused(.tooLittleData): return L("review.error.tooLittleData")
        case .refused(.capReached): return L("review.error.capReached")
        case .refused(.noProfile): return L("review.error.noProfile")
        case .refused(.notAllowed), .refused(.off): return L("review.error.notOpen")
        case .refused(.validation), .refused(.badDeviceSecret), .refused(.nightscoutRefused), .refused(.nightscoutUnreachable),
             .refused(.rateLimited), .refused(.aiRejected), .refused(.aiUnavailable), .unreachable, .status, .badResponse:
            return L("review.error.later")
        }
    }
}

/// Asked once, before the first request: what a review is, and what is sent where.
private struct ReviewConsent: View {
    let agree: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(L("review.consent.title"))
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(L("review.consent.what"))
            Text(L("review.consent.sent"))
            Button(action: agree) {
                Text(L("review.consent.ok"))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// "Lavet i går", the day and time under it, and what it was made from. Drawn again every minute,
/// so "for 2 minutter siden" stays true while the sheet is open.
private struct ReviewMade: View {
    let review: LiveReview

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            VStack(alignment: .leading, spacing: 4) {
                Text(L("review.made", Self.ago(review.madeAt, now: context.date)))
                    .font(.headline)
                Group {
                    Text(Self.time(review.madeAt, now: context.date))
                    Text(L("review.basis", review.days, review.coveragePct))
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
        }
    }

    private static func ago(_ date: Date, now: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = AppLanguage.locale
        formatter.dateTimeStyle = .named
        // A clock a little behind the relay's never makes it "in 10 seconds".
        return formatter.localizedString(for: min(date, now), relativeTo: now)
    }

    /// "14. december kl. 14.32", with the year when it is not this one.
    private static func time(_ date: Date, now: Date) -> String {
        let format = Date.FormatStyle.dateTime.day().month(.wide).hour().minute().locale(AppLanguage.locale)
        let thisYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
        return date.formatted(thisYear ? format : format.year())
    }
}

/// The text that stands with every review, in the body size and the plain text colour: that an
/// AI model made it, that it is a proposal to go through with the diabetes team, and that nothing
/// is changed. With proposals it also says what to check first: the values "today" are the
/// profile as the site has it, which can be behind the pump.
private struct StandingText: View {
    let days: Int
    let hasProposals: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("review.standing.proposal", days))
            if hasProposals {
                Text(L("review.standing.check"))
            }
        }
        .font(.body)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(0.3), lineWidth: 1))
        .accessibilityElement(children: .combine)
    }
}

/// A part of the review that is sentences: what the numbers show, and other things to look at.
private struct ReviewTexts: View {
    let title: String
    let texts: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(texts.enumerated()), id: \.offset) { _, text in
                Text(text)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }
}

/// The proposed changes, at most three: each with the setting and its hours, the value today and
/// the proposed one side by side in the same weight and colour, and the model's reason under
/// them. With none, why (when the review says) or that there is none this time; and how many the
/// relay's checks left out.
private struct ReviewProposals: View {
    let review: LiveReview

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L("review.proposals"))
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(review.proposals.enumerated()), id: \.offset) { index, proposal in
                if index > 0 { Divider() }
                ProposalRow(proposal: proposal, unit: review.glucoseUnit)
            }
            if review.proposals.isEmpty {
                Text(review.shownNoProposalReason ?? L("review.noProposal"))
            }
            if review.droppedProposals > 0 {
                if !review.proposals.isEmpty { Divider() }
                Text(review.droppedProposals == 1 ? L("review.dropped.one", review.droppedProposals) : L("review.dropped.many", review.droppedProposals))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }
}

private struct ProposalRow: View {
    let proposal: ReviewProposal
    let unit: GlucoseUnit

    var body: some View {
        let language = AppLanguage.current
        let title = proposal.title(in: language)
        let values = proposal.values(glucoseUnit: unit, locale: AppLanguage.locale)
        let unitText = proposal.setting.unit(glucoseUnit: unit, language: language)
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title)
                    .fontWeight(.semibold)
                HStack(alignment: .lastTextBaseline, spacing: 12) {
                    value(L("review.proposal.today"), values.current)
                    Image(systemName: "arrow.right")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    value(L("review.proposal.proposed"), values.proposed, unit: unitText)
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(L("review.proposal.spoken", title, values.current, values.proposed, unitText))
            Text(proposal.reason)
        }
    }

    /// "I dag" over "0,45": the two values look alike, so neither reads as the better one. The
    /// unit follows the second.
    private func value(_ label: String, _ number: String, unit: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(number)
                    .font(.title3.weight(.semibold))
                    .monospacedDigit()
                if let unit {
                    Text(unit)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}
