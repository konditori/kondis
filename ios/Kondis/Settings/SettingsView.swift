import KondisCore
import Observation
import SwiftUI

/// The settings screen's server check, as the Android client's SettingsViewModel. Units and sign-out go
/// straight to [AppModel], which owns the settings.
@Observable
final class SettingsModel {
    var serverUrlDraft: String?
    private(set) var checking = false
    private(set) var message: SettingsMessage?

    func state(_ app: AppModel) -> SettingsUiState {
        SettingsUiState(
            serverUrl: app.settings.serverUrl,
            accessToken: app.settings.accessToken,
            accountId: app.settings.accountId,
            serverUrlDraft: serverUrlDraft,
            checking: checking,
            message: message
        )
    }

    func setServerUrlDraft(_ value: String) {
        serverUrlDraft = value
        message = nil
    }

    /// Saves the address (a different server ends the session on the old one), then checks that it answers.
    func saveAndTest(app: AppModel) async {
        guard !checking else { return }
        let draft = state(app).serverUrlDraft
        await check(app: app) {
            try app.store.setServerUrl(draft)
            app.reload()
            self.serverUrlDraft = nil
        }
    }

    /// Checks that the signed-in server answers with this session.
    func testConnection(app: AppModel) async {
        guard !checking else { return }
        await check(app: app) {}
    }

    private func check(app: AppModel, before: () throws -> Void) async {
        checking = true
        message = nil
        do {
            try before()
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
        let state = model.state(app)
        Form {
            unitsSection
            if app.isSignedIn { importSection }
            if app.isAdmin { adminSection }
            serverSection(state)
            if state.serverActive { accountSection }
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
        NavigationLink(value: Route.takeoutImport(source)) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(source.title)
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    Text(source.summary)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                }
            } icon: {
                Image(systemName: "archivebox")
                    .foregroundStyle(Palette.accentText)
            }
        }
        .accessibilityIdentifier(identifier)
        .listRowBackground(Palette.surface)
    }

    private var adminSection: some View {
        Section {
            NavigationLink(value: Route.jobQueues) {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr("job_queues"))
                            .font(KondisFont.titleMedium)
                            .foregroundStyle(Palette.text)
                        Text(tr("job_queues_description"))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                    }
                } icon: {
                    Image(systemName: "list.bullet.rectangle")
                        .foregroundStyle(Palette.accentText)
                }
            }
            .accessibilityIdentifier("settings-job-queues")
            .listRowBackground(Palette.surface)
        } header: {
            Text(tr("administration"))
        }
    }

    private func serverSection(_ state: SettingsUiState) -> some View {
        Section {
            if state.serverActive {
                // The address is fixed while signed in: a different server would end this session.
                Text(verbatim: state.serverUrl)
                    .font(KondisFont.bodyLarge)
                    .foregroundStyle(Palette.textMuted)
                    .textSelection(.enabled)
                    .listRowBackground(Palette.surface)
                Button {
                    Task { await model.testConnection(app: app) }
                } label: {
                    checkLabel(state, idle: tr("test_connection"))
                }
                .disabled(state.checking)
                .accessibilityIdentifier("settings-test-connection")
                .listRowBackground(Palette.surface)
            } else {
                TextField(tr("server_url"), text: Binding(
                    get: { model.state(app).serverUrlDraft },
                    set: { model.setServerUrlDraft($0) }
                ))
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit { Task { await model.saveAndTest(app: app) } }
                .accessibilityIdentifier("settings-server-url")
                .listRowBackground(Palette.surface)
                Button {
                    Task { await model.saveAndTest(app: app) }
                } label: {
                    checkLabel(state, idle: tr("save_and_test_connection"))
                }
                .disabled(state.checking)
                .accessibilityIdentifier("settings-save-server")
                .listRowBackground(Palette.surface)
            }
            if let message = state.message {
                messageRow(message)
                    .listRowBackground(Palette.surface)
            }
        } header: {
            Text(tr("server_url"))
        } footer: {
            if !state.serverActive { Text(tr("server_url_settings_example")) }
        }
    }

    private func checkLabel(_ state: SettingsUiState, idle: String) -> some View {
        HStack(spacing: 10) {
            if state.checking { ProgressView() }
            Text(state.checking ? tr("checking") : idle)
        }
        .foregroundStyle(Palette.accentText)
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
