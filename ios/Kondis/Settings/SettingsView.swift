import KondisCore
import Observation
import SwiftUI

/// The settings screen's connection test. Units and sign-out go straight to [AppModel], which owns the settings.
@Observable
final class SettingsModel {
    private(set) var checking = false
    private(set) var message: SettingsMessage?

    /// Checks that the signed-in server answers with this session.
    func testConnection(app: AppModel) async {
        guard !checking else { return }
        checking = true
        message = nil
        do {
            // As the Android client's checkConnection: the smallest request that needs the API and the session.
            _ = try await app.api().activities(limit: 1)
            message = .connected
        } catch {
            logFailure("Could not connect to the server", error)
            if !isCancellation(error) { message = .failed(errorReason(error)) }
        }
        checking = false
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model = SettingsModel()
    @State private var confirmingSignOut = false
    @State private var showingLicenses = false

    private let version = AppVersionInfo(infoDictionary: Bundle.main.infoDictionary ?? [:])

    var body: some View {
        Form {
            unitsSection
            importSection
            if app.isAdmin { adminSection }
            serverSection
            accountSection
            aboutSection
        }
        .scrollContentBackground(.hidden)
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("settings"))
        .confirmationDialog(tr("sign_out_confirmation_title"), isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button(tr("auth_sign_out"), role: .destructive, action: signOut)
            Button(tr("common_cancel"), role: .cancel) {}
        } message: {
            Text(tr("sign_out_confirmation"))
        }
        .sheet(isPresented: $showingLicenses) { LicensesView() }
    }

    private var unitsSection: some View {
        Section {
            Picker(tr("units_of_measurement"), selection: Binding(
                get: { app.units },
                set: { units in Task { await app.setUnits(units) } }
            )) {
                Text(tr("metric")).tag(UnitSystem.metric)
                Text(tr("imperial")).tag(UnitSystem.imperial)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("settings-units")
            .listRowBackground(Palette.surface)
        } header: {
            Text(tr("units_of_measurement"))
        } footer: {
            Text(tr("units_account_hint"))
        }
    }

    private var importSection: some View {
        Section {
            importLink(.strava, identifier: "settings-strava-takeout")
            importLink(.kondis, identifier: "settings-kondis-takeout")
        } header: {
            Text(tr("import_data_title"))
        }
    }

    private func importLink(_ source: TakeoutSource, identifier: String) -> some View {
        link(to: .takeoutImport(source), title: source.title, summary: source.summary, symbol: "archivebox")
            .accessibilityIdentifier(identifier)
    }

    private var adminSection: some View {
        Section {
            link(
                to: .jobQueues,
                title: tr("job_queues"),
                summary: tr("job_queues_description"),
                symbol: "list.bullet.rectangle"
            )
            .accessibilityIdentifier("settings-job-queues")
        } header: {
            Text(tr("administration"))
        }
    }

    private func link(to route: Route, title: String, summary: String, symbol: String) -> some View {
        NavigationLink(value: route) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    Text(summary)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                }
            } icon: {
                Image(systemName: symbol)
                    .foregroundStyle(Palette.accentText)
            }
        }
        .listRowBackground(Palette.surface)
    }

    private var serverSection: some View {
        Section {
            // The address is fixed while signed in: a different server would end this session.
            Text(verbatim: app.settings.serverUrl)
                .font(KondisFont.bodyLarge)
                .foregroundStyle(Palette.textMuted)
                .textSelection(.enabled)
                .listRowBackground(Palette.surface)
            Button {
                Task { await model.testConnection(app: app) }
            } label: {
                HStack(spacing: 10) {
                    if model.checking { ProgressView() }
                    Text(model.checking ? tr("checking") : tr("test_connection"))
                }
                .foregroundStyle(Palette.accentText)
            }
            .disabled(model.checking)
            .accessibilityIdentifier("settings-test-connection")
            .listRowBackground(Palette.surface)
            if let message = model.message {
                messageRow(message)
                    .listRowBackground(Palette.surface)
            }
        } header: {
            Text(tr("server_url"))
        }
    }

    @ViewBuilder
    private func messageRow(_ message: SettingsMessage) -> some View {
        switch message {
        case .connected:
            Label(tr("connected_successfully"), systemImage: "checkmark.circle.fill")
                .foregroundStyle(Palette.success)
                .accessibilityIdentifier("settings-connection-message")
        case let .failed(reason):
            Label(tr("server_unreachable_reason", reason), systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(Palette.danger)
                .accessibilityIdentifier("settings-connection-message")
        }
    }

    private var accountSection: some View {
        Section {
            Button(role: .destructive) {
                confirmingSignOut = true
            } label: {
                Text(tr("auth_sign_out"))
                    .foregroundStyle(Palette.danger)
            }
            .accessibilityIdentifier("settings-sign-out")
            .listRowBackground(Palette.surface)
        } header: {
            Text(tr("account"))
        }
    }

    private var aboutSection: some View {
        Section {
            LabeledContent(tr("app_version"), value: version.versionLabel)
                .listRowBackground(Palette.surface)
            if let commit = version.shortCommit {
                LabeledContent(tr("app_commit")) {
                    Text(verbatim: commit)
                        .font(.system(.body, design: .monospaced))
                        .textSelection(.enabled)
                }
                .listRowBackground(Palette.surface)
            }
            Button(tr("licenses")) { showingLicenses = true }
                .foregroundStyle(Palette.accentText)
                .accessibilityIdentifier("settings-licenses")
                .listRowBackground(Palette.surface)
        } header: {
            Text(tr("about_app"))
        }
    }

    private func signOut() {
        Task {
            await app.signOut()
            // The next account starts on Home, without this account's screens on any stack.
            navigator.paths = [:]
            navigator.tab = .home
        }
    }
}

/// The licenses of what the app bundles that is not its own: the Familjen Grotesk font.
private struct LicensesView: View {
    @Environment(\.dismiss) private var dismiss

    private let fontLicense: String = Bundle.main.url(forResource: "familjen-grotesk-OFL", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: "Familjen Grotesk")
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    Text(verbatim: fontLicense)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(Palette.textMuted)
                        .textSelection(.enabled)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .background(Palette.page.ignoresSafeArea())
            .navigationTitle(tr("licenses"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("done")) { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }
}
