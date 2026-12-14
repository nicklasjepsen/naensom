import FollowCore
import SwiftUI

/// One day as it was read from the site: its readings, and its insulin records when the site
/// gave them (nil for a token without access to treatments).
private struct DayData {
    let day: DateInterval
    let readings: [Reading]
    let records: PumpRecords?
}

/// The days gone by, behind the calendar button on the main screen: one day at a time, chosen
/// with the arrows or in a calendar. The day's curve from midnight to midnight, its time in
/// target, the insulin the day's records add up to (bolus, basal and the two together) and every
/// bolus with its time. Today is there too, as far as it has come.
///
/// Figures about the past, read from the site and shown as they are: what was given, never what
/// to give (`CLAUDE.md`, hard rules). The main screen is about now and shows none of this.
struct DayHistoryView: View {
    @EnvironmentObject private var follow: FollowModel
    @Environment(\.dismiss) private var dismiss
    /// The start of the chosen day, in the phone's calendar and time zone.
    @State private var day = Calendar.current.startOfDay(for: Date())
    @State private var showCalendar = false
    /// The days read while the view is open. A day gone by is read once; today again each time
    /// it is chosen.
    @State private var loaded: [Date: DayData] = [:]
    @State private var failed: NightscoutError?
    @State private var attempt = 0
    /// True while a finger is moving along the curve, so the page stays put under it.
    @State private var scrubbing = false
    /// The reading picked on the curve. Held, not observed: only the curve redraws when it changes.
    @State private var curveSelection = CurveSelection()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    DayBar(day: $day, showCalendar: $showCalendar)
                    if showCalendar {
                        calendar
                    }
                    if let data = loaded[day] {
                        DayContent(data: data, scrubbing: $scrubbing, selection: curveSelection)
                            .id(day)
                    } else if let failed {
                        VStack(alignment: .leading, spacing: 12) {
                            Label(failed.message(in: AppLanguage.current), systemImage: "wifi.exclamationmark")
                                .foregroundStyle(.orange)
                            Button(L("history.retry")) { attempt += 1 }
                        }
                    } else {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(L("main.loading")).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 240)
                    }
                    if follow.source?.isDemo == true {
                        Label(L("main.demo"), systemImage: "theatermasks")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding()
            }
            .scrollDisabled(scrubbing)
            .navigationTitle(L("history.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("common.done")) { dismiss() }
                }
            }
        }
        // A tap anywhere but on the curve puts the picked reading away, and so does another day.
        .hidesCurveSelection(curveSelection)
        .onChange(of: day) { curveSelection.at = nil }
        .environment(\.locale, AppLanguage.locale)
        .task(id: "\(day.timeIntervalSince1970)-\(attempt)") { await load() }
    }

    /// The month as a calendar, today and back. Picking a day closes it.
    private var calendar: some View {
        DatePicker(
            L("history.pickDay"),
            selection: Binding(
                get: { day },
                set: { picked in
                    day = Calendar.current.startOfDay(for: picked)
                    withAnimation(.easeInOut(duration: 0.2)) { showCalendar = false }
                }
            ),
            in: ...Date(),
            displayedComponents: .date
        )
        .datePickerStyle(.graphical)
        .labelsHidden()
        .padding(.horizontal, 8)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    /// Reads the chosen day: the readings, and beside them the insulin records. Without the
    /// readings the day shows the error; without the records it shows the readings alone.
    @MainActor
    private func load() async {
        let chosen = day
        guard let source = follow.source, let interval = Calendar.current.dateInterval(of: .day, for: chosen) else { return }
        failed = nil
        if loaded[chosen] != nil, !Calendar.current.isDateInToday(chosen) { return }
        let now = Date()
        let feed = follow.feed
        async let records = try? feed.pumpRecords(source, day: interval, now: now)
        do {
            let readings = try await feed.readings(source, day: interval, now: now)
            let found = await records
            guard !Task.isCancelled else { return }
            loaded[chosen] = DayData(day: interval, readings: readings, records: found)
        } catch {
            _ = await records
            // Another day was chosen meanwhile, or a copy from before is still there to show.
            guard !Task.isCancelled, loaded[chosen] == nil else { return }
            failed = error as? NightscoutError ?? .unreachable
        }
    }
}

/// "‹  Mandag den 30. november  ›": a day back, the day itself (a tap opens the calendar), a day
/// forward. There is no day after today.
private struct DayBar: View {
    @Binding var day: Date
    @Binding var showCalendar: Bool

    var body: some View {
        HStack(spacing: 8) {
            step("chevron.left", L("history.previous"), by: -1)
            Button {
                withAnimation(.easeInOut(duration: 0.2)) { showCalendar.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Text(Self.title(day))
                        .font(.headline)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    Image(systemName: showCalendar ? "chevron.up" : "chevron.down")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(L("history.pickDay"))
            step("chevron.right", L("history.next"), by: 1)
                .disabled(Calendar.current.isDateInToday(day))
        }
    }

    private func step(_ symbol: String, _ label: String, by days: Int) -> some View {
        Button {
            guard let next = Calendar.current.date(byAdding: .day, value: days, to: day) else { return }
            day = Calendar.current.startOfDay(for: next)
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
    }

    /// "I dag, 1. december", "I går, 30. november", otherwise the weekday with the date, and the
    /// year when it is not this one.
    static func title(_ day: Date) -> String {
        let calendar = Calendar.current
        let locale = AppLanguage.locale
        let date = day.formatted(.dateTime.day().month(.wide).locale(locale))
        if calendar.isDateInToday(day) { return "\(L("history.today")), \(date)" }
        if calendar.isDateInYesterday(day) { return "\(L("history.yesterday")), \(date)" }
        let thisYear = calendar.isDate(day, equalTo: Date(), toGranularity: .year)
        let format = Date.FormatStyle.dateTime.weekday(.wide).day().month(.wide).locale(locale)
        let text = day.formatted(thisYear ? format : format.year())
        return text.prefix(1).uppercased(with: locale) + text.dropFirst()
    }
}

/// What one day shows, top to bottom: the curve, time in target, the insulin, the boluses.
private struct DayContent: View {
    @EnvironmentObject private var follow: FollowModel
    let data: DayData
    @Binding var scrubbing: Bool
    let selection: CurveSelection

    var body: some View {
        let now = Date()
        let points = ReadingHistory.points(data.readings, day: data.day)
        let insulin = data.records.map { InsulinDay($0, day: data.day, now: now) }
        let ticks = Array(Set(insulin?.boluses.map(\.at) ?? [])).sorted()
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                CurveChart(
                    points: points,
                    start: data.day.start,
                    end: data.day.end,
                    axisStrideHours: 3,
                    thresholds: follow.thresholds,
                    unit: follow.settings.unit,
                    label: L("history.curve"),
                    emptyText: L("history.empty"),
                    ticks: ticks,
                    scrubbing: $scrubbing,
                    selection: selection
                )
                if !ticks.isEmpty {
                    Text(L("history.curve.boluses"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            if !points.isEmpty {
                RangeSummaryPanel(
                    title: L("history.range.title"),
                    summary: RangeSummary(data.readings, day: data.day, thresholds: follow.thresholds, now: now)
                )
            }
            if let insulin, !insulin.isEmpty {
                InsulinCard(insulin: insulin, isToday: data.day.contains(now))
                if !insulin.boluses.isEmpty {
                    BolusList(boluses: insulin.boluses)
                }
            }
        }
    }
}

/// The units a figure is in, after its number: "2,40 E" in Danish, "2.40 U" in English.
private func unitsText(_ units: Double) -> String {
    "\(PumpStatus.formatUnits(units, locale: AppLanguage.locale)) \(PumpStatus.unitLabel(AppLanguage.current))"
}

/// The day's insulin: bolus and basal together as the large figure, a bar split between the two,
/// and each by itself. Where the site has no basal the pump itself recorded, the boluses alone,
/// and said so. Colour is never the only signal: every share is also a figure with its name. A
/// day whose basal records leave part of it out says how much time they cover, and today says
/// how far the records reach.
private struct InsulinCard: View {
    let insulin: InsulinDay
    let isToday: Bool

    private static let bolusColour = Color.primary.opacity(0.7)
    private static let basalColour = Color.primary.opacity(0.28)

    var body: some View {
        let number = PumpStatus.formatUnits(insulin.totalUnits, locale: AppLanguage.locale)
        let what = insulin.basalUnits == nil ? L("history.insulin.bolusOnly") : L("history.insulin.total")
        VStack(alignment: .leading, spacing: 12) {
            Text(L("history.insulin.title"))
                .font(.headline)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(number)
                    .font(.system(size: 40, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                Text(PumpStatus.unitLabel(AppLanguage.current))
                    .font(.title3)
                    .foregroundStyle(.secondary)
                Text(what)
                    .font(.title3)
                Spacer(minLength: 12)
                if insulin.basalUnits == nil {
                    Text(Self.count(insulin.boluses.count))
                        .foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(L("pump.units.spoken", number)) \(what)")
            if let basal = insulin.basalUnits {
                if insulin.totalUnits > 0 {
                    SplitBar(fraction: insulin.bolusFraction, first: Self.bolusColour, second: Self.basalColour)
                        .frame(height: 12)
                        .accessibilityHidden(true)
                }
                VStack(spacing: 6) {
                    row(L("history.insulin.bolus"), detail: Self.count(insulin.boluses.count), units: insulin.bolusUnits, colour: Self.bolusColour)
                    row(L("history.insulin.basal"), detail: nil, units: basal, colour: Self.basalColour)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(L("history.insulin.source"))
                if isToday, let until = insulin.recordedUntil {
                    Text(L("history.insulin.soFar", until.formatted(.dateTime.hour().minute().locale(AppLanguage.locale))))
                } else if insulin.basalUnits != nil, !insulin.isBasalComplete {
                    Text(L("history.insulin.partial", RangeSummary.durationText(insulin.basalCovered, language: AppLanguage.current)))
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    /// "■ Bolus   7 bolusser   4,78 E"
    private func row(_ name: String, detail: String?, units: Double, colour: Color) -> some View {
        HStack(alignment: .firstTextBaseline) {
            RoundedRectangle(cornerRadius: 2.5)
                .fill(colour)
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)
            Text(name)
            Spacer(minLength: 12)
            if let detail {
                Text(detail).foregroundStyle(.secondary)
            }
            Text(unitsText(units))
                .fontWeight(.semibold)
                .frame(minWidth: 72, alignment: .trailing)
        }
        .font(.subheadline)
        .monospacedDigit()
        .accessibilityElement(children: .combine)
    }

    private static func count(_ boluses: Int) -> String {
        boluses == 1 ? L("history.boluses.one", boluses) : L("history.boluses.many", boluses)
    }
}

/// One bar in two parts, the first as wide as its share.
private struct SplitBar: View {
    let fraction: Double
    let first: Color
    let second: Color
    private static let gap: CGFloat = 2

    var body: some View {
        GeometryReader { geometry in
            let share = min(max(fraction, 0), 1)
            let both = share > 0 && share < 1
            let width = max(0, geometry.size.width - (both ? Self.gap : 0))
            HStack(spacing: Self.gap) {
                if share > 0 {
                    Rectangle().fill(first).frame(width: width * share)
                }
                if share < 1 {
                    Rectangle().fill(second).frame(width: width * (1 - share))
                }
            }
            .clipShape(Capsule())
        }
    }
}

/// Every bolus of the day, oldest first: its time, the carbohydrate the pump was given with it or
/// what kind it was, and the units delivered.
private struct BolusList: View {
    let boluses: [PumpBolus]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(L("history.boluses.title"))
                .font(.headline)
                .padding(.bottom, 4)
            ForEach(Array(boluses.enumerated()), id: \.offset) { index, bolus in
                if index > 0 { Divider() }
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(bolus.at, format: .dateTime.hour().minute())
                        .foregroundStyle(.secondary)
                    if let detail = Self.detail(bolus) {
                        Text(detail)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 12)
                    Text(unitsText(bolus.units))
                        .fontWeight(.semibold)
                }
                .font(.subheadline)
                .monospacedDigit()
                .frame(minHeight: 36)
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    /// "40 g kulhydrat", "Automatisk", or both with a dot between; nil when there is neither.
    private static func detail(_ bolus: PumpBolus) -> String? {
        var parts: [String] = []
        switch bolus.kind {
        case .automatic: parts.append(L("history.bolus.automatic"))
        case .extended: parts.append(L("history.bolus.extended"))
        case .plain: break
        }
        if let carbs = bolus.carbs { parts.append(L("history.bolus.carbs", carbs)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}
