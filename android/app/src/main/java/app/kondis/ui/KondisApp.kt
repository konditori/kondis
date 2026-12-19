package app.kondis.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ShowChart
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.RadioButtonChecked
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ScaffoldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import app.kondis.data.settings.AppSettings
import app.kondis.recording.isActive
import app.kondis.strength.LiveStrengthRoute
import app.kondis.strength.StrengthRoute
import app.kondis.strength.StrengthViewModel
import app.kondis.takeout.TakeoutRoute
import app.kondis.takeout.TakeoutSource
import app.kondis.ui.admin.JobQueuesRoute
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KONDIS_LOGO
import app.kondis.ui.components.KondisButton
import app.kondis.ui.detail.ActivityDetailRoute
import app.kondis.ui.detail.ActivityDiscussionRoute
import app.kondis.ui.detail.BestEffortsRoute
import app.kondis.ui.detail.MatchedRoutesRoute
import app.kondis.ui.feed.FeedRoute
import app.kondis.ui.i18n.tr
import app.kondis.ui.people.PeopleRoute
import app.kondis.ui.profile.ProfileRoute
import app.kondis.ui.record.RecordChooser
import app.kondis.ui.record.RecordRoute
import app.kondis.ui.settings.SettingsRoute
import app.kondis.ui.theme.Kondis
import kotlinx.serialization.Serializable

@Serializable
internal data object FeedKey : NavKey

@Serializable
internal data object RecordKey : NavKey

/** Recording a route with GPS, opened from the Record chooser. */
@Serializable
internal data object RecordGpsKey : NavKey

/** Strength training, opened from the Record chooser. */
@Serializable
internal data object StrengthKey : NavKey

@Serializable
private data class LiveStrengthKey(
    val id: String,
) : NavKey

@Serializable
private data object SettingsKey : NavKey

@Serializable
internal data object YouKey : NavKey

@Serializable
private data object PeopleKey : NavKey

@Serializable
private data class ProfileKey(
    val id: String,
) : NavKey

@Serializable
private data object JobQueuesKey : NavKey

@Serializable
private data class TakeoutKey(
    val source: TakeoutSource,
) : NavKey

@Serializable
private data class ActivityDetailKey(
    val id: String,
) : NavKey

@Serializable
private data class ActivityDiscussionKey(
    val id: String,
) : NavKey

@Serializable
private data class MatchedRoutesKey(
    val id: String,
) : NavKey

@Serializable
private data class BestEffortsKey(
    val sport: String,
    val type: String,
) : NavKey

internal data class Destination(
    val key: NavKey,
    val labelKey: String,
    val icon: ImageVector,
)

internal val destinations =
    listOf(
        Destination(FeedKey, "home", Icons.AutoMirrored.Outlined.ShowChart),
        Destination(RecordKey, "record", Icons.Outlined.RadioButtonChecked),
        Destination(YouKey, "you", Icons.Outlined.Person),
    )

@Composable
fun KondisApp(viewModel: AppViewModel = hiltViewModel()) {
    Box(Modifier.fillMaxSize().background(Kondis.colors.page)) {
        KondisAppContent(viewModel)
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun KondisAppContent(viewModel: AppViewModel) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val loginStage by viewModel.loginStage.collectAsStateWithLifecycle()
    val loginError by viewModel.loginError.collectAsStateWithLifecycle()
    val reauthorizationRequired by viewModel.reauthorizationRequired.collectAsStateWithLifecycle()
    val recording by viewModel.recording.collectAsStateWithLifecycle()
    val recordingActive = recording.mode.isActive

    // Avoid showing the login form for the transient empty settings value at process start.
    if (settings == null) {
        Box(Modifier.fillMaxSize())
        return
    }
    val loadedSettings = settings ?: return

    if (loadedSettings.accessToken == null || reauthorizationRequired) {
        LoginScreen(
            settings = loadedSettings,
            loginStage = loginStage,
            errorMessage = loginError,
            isReauth = reauthorizationRequired && loadedSettings.accessToken != null,
            onCheckServer = viewModel::checkServer,
            onStartBrowserSignIn = viewModel::startExternalAuth,
            onLogin = { email, password ->
                val serverUrl =
                    when (val stage = loginStage) {
                        is LoginStage.DirectReady -> stage.serverUrl
                        is LoginStage.OAuthSignedIn -> stage.serverUrl
                        else -> loadedSettings.serverUrl
                    }
                viewModel.login(serverUrl, email, password)
            },
        )
        return
    }
    val strength: StrengthViewModel = hiltViewModel()
    val strengthSnapshot by strength.snapshot.collectAsStateWithLifecycle()
    val start: Array<NavKey> = if (recordingActive) arrayOf(RecordKey, RecordGpsKey) else arrayOf(FeedKey)
    val backStack = rememberNavBackStack(*start)
    val current = backStack.lastOrNull()
    // A tab stays marked while it shows what it opened, as the feed does beside an activity on a wide window.
    val currentTab = backStack.firstOrNull()
    val showNavigation = !recordingActive
    val keyboardVisible = WindowInsets.isImeVisible

    LaunchedEffect(recordingActive) {
        if (recordingActive && backStack.lastOrNull() != RecordGpsKey) {
            backStack.clear()
            backStack.add(RecordKey)
            backStack.add(RecordGpsKey)
        }
    }

    fun navigateToFeed() {
        backStack.clear()
        backStack.add(FeedKey)
    }

    // What the feed opens replaces whatever it opened before, so on a wide window the pane beside it changes
    // instead of stacking up. On a phone the feed is on top, so this is a plain push.
    fun openFromFeed(key: NavKey) {
        if (backStack.firstOrNull() == FeedKey) {
            while (backStack.size > 1) backStack.removeAt(backStack.lastIndex)
        }
        backStack.add(key)
    }

    fun navigateBack() {
        if (recordingActive) return
        if (backStack.size > 1) {
            backStack.removeAt(backStack.lastIndex)
        } else {
            navigateToFeed()
        }
    }

    fun selectTab(key: NavKey) {
        if (current != key) {
            backStack.clear()
            backStack.add(key)
            // A strength workout in progress opens straight away, as it did on its own tab.
            if (key == RecordKey && strengthSnapshot.document != null) backStack.add(StrengthKey)
        }
    }

    BoxWithConstraints(Modifier.semantics { testTagsAsResourceId = true }) {
        // Tablets, foldables and wide windows move the tabs to a rail and, wider still, keep the feed beside
        // what it opened.
        val wide = maxWidth >= NavigationRailMinWidth
        val twoPane = maxWidth >= TwoPaneMinWidth
        val showRail = showNavigation && wide
        val sceneStrategy = remember(wide, twoPane) { AdaptiveSceneStrategy(wide = wide, twoPane = twoPane) }
        val baseInsets = if (keyboardVisible) WindowInsets.statusBars else ScaffoldDefaults.contentWindowInsets
        Row(Modifier.fillMaxSize()) {
            if (showRail) KondisNavigationRail(current = currentTab, onSelect = ::selectTab)
            Scaffold(
                modifier = Modifier.weight(1f),
                // The rail keeps clear of the start edge's system bars and cutout itself.
                contentWindowInsets =
                    if (showRail) {
                        baseInsets.only(WindowInsetsSides.Vertical + WindowInsetsSides.End)
                    } else {
                        baseInsets
                    },
                bottomBar = {
                    if (showNavigation && !wide && !keyboardVisible) {
                        KondisNavigationBar(current = currentTab, onSelect = ::selectTab)
                    }
                },
            ) { contentPadding ->
                NavDisplay(
                    backStack = backStack,
                    modifier = Modifier.padding(contentPadding).consumeWindowInsets(contentPadding),
                    onBack = ::navigateBack,
                    sceneStrategies = listOf(sceneStrategy),
                    entryProvider =
                        entryProvider {
                            entry<FeedKey>(metadata = mapOf(LIST_PANE to true)) {
                                FeedRoute(
                                    units = loadedSettings.unitSystem,
                                    onActivityClick = { id -> openFromFeed(ActivityDetailKey(id)) },
                                    onPeopleClick = { openFromFeed(PeopleKey) },
                                    onLiveStrengthClick = { id -> openFromFeed(LiveStrengthKey(id)) },
                                )
                            }
                            entry<RecordKey> {
                                RecordChooser(
                                    onGpsActivity = {
                                        viewModel.prepareRecordScreen()
                                        backStack.add(RecordGpsKey)
                                    },
                                    onStrength = { backStack.add(StrengthKey) },
                                )
                            }
                            entry<RecordGpsKey>(metadata = mapOf(FULL_BLEED to true)) {
                                RecordRoute(
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onActivitySaved = { id ->
                                        // Under the feed, so a wide window shows it beside the feed, as iOS does.
                                        backStack.clear()
                                        backStack.add(FeedKey)
                                        backStack.add(ActivityDetailKey(id))
                                    },
                                )
                            }
                            entry<StrengthKey> {
                                StrengthRoute(
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onActivityClick = { id -> backStack.add(ActivityDetailKey(id)) },
                                )
                            }
                            entry<LiveStrengthKey> { key ->
                                LiveStrengthRoute(
                                    key.id,
                                    ::navigateBack,
                                    { id -> backStack.add(ActivityDetailKey(id)) },
                                )
                            }
                            entry<PeopleKey> {
                                PeopleRoute(
                                    onBack = ::navigateBack,
                                    onPersonClick = { id ->
                                        if (id == loadedSettings.accountId) {
                                            backStack.clear()
                                            backStack.add(YouKey)
                                        } else {
                                            backStack.add(ProfileKey(id))
                                        }
                                    },
                                )
                            }
                            entry<ProfileKey> { key ->
                                ProfileRoute(
                                    userId = key.id,
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onActivityClick = { id -> backStack.add(ActivityDetailKey(id)) },
                                    onBestEfforts = { backStack.add(BestEffortsKey("run", "5k")) },
                                    onSettings = {
                                        backStack.clear()
                                        backStack.add(SettingsKey)
                                    },
                                )
                            }
                            entry<SettingsKey> {
                                SettingsRoute(
                                    isAdmin = loadedSettings.isAdmin,
                                    onJobs = { backStack.add(JobQueuesKey) },
                                    onImportTakeout = { source -> backStack.add(TakeoutKey(source)) },
                                )
                            }
                            entry<JobQueuesKey> { JobQueuesRoute(onBack = ::navigateBack) }
                            entry<TakeoutKey> { key -> TakeoutRoute(source = key.source, onBack = ::navigateBack) }
                            entry<YouKey> {
                                ProfileRoute(
                                    userId = null,
                                    units = loadedSettings.unitSystem,
                                    onBack = null,
                                    onActivityClick = { id -> backStack.add(ActivityDetailKey(id)) },
                                    onBestEfforts = { backStack.add(BestEffortsKey("run", "5k")) },
                                    onSettings = {
                                        backStack.clear()
                                        backStack.add(SettingsKey)
                                    },
                                )
                            }
                            entry<ActivityDetailKey> { key ->
                                ActivityDetailRoute(
                                    id = key.id,
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onMatchedRoutes = { id -> backStack.add(MatchedRoutesKey(id)) },
                                    onBestEfforts = { sport, type -> backStack.add(BestEffortsKey(sport, type)) },
                                    onDiscussion = { id -> backStack.add(ActivityDiscussionKey(id)) },
                                    onDeleted = ::navigateBack,
                                )
                            }
                            entry<ActivityDiscussionKey> { key ->
                                ActivityDiscussionRoute(id = key.id, onBack = ::navigateBack)
                            }
                            entry<MatchedRoutesKey> { key ->
                                MatchedRoutesRoute(
                                    id = key.id,
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onActivityClick = { id -> backStack.add(ActivityDetailKey(id)) },
                                )
                            }
                            entry<BestEffortsKey> { key ->
                                BestEffortsRoute(
                                    sport = key.sport,
                                    type = key.type,
                                    units = loadedSettings.unitSystem,
                                    onBack = ::navigateBack,
                                    onActivityClick = { id -> backStack.add(ActivityDetailKey(id)) },
                                    // Switching sport, effort or lift swaps this screen, so back still leaves best efforts.
                                    onNavigate = {
                                        sport,
                                        type,
                                        ->
                                        backStack[backStack.lastIndex] = BestEffortsKey(sport, type)
                                    },
                                )
                            }
                        },
                )
            }
        }
    }
}

/** The tab a screen belongs to, for screens a tab's root opens that still mark that tab. */
internal fun tabOf(key: NavKey?): NavKey? =
    when (key) {
        RecordGpsKey, StrengthKey -> RecordKey
        else -> key
    }

/**
 * Flat bottom bar: a hairline above, and the active tab marked by an orange bar
 * along its top edge, like the active item in the web sidebar.
 */
@Composable
internal fun KondisNavigationBar(
    current: NavKey?,
    onSelect: (NavKey) -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(Kondis.colors.surface)) {
        Hairline()
        Row(Modifier.fillMaxWidth().navigationBarsPadding().height(64.dp)) {
            destinations.forEach { destination ->
                val selected = tabOf(current) == destination.key
                val tint = if (selected) Kondis.colors.accentText else Kondis.colors.textMuted
                Column(
                    modifier =
                        Modifier
                            .weight(1f)
                            .fillMaxSize()
                            .selectable(selected = selected, role = Role.Tab) { onSelect(destination.key) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier
                            .width(28.dp)
                            .height(3.dp)
                            .background(
                                if (selected) Kondis.colors.accent else androidx.compose.ui.graphics.Color.Transparent,
                            ),
                    )
                    Spacer(Modifier.weight(1f))
                    Icon(destination.icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
                    Text(
                        tr(destination.labelKey),
                        modifier = Modifier.padding(top = 3.dp),
                        style = MaterialTheme.typography.labelSmall,
                        color = tint,
                    )
                    Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
internal fun LoginScreen(
    settings: AppSettings,
    loginStage: LoginStage,
    errorMessage: String?,
    isReauth: Boolean,
    onCheckServer: (String) -> Unit,
    onStartBrowserSignIn: () -> Unit,
    onLogin: (String, String) -> Unit,
) {
    var serverUrlDraft by remember(settings.serverUrl) { mutableStateOf(settings.serverUrl) }
    var email by remember { mutableStateOf("") }
    // Not rememberTextFieldState, which would keep the password in saved instance state.
    val password = remember { TextFieldState() }
    val checking = loginStage == LoginStage.CheckingServer
    val showServerField =
        !isReauth && loginStage !is LoginStage.DirectReady &&
            loginStage !is LoginStage.InitialSetupRequired &&
            loginStage !is LoginStage.OAuthReady && loginStage !is LoginStage.OAuthSignedIn

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(KONDIS_LOGO, style = MaterialTheme.typography.headlineMedium)
            Text(
                tr("app_name"),
                modifier = Modifier.padding(start = 10.dp),
                style = MaterialTheme.typography.headlineMedium,
            )
        }
        Spacer(Modifier.height(28.dp))

        if (showServerField) {
            OutlinedTextField(
                value = serverUrlDraft,
                onValueChange = { serverUrlDraft = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text(tr("server_url")) },
                supportingText = { Text(tr("server_url_example")) },
                singleLine = true,
                enabled = !checking,
            )
            Spacer(Modifier.height(8.dp))
            KondisButton(
                onClick = { onCheckServer(serverUrlDraft) },
                enabled = serverUrlDraft.isNotBlank() && !checking,
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (checking) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text(tr("continue"))
                }
            }
        }

        when (val stage = loginStage) {
            is LoginStage.InitialSetupRequired -> {
                Spacer(Modifier.height(12.dp))
                Text(
                    tr("server_requires_setup"),
                )
                Spacer(Modifier.height(8.dp))
                KondisButton(onClick = { onCheckServer(stage.serverUrl) }, modifier = Modifier.fillMaxWidth()) {
                    Text(tr("retry"))
                }
            }

            is LoginStage.UnsupportedGateway -> {
                Spacer(Modifier.height(12.dp))
                Text(stage.reason, color = MaterialTheme.colorScheme.error)
            }

            is LoginStage.OAuthReady -> {
                Spacer(Modifier.height(12.dp))
                if (errorMessage == null) {
                    CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.height(8.dp))
                    Text(tr("opening_identity_provider"))
                }
                Spacer(Modifier.height(8.dp))
                if (errorMessage != null) {
                    KondisButton(onClick = onStartBrowserSignIn, modifier = Modifier.fillMaxWidth()) {
                        Text(tr("retry_in_browser"))
                    }
                }
            }

            is LoginStage.DirectReady, is LoginStage.OAuthSignedIn -> {
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(tr("email")) },
                    singleLine = true,
                )
                OutlinedSecureTextField(
                    state = password,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(tr("password")) },
                )
                Spacer(Modifier.height(8.dp))
                KondisButton(
                    onClick = { onLogin(email, password.text.toString()) },
                    enabled = email.isNotBlank() && password.text.isNotBlank(),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text(tr("auth_sign_in")) }
            }

            LoginStage.EnteringServer, LoginStage.CheckingServer -> {}
        }

        errorMessage?.let {
            Spacer(Modifier.height(12.dp))
            Text(it, color = MaterialTheme.colorScheme.error)
        }
    }
}
