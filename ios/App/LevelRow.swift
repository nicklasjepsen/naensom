import FollowCore
import SwiftUI

/// One level in Settings, in the shown unit: typed straight into its field, or moved a step at a
/// time with the stepper (0.1 mmol/L or 1 mg/dL).
///
/// A tap on the field empties it, with the level in force as its placeholder. What is typed is
/// taken when the field is left: the keyboard's Done, a press on the stepper, a scroll, or closing
/// Settings. Anything that is not a level (`Glucose.parse`) changes nothing, and a level past its
/// neighbour stops beside it (the model decides), so the field always ends on the level in force.
struct LevelRow: View {
    let title: String
    let mgdl: Int
    let unit: GlucoseUnit
    /// A level typed in, in mg/dL.
    let set: (Int) -> Void
    /// Stepper steps: +1 or -1.
    let step: (Int) -> Void

    /// What is being typed; nil while the field shows the level in force.
    @State private var draft: String?
    @FocusState private var focused: Bool

    private var shown: String { Glucose.format(mgdl, unit: unit, locale: AppLanguage.locale) }

    var body: some View {
        Stepper {
            HStack(spacing: 6) {
                Text(title)
                Spacer(minLength: 8)
                // Only typing moves the draft: iOS may hand a field its own text back when it is left.
                TextField(shown, text: Binding(get: { draft ?? shown }, set: { if focused { draft = $0 } }))
                    .keyboardType(unit == .mmolL ? .decimalPad : .numberPad)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .focused($focused)
                    .frame(width: 48)
                    .padding(.vertical, 4)
                    .padding(.horizontal, 6)
                    .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 7))
                    .accessibilityLabel(title)
                Text(unit.label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
        } onIncrement: {
            leaveField()
            step(1)
        } onDecrement: {
            leaveField()
            step(-1)
        }
        .accessibilityValue("\(shown) \(unit.label)")
        .onChange(of: focused) { _, isFocused in
            if isFocused {
                draft = ""
            } else {
                commit()
            }
        }
        .onDisappear(perform: commit)
    }

    /// A step counts from what was typed, and the field then shows the level again.
    private func leaveField() {
        commit()
        focused = false
    }

    private func commit() {
        guard let typed = draft else { return }
        draft = nil
        if let level = Glucose.parse(typed, unit: unit) { set(level) }
    }
}
