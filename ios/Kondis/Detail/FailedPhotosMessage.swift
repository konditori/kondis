import KondisCore
import SwiftUI

/// Which photos are not on the activity and why, with a button to send again those that another try can help.
struct FailedPhotosMessage: View {
    let failed: FailedPhotos
    let onTryAgain: () -> Void

    private static let named = 5

    private var errors: [ActionError] {
        var errors: [ActionError] = []
        if !failed.tooLarge.isEmpty {
            errors.append(ActionError(key: "photos_too_large", arguments: [names(failed.tooLarge)]))
        }
        if !failed.refused.isEmpty {
            errors.append(ActionError(key: "photos_refused", arguments: [names(failed.refused)]))
        }
        if !failed.unsent.isEmpty {
            errors.append(ActionError(key: "photos_not_uploaded", arguments: [names(failed.unsent)]))
        }
        if !errors.isEmpty { errors[errors.count - 1].reason = failed.reason }
        if let block = failed.blocked {
            errors.append(
                block.ray.map { ActionError(key: "photo_blocked_ray", arguments: [$0]) } ?? ActionError(key: "photo_blocked")
            )
        }
        return errors
    }

    private func names(_ photos: [Int]) -> String {
        let names = photos.prefix(Self.named).map { tr("photo_number", $0) }.joined(separator: ", ")
        let more = photos.count - Self.named
        return more > 0 ? tr("photos_and_more", names, more) : names
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(errors, id: \.self) { ActionErrorText(error: $0) }
                .accessibilityIdentifier("activity-photos-failed")
            if failed.canRetry {
                Button(tr("try_again"), action: onTryAgain)
                    .accessibilityIdentifier("activity-photos-retry")
            }
        }
    }
}
