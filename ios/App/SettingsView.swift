import FollowCore
import SwiftUI
import UIKit

/// Settings (plan §3): unit, colour thresholds, Live Activity, the one switch over every reminder,
/// the low and the high reminder each with its own switch and level, the rising-fast and
/// falling-fast reminders with theirs, change reminders, about, the disclaimer, and "Remove this
/// phone". Every level can be typed or stepped (`LevelRow`). The colours and the reminders'
/// levels are separate: changing one never moves the other.
struct SettingsView: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var follow: FollowModel
    @EnvironmentObject private var live: LiveActivityController
    @EnvironmentObject private var relay: RelaySync
    @EnvironmentObject private var notifications: NotificationController
    @Environment(\.dismiss) private var dismiss

    @AppStorage(LiveActivityLayout.arrowKey, store: LiveActivityLayout.defaults) private var showArrow = true
    @AppStorage(LiveActivityLayout.changeKey, store: LiveActivityLayout.defaults) private var showChange = true
    @AppStorage(LiveActivityLayout.unitKey, store: LiveActivityLayout.defaults) private var showUnit = true
    @AppStorage(LiveActivityLayout.ageStyleKey, store: LiveActivityLayout.defaults) private var ageStyle = LiveActivityLayout.AgeStyle.words.rawValue

    @State private var confirmRemove = false
    @State private var removeFailed = false
    @State private var removing = false

    var body: some View {
        NavigationStack {
            Form {
                Section(L("settings.following")) {
                    if let host = follow.source?.displayHost {
                        Text(host)
                        if case .nightscout(let site, _) = follow.source {
                            NavigationLink {
                                InviteView(site: site)
                            } label: {
                                Label(L("invite.title"), systemImage: "person.badge.plus")
                            }
                        }
                    } else {
                        Text(L("settings.following.demo"))
                    }
                }

                Section(L("settings.unit")) {
                    Picker(L("settings.unit"), selection: Binding(get: { follow.settings.unit }, set: { app.setUnit($0) })) {
                        ForEach(GlucoseUnit.allCases, id: \.self) { unit in
                            Text(unit.label).tag(unit)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                Section {
                    colourThresholds
                } header: {
                    Text(L("settings.colours"))
                } footer: {
                    Text(L("settings.colours.footer"))
                }

                Section {
                    Toggle(L("settings.live"), isOn: Binding(get: { follow.settings.liveActivityOn }, set: { app.setLiveActivity($0) }))
                } footer: {
                    Text(L("settings.live.footer"))
                }

                Section {
                    Toggle(L("settings.layout.arrow"), isOn: $showArrow)
                    Toggle(L("settings.layout.change"), isOn: $showChange)
                    Toggle(L("settings.layout.unit"), isOn: $showUnit)
                    Picker(L("settings.layout.age"), selection: $ageStyle) {
                        Text(L("settings.layout.age.words")).tag(LiveActivityLayout.AgeStyle.words.rawValue)
                        Text(L("settings.layout.age.timer")).tag(LiveActivityLayout.AgeStyle.timer.rawValue)
                    }
                } header: {
                    Text(L("settings.layout"))
                } footer: {
                    Text(L("settings.layout.footer"))
                }
                .disabled(!follow.settings.liveActivityOn)
                .onChange(of: [showArrow, showChange, showUnit]) { live.redraw() }
                .onChange(of: ageStyle) { live.redraw() }

                Section {
                    Toggle(L("settings.reminders"), isOn: Binding(get: { follow.settings.remindersOn }, set: { app.setReminders($0) }))
                } footer: {
                    Text(follow.settings.remindersOn ? L("settings.reminders.footer") : L("settings.reminders.footer.off"))
                }

                if follow.settings.remindersOn {
                    reminderSections
                }

                if let error = relay.error {
                    Section {
                        Label(Self.describe(error), systemImage: "icloud.slash")
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }

                Section(L("settings.about")) {
                    Link(L("settings.privacy"), destination: URL(string: "https://naensom.jepsen.ninja/privacy")!)
                    Link(L("settings.support"), destination: URL(string: "https://naensom.jepsen.ninja/support")!)
                    LabeledContent(L("settings.version"), value: Self.version)
                }

                Section {
                    Text(L("disclaimer"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                #if DEBUG
                Section(L("settings.debug.tokens")) {
                    TokenRow(title: L("settings.debug.activity"), token: live.activityToken)
                    TokenRow(title: L("settings.debug.pushToStart"), token: live.pushToStartToken)
                    TokenRow(title: L("settings.debug.device"), token: notifications.deviceToken)
                }
                #endif

                Section {
                    Button(role: .destructive) {
                        confirmRemove = true
                    } label: {
                        HStack {
                            Text(L("settings.remove"))
                            if removing {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(removing)
                } footer: {
                    Text(L("settings.remove.footer"))
                }
            }
            .navigationTitle(L("settings.title"))
            .navigationBarTitleDisplayMode(.inline)
            // A number pad has no return key: a scroll or the button over the keyboard leaves the
            // field, which is when a typed level is taken (`LevelRow`).
            .scrollDismissesKeyboard(.immediately)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("common.done")) { dismiss() }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(L("common.done")) {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }
                }
            }
            .confirmationDialog(L("settings.remove.confirm.title"), isPresented: $confirmRemove, titleVisibility: .visible) {
                Button(L("settings.remove"), role: .destructive) { remove(localOnly: false) }
                Button(L("common.cancel"), role: .cancel) {}
            } message: {
                Text(L("settings.remove.confirm.message"))
            }
            .alert(L("settings.remove.failed.title"), isPresented: $removeFailed) {
                Button(L("settings.remove.localOnly"), role: .destructive) { remove(localOnly: true) }
                Button(L("common.cancel"), role: .cancel) {}
            } message: {
                Text(L("settings.remove.failed.message"))
            }
        }
    }

    /// The three kinds of reminder, shown while reminders as a whole are on.
    @ViewBuilder private var reminderSections: some View {
        Section {
            rangeReminder(.low)
            rangeReminder(.high)
            notificationsDenied
        } header: {
            Text(L("settings.alerts"))
        } footer: {
            Text(L("settings.alerts.footer"))
        }

        Section {
            trendReminder(.risingFast)
            trendReminder(.fallingFast)
            notificationsDenied
        } header: {
            Text(L("settings.trend"))
        } footer: {
            Text(L("settings.trend.footer"))
        }

        // The demo's changes are made up, and a site without a pump has none to remind about.
        if follow.settings.changeRemindersOn
            || (follow.source?.isDemo == false && follow.pumpChanges?.isEmpty == false) {
            Section {
                Toggle(L("settings.changeReminders"), isOn: Binding(get: { follow.settings.changeRemindersOn }, set: { app.setChangeReminders($0) }))
                notificationsDenied
            } footer: {
                Text(L("settings.changeReminders.footer"))
            }
        }
    }

    /// Where to allow notifications, once the user has said no to them.
    @ViewBuilder private var notificationsDenied: some View {
        if notifications.denied {
            Button(L("settings.alerts.denied")) {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            }
            .font(.footnote)
        }
    }

    @ViewBuilder private var colourThresholds: some View {
        ForEach(GlucoseThresholds.Kind.allCases, id: \.self) { kind in
            LevelRow(
                title: Self.label(kind), mgdl: follow.thresholds[kind], unit: follow.settings.unit,
                set: { app.setThreshold(kind, to: $0) }, step: { app.step(kind, by: $0) }
            )
        }
        if follow.source?.isDemo == false {
            Button(L("settings.colours.reset")) { app.resetThresholds() }
        } else {
            Button(L("settings.colours.resetDefaults")) { app.resetThresholds() }
        }
    }

    /// The low or the high reminder: its switch and, while it is on, the level it applies from.
    @ViewBuilder private func rangeReminder(_ reminder: RangeReminder) -> some View {
        Toggle(Self.label(reminder), isOn: Binding(get: { follow.settings.isOn(reminder) }, set: { app.setRangeReminder(reminder, on: $0) }))
        if follow.settings.isOn(reminder) {
            LevelRow(
                title: Self.levelLabel(reminder), mgdl: follow.settings.level(of: reminder), unit: follow.settings.unit,
                set: { app.setRangeLevel(reminder, to: $0) }, step: { app.stepRangeLevel(reminder, by: $0) }
            )
        }
    }

    /// One trend reminder: its switch and, while it is on, the level it applies from.
    @ViewBuilder private func trendReminder(_ reminder: TrendReminder) -> some View {
        Toggle(Self.label(reminder), isOn: Binding(get: { follow.settings.isOn(reminder) }, set: { app.setTrendReminder(reminder, on: $0) }))
        if follow.settings.isOn(reminder) {
            LevelRow(
                title: Self.levelLabel(reminder), mgdl: follow.settings.level(of: reminder), unit: follow.settings.unit,
                set: { app.setTrendLevel(reminder, to: $0) }, step: { app.stepTrendLevel(reminder, by: $0) }
            )
        }
    }

    private static func label(_ reminder: RangeReminder) -> String {
        switch reminder {
        case .low: return L("settings.alerts.low")
        case .high: return L("settings.alerts.high")
        }
    }

    private static func levelLabel(_ reminder: RangeReminder) -> String {
        switch reminder {
        case .low: return L("settings.alerts.low.level")
        case .high: return L("settings.alerts.high.level")
        }
    }

    private static func label(_ reminder: TrendReminder) -> String {
        switch reminder {
        case .risingFast: return L("settings.trend.rising")
        case .fallingFast: return L("settings.trend.falling")
        }
    }

    private static func levelLabel(_ reminder: TrendReminder) -> String {
        switch reminder {
        case .risingFast: return L("settings.trend.rising.level")
        case .fallingFast: return L("settings.trend.falling.level")
        }
    }

    private func remove(localOnly: Bool) {
        removing = true
        Task {
            let removed = await app.remove(localOnly: localOnly)
            removing = false
            if removed {
                dismiss()
            } else {
                removeFailed = true
            }
        }
    }

    private static func label(_ kind: GlucoseThresholds.Kind) -> String {
        switch kind {
        case .urgentLow: return L("threshold.urgentLow")
        case .low: return L("threshold.low")
        case .high: return L("threshold.high")
        case .urgentHigh: return L("threshold.urgentHigh")
        }
    }

    static func describe(_ error: RelayError) -> String {
        switch error {
        case .unreachable, .status, .badResponse: return L("relay.error.unreachable")
        case .rateLimited: return L("relay.error.rateLimited")
        case .nightscoutRefused: return L("relay.error.nightscoutRefused")
        case .nightscoutUnreachable: return L("relay.error.nightscoutUnreachable")
        case .validation, .notHTTPS, .badDeviceSecret: return L("relay.error.refused")
        }
    }

    private static var version: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }
}

#if DEBUG
/// A push token for the push test (ios/README.md), shortened, with Copy.
private struct TokenRow: View {
    let title: String
    let token: String?

    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(title)
                Text(token.map { "\($0.prefix(8))…\($0.suffix(6))" } ?? "–")
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if let token {
                Button(L("common.copy")) { UIPasteboard.general.string = token }
            }
        }
    }
}
#endif
