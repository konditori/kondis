import KondisCore
import SwiftUI

/// Server address first, then whatever the server needs: a browser sign-in for a gateway, then the Kondis
/// email and password.
struct LoginView: View {
    @Environment(AppModel.self) private var app
    @State private var serverUrlDraft = ""
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false

    private var stage: LoginStage { app.loginStage }
    private var isReauth: Bool { app.reauthorizationRequired && app.isSignedIn }

    private var showServerField: Bool {
        guard !isReauth else { return false }
        switch stage {
        case .directReady, .initialSetupRequired, .oauthReady, .oauthSignedIn: return false
        default: return true
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Text(verbatim: kondisLogo)
                    Text(tr("app_name"))
                }
                .font(KondisFont.headlineMedium)
                .foregroundStyle(Palette.text)
                .padding(.bottom, 16)

                if showServerField { serverSection }
                stageSection

                if let error = app.loginError {
                    Text(error)
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.danger)
                        .accessibilityIdentifier("login-error")
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.page.ignoresSafeArea())
        .onAppear { if serverUrlDraft.isEmpty { serverUrlDraft = app.settings.serverUrl } }
    }

    private var serverSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledField(label: tr("server_url"), hint: tr("server_url_example")) {
                TextField(tr("server_url"), text: $serverUrlDraft)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .onSubmit(checkServer)
                    .accessibilityIdentifier("server-url")
            }
            .disabled(stage == .checkingServer)
            Button(action: checkServer) {
                if stage == .checkingServer { ProgressView().tint(Palette.onAccent) } else { Text(tr("continue")) }
            }
            .buttonStyle(.kondis)
            .disabled(serverUrlDraft.trimmingCharacters(in: .whitespaces).isEmpty || stage == .checkingServer)
            .accessibilityIdentifier("check-server")
        }
    }

    @ViewBuilder
    private var stageSection: some View {
        switch stage {
        case let .initialSetupRequired(serverUrl):
            Text(tr("server_requires_setup")).font(KondisFont.bodyMedium)
            Button(tr("retry")) { Task { await app.checkServer(serverUrl) } }.buttonStyle(.kondis)
        case let .unsupportedGateway(_, reason):
            Text(reason).font(KondisFont.bodyMedium).foregroundStyle(Palette.danger)
        case .oauthReady:
            if app.loginError == nil {
                HStack(spacing: 8) {
                    ProgressView()
                    Text(tr("opening_identity_provider")).font(KondisFont.bodyMedium)
                }
            } else {
                Button(tr("retry_in_browser")) { Task { await app.startExternalAuth() } }.buttonStyle(.kondis)
            }
        case .directReady, .oauthSignedIn:
            credentialsSection
        case .enteringServer, .checkingServer:
            EmptyView()
        }
    }

    private var credentialsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledField(label: tr("email")) {
                TextField(tr("email"), text: $email)
                    .textContentType(.username)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("email")
            }
            LabeledField(label: tr("password")) {
                SecureField(tr("password"), text: $password)
                    .textContentType(.password)
                    .submitLabel(.go)
                    .onSubmit(signIn)
                    .accessibilityIdentifier("password")
            }
            Button(action: signIn) {
                if busy { ProgressView().tint(Palette.onAccent) } else { Text(tr("auth_sign_in")) }
            }
            .buttonStyle(.kondis)
            .disabled(email.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty || busy)
            .accessibilityIdentifier("sign-in")
        }
    }

    private func checkServer() {
        let draft = serverUrlDraft
        Task { await app.checkServer(draft) }
    }

    private func signIn() {
        guard !busy else { return }
        busy = true
        Task {
            await app.login(email: email, password: password)
            password = ""
            busy = false
        }
    }
}

/// A text field with a label above it and an optional hint below, like a Material outlined field.
struct LabeledField<Field: View>: View {
    let label: String
    var hint: String?
    @ViewBuilder var field: Field

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(KondisFont.labelMedium).foregroundStyle(Palette.textMuted)
            field
                .font(KondisFont.bodyLarge)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surface))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Palette.borderStrong, lineWidth: 1))
            if let hint {
                Text(hint).font(KondisFont.bodySmall).foregroundStyle(Palette.textMuted)
            }
        }
    }
}
