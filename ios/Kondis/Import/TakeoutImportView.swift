import KondisCore
import SwiftUI
import UniformTypeIdentifiers

/// Imports a Strava export or a Kondis takeout, as [source] says: the archive goes to the server in chunks while the
/// screen shows the upload, then the server's steps until the import finishes. The card follows the web's: title,
/// overall percent, a bar with a segment per step, figures, the step list and the action below.
struct TakeoutImportView: View {
    let source: TakeoutSource

    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var choosingFile = false
    @State private var confirmingStop = false

    private var model: TakeoutImportModel { .shared(source) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let item = model.item, let progress = model.progress {
                    TakeoutProgressCard(
                        model: model,
                        item: item,
                        progress: progress,
                        onChooseFile: { choosingFile = true },
                        onResume: { model.resume(app: app) },
                        onStop: { confirmingStop = true },
                        onImportAnother: { model.importAnother() }
                    )
                    errors
                } else if model.loading {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(36)
                } else {
                    intro
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 36)
        }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(source.title)
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.zip]) { result in
            Task { await model.pick(result, app: app) }
        }
        .confirmationDialog(stopLabel, isPresented: $confirmingStop, titleVisibility: .visible) {
            Button(stopLabel, role: .destructive) {
                Task { await model.stop(app: app) }
            }
            Button(tr("common_cancel"), role: .cancel) {}
        }
        .task {
            model.visible = scenePhase == .active
            await model.load(app: app)
            await model.follow(app: app)
        }
        .onChange(of: scenePhase) { _, phase in
            model.visible = phase == .active
        }
        .onDisappear { model.visible = false }
    }

    private var stopLabel: String {
        model.item?.status == .receiving ? tr("takeout_stop_upload") : tr("takeout_stop_import")
    }

    /// Before a file is picked: what the import does, how to get the archive, and the file button.
    private var intro: some View {
        VStack(alignment: .leading, spacing: 16) {
            KondisPanel {
                VStack(alignment: .leading, spacing: 12) {
                    Image(systemName: "archivebox")
                        .font(.system(size: 26))
                        .foregroundStyle(Palette.accentText)
                        .accessibilityHidden(true)
                    Text(source.summary)
                        .font(KondisFont.bodyLarge)
                        .foregroundStyle(Palette.text)
                    Text(source.howTo)
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                    KondisButton(onClick: { choosingFile = true }, enabled: !model.starting) {
                        HStack(spacing: 8) {
                            if model.starting { ProgressView().tint(Palette.onAccent) }
                            Text(tr("takeout_choose_file"))
                        }
                    }
                    .accessibilityIdentifier("takeout-choose-file")
                    if let limit = model.sizeLimit {
                        Text(tr("takeout_size_limit", formatTakeoutBytes(limit)))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(16)
            }
            errors
        }
    }

    @ViewBuilder
    private var errors: some View {
        if let limit = model.tooLargeLimit {
            Text(tr("takeout_too_large", formatTakeoutBytes(limit)))
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.danger)
        }
        if let failure = model.failure {
            ActionErrorText(error: failure)
        }
    }
}

extension TakeoutSource {
    /// The import's name, as in settings and the screen's title.
    var title: String {
        switch self {
        case .strava: tr("import_strava_title")
        case .kondis: tr("import_kondis_title")
        }
    }

    /// What the import brings in.
    var summary: String {
        switch self {
        case .strava: tr("import_strava_description")
        case .kondis: tr("import_kondis_description")
        }
    }

    /// How to get the archive to import.
    var howTo: String {
        switch self {
        case .strava: tr("takeout_how_to")
        case .kondis: tr("kondis_takeout_how_to")
        }
    }
}

/// The card for an import on show, from the upload to the end.
private struct TakeoutProgressCard: View {
    let model: TakeoutImportModel
    let item: TakeoutImport
    let progress: TakeoutProgress
    let onChooseFile: () -> Void
    let onResume: () -> Void
    let onStop: () -> Void
    let onImportAnother: () -> Void

    private var stopped: Bool { item.status == .failed || item.status == .cancelled }

    /// Fill for the bar and the current step: the readable orange while the import runs, muted once it stopped.
    private var tint: Color {
        switch item.status {
        case .failed: Palette.danger
        case .cancelled: Palette.textMuted
        default: Palette.accent
        }
    }

    var body: some View {
        KondisPanel {
            VStack(alignment: .leading, spacing: 18) {
                header
                TakeoutSegmentedBar(steps: progress.steps, tint: tint)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    TakeoutStatsRow(stats: stats(at: context.date))
                }
                Hairline()
                stepList
                footer
            }
            .padding(18)
        }
        .accessibilityIdentifier("takeout-progress")
    }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(KondisFont.titleLarge)
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text(subtitle)
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(subtitleColor)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(alignment: .firstTextBaseline, spacing: 1) {
                Text(verbatim: String(model.percent))
                    .font(KondisFont.custom(48, .semibold, relativeTo: .largeTitle))
                    .foregroundStyle(stopped ? Palette.textMuted : Palette.text)
                    .contentTransition(.numericText())
                Text(verbatim: "%")
                    .font(KondisFont.custom(18, .semibold, relativeTo: .title3))
                    .foregroundStyle(Palette.textMuted)
            }
            .lineLimit(1)
            .fixedSize()
            .accessibilityElement(children: .combine)
        }
    }

    private var title: String {
        switch item.status {
        case .receiving: tr("takeout_uploading_title", item.archive?.name ?? "")
        case .scanning, .uploading, .processing: tr("takeout_processing_title")
        case .completed: tr("takeout_done_title")
        case .failed: tr("takeout_failed_title")
        case .cancelled: tr("takeout_cancelled_title")
        }
    }

    private var subtitle: String {
        switch item.status {
        case .receiving:
            if model.retrying { return tr("takeout_retrying") }
            if model.uploading { return tr("takeout_keep_app_open") }
            if let wrong = model.wrongFileName { return tr("takeout_wrong_file", wrong) }
            return tr("takeout_resume_hint", item.archive?.name ?? "", String(uploadPercent))
        case .scanning, .uploading, .processing:
            return progress.current.map { tr($0.labelKey) + "…" } ?? ""
        case .failed:
            return item.error ?? tr("strava_import_failed")
        case .completed, .cancelled:
            return item.archive?.name ?? ""
        }
    }

    private var subtitleColor: Color {
        guard item.status == .receiving else { return Palette.textMuted }
        if model.retrying { return Palette.warning }
        if !model.uploading, model.wrongFileName != nil { return Palette.danger }
        return Palette.textMuted
    }

    /// How much of the file reached the server, for the resume hint.
    private var uploadPercent: Int {
        guard let archive = item.archive, archive.size > 0 else { return 0 }
        return Int(Double(archive.received) * 100 / Double(archive.size))
    }

    // MARK: Figures

    private func stats(at now: Date) -> [TakeoutStat] {
        let elapsed = TakeoutStat(label: tr("takeout_elapsed"), value: formatDuration(model.elapsed(at: now)))
        switch item.status {
        case .receiving:
            let size = item.archive?.size ?? 0
            return [
                elapsed,
                TakeoutStat(
                    label: tr("takeout_sent"),
                    value: formatTakeoutBytes(model.sentBytes),
                    suffix: tr("takeout_of_total", formatTakeoutBytes(size))
                ),
                TakeoutStat(label: tr("takeout_speed"), value: formatTakeoutSpeed(model.bytesPerSecond)),
                TakeoutStat(label: tr("takeout_time_left"), value: formatDuration(model.secondsLeft)),
            ]
        case .completed:
            return [
                elapsed,
                TakeoutStat(label: tr("takeout_imported"), value: String(item.imported)),
                TakeoutStat(label: tr("takeout_duplicates"), value: String(item.duplicates)),
                TakeoutStat(label: tr("takeout_failed"), value: String(item.failed)),
            ]
        case .scanning, .uploading, .processing, .failed, .cancelled:
            return [
                elapsed,
                TakeoutStat(
                    label: tr("takeout_step"),
                    value: String(progress.stepNumber),
                    suffix: tr("takeout_of_total", String(TakeoutStep.allCases.count))
                ),
                TakeoutStat(
                    label: tr("takeout_activities"),
                    value: item.total == nil ? "—" : String(item.processed),
                    suffix: item.total.map { tr("takeout_of_total", String($0)) }
                ),
            ]
        }
    }

    // MARK: Steps

    private var stepList: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(progress.steps) { step in
                HStack(spacing: 12) {
                    TakeoutStepMarker(state: step.state, tint: tint)
                    Text(tr(step.step.labelKey))
                        .font(step.state == .active ? KondisFont.titleMedium : KondisFont.bodyLarge)
                        .foregroundStyle(step.state == .pending ? Palette.textMuted : Palette.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if step.state == .active, !item.status.isFinished {
                        if let percent = step.percent {
                            Text(verbatim: "\(percent)%")
                                .font(KondisFont.titleSmall)
                                .foregroundStyle(Palette.text)
                        } else {
                            ProgressView()
                                .controlSize(.small)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    // MARK: Actions

    @ViewBuilder
    private var footer: some View {
        switch item.status {
        case .receiving:
            VStack(alignment: .leading, spacing: 10) {
                if !model.uploading {
                    if model.canResume {
                        KondisButton(onClick: onResume) { Text(tr("takeout_resume_upload")) }
                            .accessibilityIdentifier("takeout-resume")
                    } else {
                        KondisButton(onClick: onChooseFile) { Text(tr("takeout_choose_file")) }
                            .accessibilityIdentifier("takeout-choose-file")
                    }
                }
                stopButton(tr("takeout_stop_upload"))
            }
        case .scanning, .uploading, .processing:
            VStack(alignment: .leading, spacing: 10) {
                stopButton(tr("takeout_stop_import"))
                Text(tr("takeout_leave_app"))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
            }
        case .completed, .failed, .cancelled:
            VStack(alignment: .leading, spacing: 14) {
                if item.status == .completed, let note = item.error {
                    Text(note)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !item.failures.isEmpty { failureList }
                KondisButton(onClick: onImportAnother) { Text(tr("takeout_import_another")) }
                    .accessibilityIdentifier("takeout-import-another")
            }
        }
    }

    private func stopButton(_ label: String) -> some View {
        KondisOutlinedButton(onClick: onStop, enabled: !model.stopping) {
            HStack(spacing: 8) {
                if model.stopping { ProgressView() }
                Text(label)
            }
        }
        .accessibilityIdentifier("takeout-stop")
    }

    private var failureList: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(tr("strava_failed_items"))
                .font(KondisFont.titleSmall)
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
            ForEach(item.failures) { failure in
                VStack(alignment: .leading, spacing: 2) {
                    Text(failure.name ?? failure.itemKey)
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.text)
                    if let error = failure.error {
                        Text(error)
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// One figure of the card: a label on top and the value below, with an optional muted tail ("of 159 MB").
private struct TakeoutStat: Hashable {
    var label: String
    var value: String
    var suffix: String?
}

/// The card's figures side by side, or two to a row when they do not fit on one.
private struct TakeoutStatsRow: View {
    let stats: [TakeoutStat]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 22) {
                ForEach(stats, id: \.label) { TakeoutStatCell(stat: $0) }
            }
            Grid(alignment: .leading, horizontalSpacing: 22, verticalSpacing: 12) {
                ForEach(Array(stride(from: 0, to: stats.count, by: 2)), id: \.self) { start in
                    GridRow {
                        ForEach(stats[start ..< min(start + 2, stats.count)], id: \.label) { TakeoutStatCell(stat: $0) }
                    }
                }
            }
        }
    }
}

private struct TakeoutStatCell: View {
    let stat: TakeoutStat

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(stat.label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(stat.value)
                    .font(KondisFont.custom(22, .semibold, relativeTo: .title2))
                    .foregroundStyle(Palette.text)
                if let suffix = stat.suffix {
                    Text(suffix)
                        .font(KondisFont.labelLarge)
                        .foregroundStyle(Palette.textMuted)
                }
            }
            .lineLimit(1)
        }
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// One rounded segment per step, as wide as the step's share of the whole, filled as far as the step got.
private struct TakeoutSegmentedBar: View {
    let steps: [TakeoutStepProgress]
    let tint: Color

    private let gap: CGFloat = 4

    var body: some View {
        GeometryReader { proxy in
            let width = max(0, proxy.size.width - gap * CGFloat(max(0, steps.count - 1)))
            HStack(spacing: gap) {
                ForEach(steps) { step in
                    segment(step)
                        .frame(width: width * CGFloat(step.step.weight) / 100)
                }
            }
        }
        .frame(height: 8)
        .accessibilityHidden(true)
    }

    private func segment(_ step: TakeoutStepProgress) -> some View {
        Capsule()
            .fill(Palette.border)
            .overlay(alignment: .leading) {
                GeometryReader { proxy in
                    if let fraction = step.fraction {
                        Capsule()
                            .fill(tint)
                            .frame(width: proxy.size.width * CGFloat(min(max(fraction, 0), 1)))
                    } else {
                        // A step without a measure (checking the archive) shows that it runs, not how far.
                        Capsule().fill(tint.opacity(0.4))
                    }
                }
            }
            .clipShape(Capsule())
            .animation(.easeOut(duration: 0.3), value: step.fraction)
    }
}

/// A step's marker: a filled check once done, a ring with a dot while running, an empty circle before.
private struct TakeoutStepMarker: View {
    let state: TakeoutStepState
    let tint: Color

    var body: some View {
        ZStack {
            switch state {
            case .done:
                Circle().fill(Palette.accent)
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Palette.onAccent)
            case .active:
                Circle().strokeBorder(tint, lineWidth: 2)
                Circle().fill(tint).frame(width: 8, height: 8)
            case .pending:
                Circle().strokeBorder(Palette.borderStrong, lineWidth: 1.5)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}
