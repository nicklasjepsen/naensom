import FollowCore
import SwiftUI

/// The main screen (plan §1, §3): the value in its colour with arrow, change and age; the curve;
/// the Live Activity's state. Every value is shown with its age, and colour is never the only
/// signal: a stale reading also says so in words.
struct MainView: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @EnvironmentObject private var live: LiveActivityController
    @EnvironmentObject private var relay: RelaySync
    @State private var showSettings = false
    @State private var showHistory = false
    @State private var showReview = false
    /// True while a finger is moving along the curve, so the page stays put under it.
    @State private var scrubbing = false
    /// The reading picked on the curve. Held, not observed: only the curve redraws when it changes.
    @State private var curveSelection = CurveSelection()
    /// Time in target under the value, opened and closed by a tap on the value; kept between launches.
    @AppStorage("main.showRangeSummary") private var showRangeSummary = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    // The name as the brand writes it, lower case and larger than a navigation
                    // title, in the value's rounded face.
                    HStack(alignment: .center) {
                        Text(verbatim: "nænsom")
                            .font(.system(size: 44, weight: .bold, design: .rounded))
                            .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 12)
                        PumpBatteryBadge()
                    }
                    ReadingHeader(showRangeSummary: $showRangeSummary)
                    if showRangeSummary, follow.latest != nil {
                        RangeSummaryCard()
                    }
                    LiveActivityBanner()
                    PumpStatusSection()
                    CurveSection(scrubbing: $scrubbing, selection: curveSelection)
                    PumpChangesSection()
                    if follow.source?.isDemo == true {
                        Label(L("main.demo"), systemImage: "theatermasks")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Text(L("disclaimer"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding()
                // Room to scroll the last lines clear of the buttons.
                .padding(.bottom, FloatingButton.size + 12)
            }
            .scrollDisabled(scrubbing)
            // No navigation bar: it held only the settings button and pushed everything down.
            .toolbar(.hidden, for: .navigationBar)
            // The days gone by have their own view behind the calendar button, so this screen
            // stays about now. The review has its own button too, only while the relay says it is
            // open for this site (`RelaySync.reviewOn`).
            .overlay(alignment: .bottomTrailing) {
                HStack(spacing: 12) {
                    if relay.reviewOn {
                        FloatingButton(symbol: "text.magnifyingglass", label: L("review.title")) { showReview = true }
                    }
                    FloatingButton(symbol: "calendar", label: L("history.title")) { showHistory = true }
                    FloatingButton(symbol: "gearshape", label: L("settings.title")) { showSettings = true }
                }
                .padding(.trailing, 16)
                .padding(.bottom, 8)
            }
            .refreshable { await follow.refresh() }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .sheet(isPresented: $showHistory) { DayHistoryView() }
            .sheet(isPresented: $showReview) { ReviewView() }
        }
        // A tap anywhere but on the curve puts the picked reading away.
        .hidesCurveSelection(curveSelection)
        .task(id: follow.sourceKey) { await follow.refreshWhileVisible() }
    }
}

/// The review, history and settings, as round buttons floating over the bottom corner of the screen, where a
/// thumb reaches them and they take no room from the content. Glass where the system has it
/// (iOS 26), otherwise the system's thin material.
private struct FloatingButton: View {
    static let size: CGFloat = 52
    let symbol: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 21, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(width: Self.size, height: Self.size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .modifier(FloatingSurface())
        .accessibilityLabel(label)
    }
}

private struct FloatingSurface: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: .circle)
        } else {
            content
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.15), radius: 8, y: 2)
        }
    }
}

/// The value, arrow, unit, change and age. Re-rendered every 15 seconds so the age and the
/// stale state stay true between readings. A tap on it opens time in target for the hours the
/// curve shows, right under it, and a second tap closes it; the value itself never goes away.
private struct ReadingHeader: View {
    @EnvironmentObject private var follow: FollowModel
    @Binding var showRangeSummary: Bool

    var body: some View {
        if let latest = follow.latest {
            TimelineView(.periodic(from: .now, by: 15)) { context in
                content(latest, now: context.date)
            }
        } else if let error = follow.error {
            Label(error.message(in: AppLanguage.current), systemImage: "exclamationmark.triangle")
                .foregroundStyle(.orange)
        } else {
            HStack(spacing: 10) {
                ProgressView()
                Text(L("main.loading")).foregroundStyle(.secondary)
            }
        }
    }

    private func content(_ latest: Reading, now: Date) -> some View {
        let unit = follow.settings.unit
        let stale = Glucose.isStale(latest, now: now)
        let colour = Glucose.color(latest, thresholds: follow.thresholds, now: now).color
        let value = Glucose.format(latest.mgdl, unit: unit, locale: AppLanguage.locale)
        let arrow = Glucose.arrow(latest.direction)
        let age = Glucose.ageText(latest, now: now, language: AppLanguage.current)
        let delta = Glucose.formatDelta(latest, previous: follow.previous, unit: unit, locale: AppLanguage.locale)
        return Button {
            withAnimation(.easeInOut(duration: 0.2)) { showRangeSummary.toggle() }
        } label: {
            header(value: arrow.isEmpty ? value : "\(value) \(arrow)", unit: unit, colour: colour, age: age, delta: delta, stale: stale)
        }
        .buttonStyle(.plain)
        .accessibilityHint(showRangeSummary ? L("range.hide") : L("range.show"))
    }

    private func header(value: String, unit: GlucoseUnit, colour: Color, age: String, delta: String?, stale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(value)
                    .font(.system(size: 64, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(colour)
                Text(unit.label)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                // The same small arrow as the rows under "Skift": this opens and closes.
                Image(systemName: showRangeSummary ? "chevron.up" : "chevron.down")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
            HStack(spacing: 6) {
                Text(age)
                if let delta {
                    Text("·")
                    Text(delta).monospacedDigit()
                }
            }
            .font(.title3)
            .foregroundStyle(.secondary)
            if stale {
                Label(L("main.stale"), systemImage: "clock.badge.exclamationmark")
                    .font(.callout.weight(.medium))
                    .foregroundStyle(.secondary)
            }
            if let error = follow.error {
                Label(error.message(in: AppLanguage.current), systemImage: "wifi.exclamationmark")
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// "Live Activity stopped, tap to restart" (plan §4 fallback) when it should be running and is not:
/// it ended after 8 hours without a push-to-start, or it was swiped away.
private struct LiveActivityBanner: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @EnvironmentObject private var live: LiveActivityController

    var body: some View {
        let status = LiveActivitySync.status(wanted: follow.settings.liveActivityOn, running: live.isRunning)
        VStack(alignment: .leading, spacing: 6) {
            if status == .stopped, !app.startingActivity, follow.latest != nil {
                Button {
                    Task { await app.startActivity() }
                } label: {
                    Label(L("main.liveStopped"), systemImage: "arrow.clockwise")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
            }
            if let error = live.error {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }
        }
    }
}

/// "Skift": when the reservoir, the site and the sensor are next due, in plain words ("Skiftes om 1 dag").
/// Tapping a part shows when the pump recorded the last change, when the next is due, and how many
/// days it lasts. Shown only once the site has sent a change; past due reads in the plain text
/// colour with a clock symbol, a reminder and not an alarm. With the change reminders on, a part
/// that is due can be put off from here too ("Påmind mig igen"), like on its notification. The
/// sensor has a grace period ("Ekstra tid efter udløb"): from its due time until that is over it
/// reads "Udløbet, stopper om 11 timer", and its detail says how long it works.
private struct PumpChangesSection: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @ObservedObject private var reminders = ChangeReminderController.shared
    @State private var open: PumpPart?

    var body: some View {
        if let changes = follow.pumpChanges, !changes.isEmpty {
            TimelineView(.periodic(from: .now, by: 60)) { context in
                VStack(alignment: .leading, spacing: 0) {
                    Text(L("changes.title"))
                        .font(.headline)
                        .padding(.bottom, 4)
                    ForEach(PumpPart.allCases, id: \.self) { part in
                        if part != .cartridge { Divider() }
                        row(part, lastAt: changes[part], now: context.date)
                    }
                    Text(L("changes.fromPump"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.top, 6)
                }
                .padding(14)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
            }
        }
    }

    @ViewBuilder
    private func row(_ part: PumpPart, lastAt: Date?, now: Date) -> some View {
        let days = follow.settings.days(for: part)
        let times = follow.settings.times(for: part, lastAt: lastAt)
        let dueAt = times.dueAt
        let endsAt = times.endsAt
        let countdown = PumpCountdown.to(dueAt, now: now, endsAt: endsAt)
        let expanded = open == part
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { open = expanded ? nil : part }
            } label: {
                HStack(alignment: .firstTextBaseline) {
                    Text(Self.name(part)).fontWeight(.semibold)
                    Spacer(minLength: 12)
                    if countdown.isPastDue {
                        Image(systemName: "clock.badge.exclamationmark").foregroundStyle(.secondary)
                    }
                    Text(countdown.text(in: AppLanguage.current))
                        .fontWeight(countdown.isPastDue ? .semibold : .regular)
                        .foregroundStyle(countdown.isPastDue ? Color.primary : Color.secondary)
                        .multilineTextAlignment(.trailing)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(L("changes.hint"))
            if expanded {
                Group {
                    if let lastAt {
                        Text(L("changes.last", Self.time(lastAt)))
                    } else {
                        Text(L("changes.noneYet"))
                    }
                    if let dueAt {
                        Text(L("changes.next", Self.time(dueAt)))
                    }
                    if let endsAt {
                        Text(L("changes.ends", Self.time(endsAt)))
                    }
                    // A menu picker outside a Form shows only its value, so the label is its own text.
                    HStack(spacing: 6) {
                        Text(L("changes.lasts"))
                        Picker(L("changes.lasts"), selection: Binding(get: { days }, set: { app.setChangeDays($0, for: part) })) {
                            ForEach(Array(PumpCountdown.dayChoices), id: \.self) { n in
                                Text(n == 1 ? L("changes.day", n) : L("changes.days", n)).tag(n)
                            }
                        }
                        .pickerStyle(.menu)
                        .labelsHidden()
                    }
                    if part == .sensor {
                        let grace = follow.settings.sensorGraceHours
                        HStack(spacing: 6) {
                            Text(L("changes.grace"))
                            Picker(L("changes.grace"), selection: Binding(get: { grace }, set: { app.setSensorGraceHours($0) })) {
                                // A value another build stored is offered beside the two choices.
                                ForEach(Array(Set(PumpCountdown.graceChoices + [grace])).sorted(), id: \.self) { n in
                                    Text(n == 0 ? L("changes.grace.none") : (n == 1 ? L("changes.hour", n) : L("changes.hours", n))).tag(n)
                                }
                            }
                            .pickerStyle(.menu)
                            .labelsHidden()
                        }
                    }
                    if follow.settings.changeRemindersActive, follow.source?.isDemo == false, countdown.isPastDue {
                        if let snooze = reminders.snoozes[part], snooze.holds(for: lastAt, now: now) {
                            Text(L("changes.snoozed", Self.time(snooze.until)))
                        }
                        Menu(L("changes.snooze")) {
                            ForEach(ChangeSnoozeChoice.allCases, id: \.self) { choice in
                                Button(ChangeReminderController.label(choice)) { app.snoozeChange(part, for: choice) }
                            }
                        }
                        .foregroundStyle(.tint)
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(.bottom, 8)
            }
        }
    }

    private static func name(_ part: PumpPart) -> String {
        switch part {
        case .cartridge: return L("changes.cartridge")
        case .cannula: return L("changes.cannula")
        case .sensor: return L("changes.sensor")
        }
    }

    private static func time(_ date: Date) -> String { ChangeReminderController.time(date) }
}

/// The 3/6/12/24-hour curve with the window picker.
private struct CurveSection: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @Binding var scrubbing: Bool
    let selection: CurveSelection

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker(L("main.window"), selection: Binding(get: { follow.settings.curveWindow }, set: {
                // Another stretch of time is another curve: the picked reading goes with the old one.
                selection.at = nil
                app.setCurveWindow($0)
            })) {
                ForEach(CurveWindow.allCases, id: \.self) { window in
                    Text(L("main.window.hours", window.hours)).tag(window)
                }
            }
            .pickerStyle(.segmented)
            TimelineView(.periodic(from: .now, by: 60)) { context in
                let window = follow.settings.curveWindow
                CurveChart(
                    points: ReadingHistory.points(follow.readings, window: window, now: context.date),
                    start: context.date.addingTimeInterval(-window.duration),
                    end: context.date,
                    axisStrideHours: window.axisStrideHours,
                    thresholds: follow.thresholds,
                    unit: follow.settings.unit,
                    label: L("main.curve", window.hours),
                    scrubbing: $scrubbing,
                    selection: selection
                )
            }
        }
    }
}
