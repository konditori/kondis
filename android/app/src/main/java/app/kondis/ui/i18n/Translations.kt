package app.kondis.ui.i18n

import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import java.util.concurrent.ConcurrentHashMap

private val legacyKeys =
    setOf("app_name", "recording_channel_name", "recording_channel_description", "recording_notification_title")

private fun androidResourceName(key: String) = if (key in legacyKeys) key else "i18n_$key"

/** Resource ids by key. Finding one by name searches every string of the app; the id is the same in every language. */
private val resourceIds = ConcurrentHashMap<String, Int>()

@SuppressLint("DiscouragedApi")
private fun Context.resourceId(key: String): Int =
    resourceIds.getOrPut(key) {
        val id = resources.getIdentifier(androidResourceName(key), "string", packageName)
        check(id != 0) { "Unknown translation key: $key" }
        id
    }

/**
 * Resolves a string from the generated Android resources. Resource names are
 * the keys in the repository-level i18n catalog.
 */
@Composable
fun tr(
    key: String,
    vararg formatArgs: Any,
): String = stringResource(LocalContext.current.resourceId(key), *formatArgs)

fun Context.tr(
    key: String,
    vararg formatArgs: Any,
): String = getString(resourceId(key), *formatArgs)
