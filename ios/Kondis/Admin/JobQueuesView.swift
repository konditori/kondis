import KondisCore
import Observation
import SwiftUI

/// The server's background work for administrators, as the Android client's JobQueuesViewModel and
/// JobAdminRepository: each queue's counts and state, and the recent job history.
@Observable
final class JobQueuesModel {
    private(set) var queues: AllJobStatusResponse?
    private(set) var history: [JobHistoryEntryResponse] = []
    private(set) var loading = true
    /// Why the last refresh failed, untranslated.
    private(set) var loadErrorReason: String?
    /// A queue command that failed.
    var commandError: ActionError?
    /// Queues with a command in flight, whose menus wait for it.
    private(set) var pending: Set<JobQueue> = []

    /// Reloads the queues and history. A [silent] refresh (the periodic one, once something is shown) keeps
    /// what is on screen when it fails, so a passing network hiccup does not flash an error. An error stays until a
    /// refresh succeeds.
    func refresh(app: AppModel, silent: Bool) async {
        if !silent { loading = true }
        do {
            let api = try await app.api()
            let queues = try await api.jobStatus()
            let history = try await api.jobHistory().jobs
            self.queues = queues
            self.history = history
            loading = false
            loadErrorReason = nil
        } catch {
            logFailure("Could not load job queues", error)
            if !silent, !isCancellation(error) {
                loading = false
                loadErrorReason = errorReason(error)
            } else if isCancellation(error) {
                loading = false
            }
        }
    }

    /// Sends [command] to [queue] and shows the queue's new state from the answer.
    func run(_ command: JobQueueCommand, on queue: JobQueue, app: AppModel) async {
        guard !pending.contains(queue) else { return }
        pending.insert(queue)
        commandError = nil
        do {
            let status = try await app.api().updateJobQueue(name: queue.rawValue, command: command.rawValue)
            queues = queues?.replacing(queue, with: status)
        } catch {
            logFailure("Could not run \(command.rawValue) on \(queue.rawValue)", error)
            if !isCancellation(error) { commandError = error.toActionError("job_queue_action_error") }
        }
        pending.remove(queue)
    }
}

struct JobQueuesView: View {
    @Environment(AppModel.self) private var app
    @State private var model = JobQueuesModel()
    @State private var emptying: JobQueue?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let reason = model.loadErrorReason {
                    JobErrorText(message: tr("job_dashboard_load_error"), reason: reason)
                }
                if let failure = model.commandError {
                    JobErrorText(message: failure.message, reason: failure.reason)
                }
                if model.loading, model.queues == nil, model.loadErrorReason == nil {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(36)
                }
                if let queues = model.queues {
                    ForEach(queues.queues) { queue in
                        if let report = queues.status(of: queue) {
                            QueueCard(
                                queue: queue,
                                report: report,
                                busy: model.pending.contains(queue),
                                onCommand: { command in
                                    if command == .empty {
                                        emptying = queue
                                    } else {
                                        Task { await model.run(command, on: queue, app: app) }
                                    }
                                }
                            )
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(tr("recent_jobs"))
                        .font(KondisFont.titleLarge)
                        .foregroundStyle(Palette.text)
                        .accessibilityAddTraits(.isHeader)
                    Text(tr("recent_jobs_description"))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                }
                .padding(.top, 18)

                if model.queues != nil, model.history.isEmpty {
                    VStack(spacing: 10) {
                        Image(systemName: "tray")
                            .font(.system(size: 28))
                            .foregroundStyle(Palette.textMuted)
                        Text(tr("no_job_history"))
                            .font(KondisFont.titleSmall)
                            .foregroundStyle(Palette.text)
                        Text(tr("no_job_history_description"))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(40)
                } else {
                    ForEach(model.history) { job in
                        JobHistoryCard(job: job)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 36)
        }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("job_queues"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await model.refresh(app: app, silent: false) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .disabled(model.loading)
                .accessibilityLabel(tr("refresh"))
                .accessibilityIdentifier("job-queues-refresh")
            }
        }
        .refreshable { await model.refresh(app: app, silent: false) }
        .task {
            // Queues move by the second while work runs, so the screen follows them while it is open.
            while !Task.isCancelled {
                await model.refresh(app: app, silent: model.queues != nil)
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .confirmationDialog(
            tr("empty_queue"),
            isPresented: Binding(get: { emptying != nil }, set: { if !$0 { emptying = nil } }),
            titleVisibility: .visible,
            presenting: emptying
        ) { queue in
            Button(tr("empty_queue"), role: .destructive) {
                Task { await model.run(.empty, on: queue, app: app) }
            }
            Button(tr("common_cancel"), role: .cancel) {}
        } message: { queue in
            Text(tr("empty_queue_confirmation", tr(queue.labelKey)))
        }
    }
}

/// One queue: what it does, whether it is paused, its active, waiting and failed counts, and its commands.
private struct QueueCard: View {
    let queue: JobQueue
    let report: QueueStatusResponse
    let busy: Bool
    let onCommand: (JobQueueCommand) -> Void

    var body: some View {
        let counts = report.jobCounts
        let paused = report.queueStatus.paused
        VStack(alignment: .leading, spacing: 15) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: queue.systemImage)
                    .font(.system(size: 19))
                    .foregroundStyle(Palette.accentText)
                    .frame(width: 41, height: 41)
                    .background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.accentSoft))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(tr(queue.labelKey))
                            .font(KondisFont.titleMedium)
                            .foregroundStyle(Palette.text)
                        if paused {
                            StatusPill(label: tr("paused"), color: Palette.warning)
                        }
                    }
                    Text(tr(queue.descriptionKey))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                }
                Spacer(minLength: 0)
                commands(paused: paused, failed: counts.failed)
            }
            HStack {
                JobCount(label: tr("active"), value: counts.active)
                Spacer()
                JobCount(label: tr("waiting"), value: counts.queued)
                Spacer()
                JobCount(label: tr("failed"), value: counts.failed, failed: counts.failed > 0)
            }
        }
        .padding(18)
        .background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.surface))
        .overlay(RoundedRectangle(cornerRadius: Radius.panel).stroke(Palette.border, lineWidth: 1))
        .accessibilityIdentifier("job-queue-\(queue.rawValue)")
    }

    private func commands(paused: Bool, failed: Int) -> some View {
        Menu {
            if paused {
                Button { onCommand(.resume) } label: { Label(tr("resume_queue"), systemImage: "play") }
            } else {
                Button { onCommand(.pause) } label: { Label(tr("pause_queue"), systemImage: "pause") }
            }
            Button { onCommand(.clearFailed) } label: { Label(tr("clear_failed_jobs"), systemImage: "xmark.bin") }
                .disabled(failed == 0)
            Button(role: .destructive) { onCommand(.empty) } label: {
                Label(tr("empty_queue"), systemImage: "trash")
            }
        } label: {
            Group {
                if busy {
                    ProgressView()
                } else {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 20))
                        .foregroundStyle(Palette.accentText)
                }
            }
            .frame(width: 32, height: 32)
        }
        .disabled(busy)
        .accessibilityLabel(tr("more_options"))
        .accessibilityIdentifier("job-queue-\(queue.rawValue)-commands")
    }
}

private struct JobCount: View {
    let label: String
    let value: Int
    var failed = false

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: String(value))
                .font(KondisFont.headlineSmall)
                .monospacedDigit()
                .foregroundStyle(failed ? Palette.danger : Palette.text)
            Text(verbatim: label)
                .font(KondisFont.labelSmall)
                .foregroundStyle(Palette.textMuted)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct JobHistoryCard: View {
    let job: JobHistoryEntryResponse

    var body: some View {
        let color = jobStatusColor(job.status)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: job.status == "failed" ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(color)
                    .accessibilityHidden(true)
                Text(verbatim: jobDisplayName(job.name))
                    .font(KondisFont.titleSmall)
                    .foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StatusPill(label: tr(jobStatusKey(job.status)), color: color)
            }
            Hairline()
            HStack(spacing: 10) {
                Text(verbatim: JobQueue(rawValue: job.queue).map { tr($0.labelKey) } ?? job.queue)
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Text(verbatim: formatJobTimestamp(job.startedAt ?? job.createdAt))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
                Text(verbatim: formatJobDuration(job.durationMs))
                    .font(KondisFont.custom(13, .semibold, relativeTo: .footnote))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text)
            }
            if let error = job.error {
                Text(verbatim: error)
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.danger)
                    .textSelection(.enabled)
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.surface))
        .overlay(RoundedRectangle(cornerRadius: Radius.panel).stroke(Palette.border, lineWidth: 1))
    }
}

private struct StatusPill: View {
    let label: String
    let color: Color

    var body: some View {
        Text(verbatim: label.uppercased())
            .font(KondisFont.custom(11, .bold, relativeTo: .caption2))
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(color.opacity(0.16)))
    }
}

/// A translated message in the danger color with its untranslated reason below.
private struct JobErrorText: View {
    let message: String
    let reason: String?

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(Palette.danger)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: message)
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.danger)
                if let reason {
                    Text(tr("error_reason", reason))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                }
            }
        }
    }
}

/// Failed is the danger color, waiting and running a calm blue, skipped a warning, and done the success color.
private func jobStatusColor(_ status: String) -> Color {
    switch status {
    case "failed": Palette.danger
    case "queued", "running": Color(light: 0x376A95, dark: 0x8AC5EF)
    case "skipped": Palette.warning
    default: Palette.success
    }
}
