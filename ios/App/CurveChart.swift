import Charts
import FollowCore
import SwiftUI

/// One dot per reading, coloured by its band; the target range as a faint green band and the
/// urgent values as faint dashed lines. The x axis is the time of day.
///
/// Shared by the main screen (the last hours up to now) and the day view (one calendar day, with a
/// short tick along the bottom at each of `ticks`).
///
/// A finger anywhere on the curve picks the reading straight above or below it: sliding sideways
/// moves from reading to reading, each with its exact value and time and a light tick from the
/// phone, and the page does not scroll meanwhile. A slide that starts up or down scrolls the page
/// as usual. A tap picks the nearest reading too; tapping it again, or far from any dot, hides it.
struct CurveChart: View {
    let points: [Reading]
    /// The stretch of time along the x axis.
    let start: Date
    let end: Date
    /// Hours between the time labels under the curve.
    let axisStrideHours: Int
    let thresholds: GlucoseThresholds
    let unit: GlucoseUnit
    /// What VoiceOver calls the curve.
    let label: String
    var emptyText = L("main.curve.empty")
    /// Moments marked with a short tick rising from the bottom of the curve.
    var ticks: [Date] = []
    @Binding var scrubbing: Bool
    @State private var selectedAt: Date?
    /// Whether the slide under way is along the curve (true) or a scroll of the page (false);
    /// decided by its first movement, nil between slides.
    @State private var slideIsAlongCurve: Bool?
    /// True while a finger is sliding; SwiftUI resets it when the slide ends or is cancelled.
    @GestureState private var sliding = false

    /// The selected reading, while it is still on the curve.
    private var selected: Reading? {
        guard let selectedAt else { return nil }
        return points.first { $0.at == selectedAt }
    }

    var body: some View {
        let domain = ReadingHistory.yDomainMgdl(points, thresholds: thresholds)
        let low = Double(domain.lowerBound)
        let high = Double(domain.upperBound)
        Chart {
            RectangleMark(
                xStart: .value("Start", start),
                xEnd: .value("End", end),
                yStart: .value("Low", shown(Double(thresholds.lowMgdl))),
                yEnd: .value("High", shown(Double(thresholds.highMgdl)))
            )
            .foregroundStyle(Color.green.opacity(0.1))
            ForEach([thresholds.urgentLowMgdl, thresholds.urgentHighMgdl].filter { Double($0) > low && Double($0) < high }, id: \.self) { urgent in
                RuleMark(y: .value("Urgent", shown(Double(urgent))))
                    .foregroundStyle(Color.red.opacity(0.35))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
            }
            ForEach(ticks, id: \.self) { at in
                RuleMark(
                    x: .value("Mark", at),
                    yStart: .value("From", shown(low)),
                    yEnd: .value("To", shown(low + (high - low) * 0.07))
                )
                .foregroundStyle(Color.primary.opacity(0.6))
                .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round))
            }
            ForEach(points, id: \.at) { reading in
                PointMark(
                    x: .value("Time", reading.at),
                    y: .value("Glucose", shown(Double(reading.mgdl)))
                )
                .symbolSize(22)
                .foregroundStyle(Glucose.color(reading.mgdl, thresholds: thresholds, isStale: false).color)
            }
            if let selected {
                RuleMark(x: .value("Selected", selected.at))
                    .foregroundStyle(Color.secondary.opacity(0.4))
                    .lineStyle(StrokeStyle(lineWidth: 1))
                    .annotation(
                        position: .top,
                        spacing: 4,
                        overflowResolution: .init(x: .fit(to: .chart), y: .fit(to: .chart))
                    ) {
                        SelectedReadingLabel(reading: selected, unit: unit, thresholds: thresholds)
                    }
                PointMark(
                    x: .value("Time", selected.at),
                    y: .value("Glucose", shown(Double(selected.mgdl)))
                )
                .symbolSize(90)
                .foregroundStyle(Glucose.color(selected.mgdl, thresholds: thresholds, isStale: false).color)
            }
        }
        .chartOverlay { proxy in
            GeometryReader { geometry in
                Rectangle()
                    .fill(.clear)
                    .contentShape(Rectangle())
                    .gesture(
                        SpatialTapGesture().onEnded { tap in
                            select(at: tap.location, proxy: proxy, geometry: geometry)
                        }
                    )
                    // Beside the page's own scrolling, not in place of it: a slide that starts
                    // up or down is left to the page.
                    .simultaneousGesture(
                        DragGesture(minimumDistance: 8)
                            .updating($sliding) { _, state, _ in state = true }
                            .onChanged { slide in
                                if slideIsAlongCurve == nil {
                                    let along = abs(slide.translation.width) > abs(slide.translation.height)
                                    slideIsAlongCurve = along
                                    if along { scrubbing = true }
                                }
                                if slideIsAlongCurve == true {
                                    scrub(to: slide.location, proxy: proxy, geometry: geometry)
                                }
                            }
                    )
            }
        }
        .onChange(of: sliding) { _, isSliding in
            if !isSliding {
                slideIsAlongCurve = nil
                scrubbing = false
            }
        }
        // One light tick for each reading the finger reaches, none when the selection is cleared.
        .sensoryFeedback(trigger: selectedAt) { _, picked in
            picked == nil ? nil : .selection
        }
        .chartXScale(domain: start...end)
        .chartYScale(domain: shown(low)...shown(high))
        .chartXAxis {
            AxisMarks(values: .stride(by: .hour, count: axisStrideHours)) { _ in
                AxisGridLine()
                AxisValueLabel(format: .dateTime.hour())
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading)
        }
        .frame(height: 240)
        .accessibilityLabel(label)
        .overlay {
            if points.isEmpty {
                Text(emptyText)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    /// Selects the reading nearest the tap in time, within a quarter of an hour; a second tap on
    /// the same reading, or a tap with no reading near, clears the selection.
    private func select(at location: CGPoint, proxy: ChartProxy, geometry: GeometryProxy) {
        let nearest = reading(under: location, proxy: proxy, geometry: geometry)
        selectedAt = selectedAt == nearest?.at ? nil : nearest?.at
    }

    /// While a finger slides along the curve: the reading in line with it, or none where the curve
    /// has a gap. The height of the finger does not matter.
    private func scrub(to location: CGPoint, proxy: ChartProxy, geometry: GeometryProxy) {
        let nearest = reading(under: location, proxy: proxy, geometry: geometry)
        if selectedAt != nearest?.at { selectedAt = nearest?.at }
    }

    /// The reading nearest in time to a point on the chart, within a quarter of an hour of it.
    private func reading(under location: CGPoint, proxy: ChartProxy, geometry: GeometryProxy) -> Reading? {
        guard let plotFrame = proxy.plotFrame else { return nil }
        let x = location.x - geometry[plotFrame].origin.x
        guard let time: Date = proxy.value(atX: x) else { return nil }
        let nearest = points.min { abs($0.at.timeIntervalSince(time)) < abs($1.at.timeIntervalSince(time)) }
        guard let nearest, abs(nearest.at.timeIntervalSince(time)) <= 15 * 60 else { return nil }
        return nearest
    }

    /// mg/dL in the shown unit, unrounded so the band edges sit exactly.
    private func shown(_ mgdl: Double) -> Double {
        unit == .mmolL ? mgdl / Glucose.mgdlPerMmolL : mgdl
    }
}

/// The exact value of a tapped reading, with the time it was read, since a value is never shown
/// without when it is from.
private struct SelectedReadingLabel: View {
    let reading: Reading
    let unit: GlucoseUnit
    let thresholds: GlucoseThresholds

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(Glucose.format(reading.mgdl, unit: unit, locale: AppLanguage.locale))
                    .font(.system(.title3, design: .rounded).weight(.bold))
                    .monospacedDigit()
                    .foregroundStyle(Glucose.color(reading.mgdl, thresholds: thresholds, isStale: false).color)
                Text(unit.label)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Text(reading.at, format: .dateTime.hour().minute())
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
        .environment(\.locale, AppLanguage.locale)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        // Opaque and in the plain text colour: inside a chart annotation the mark's colour would
        // otherwise tint the background and the secondary text, leaving green on green.
        .foregroundStyle(Color.primary)
        .background {
            RoundedRectangle(cornerRadius: 8)
                .fill(Color(uiColor: .systemBackground))
                .shadow(color: .black.opacity(0.15), radius: 4, y: 1)
        }
        .accessibilityElement(children: .combine)
    }
}
