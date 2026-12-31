package app.kondis.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import app.kondis.data.failureReason
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/**
 * An action that failed: [key] names the translated message, [reason] says briefly why, untranslated, and
 * [argument] fills in the message's one placeholder, if it has one.
 */
data class ActionError(
    val key: String,
    val reason: String? = null,
    val argument: String? = null,
)

/** The [ActionError] for a failure of the action that [key] describes. */
fun Throwable.toActionError(key: String) = ActionError(key, failureReason())

/** The [ActionError] for a page that could not be loaded: whether the server could not be reached, or refused. */
fun Throwable.toActionError() =
    toActionError(
        when (this) {
            is ConnectException, is UnknownHostException -> "error_network"
            is SocketTimeoutException -> "error_timeout"
            else -> "error_generic"
        },
    )

/** The translated message of [error], with its reason in smaller type below it. */
@Composable
fun ActionErrorText(
    error: ActionError,
    modifier: Modifier = Modifier,
) {
    Column(modifier) {
        Text(
            if (error.argument != null) tr(error.key, error.argument) else tr(error.key),
            color = Kondis.colors.danger,
        )
        error.reason?.let { reason ->
            Text(
                tr("error_reason", reason),
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.textMuted,
            )
        }
    }
}
