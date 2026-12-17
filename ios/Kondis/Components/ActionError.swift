import KondisCore
import SwiftUI

// `ActionError` itself and `Error.toActionError(_:)` live in KondisCore (Feed/ActionError.swift).

extension ActionError {
    /// The translated message, with its placeholders filled from [arguments].
    nonisolated var message: String { AppTranslations.shared.string(key, arguments) }
}

/// The translated message of [error], with its reason in smaller type below it.
struct ActionErrorText: View {
    let error: ActionError

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(error.message)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.danger)
            if let reason = error.reason {
                Text(tr("error_reason", reason))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// An alert for a failed action: its translated message as the title and the reason below. Dismissing it
    /// clears [error].
    func actionErrorAlert(_ error: Binding<ActionError?>) -> some View {
        alert(
            error.wrappedValue.map { $0.message } ?? "",
            isPresented: Binding(
                get: { error.wrappedValue != nil },
                set: { if !$0 { error.wrappedValue = nil } }
            ),
            presenting: error.wrappedValue,
            actions: { _ in },
            message: { presented in
                if let reason = presented.reason { Text(tr("error_reason", reason)) }
            }
        )
    }
}
