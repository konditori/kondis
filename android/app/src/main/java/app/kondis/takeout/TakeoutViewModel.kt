package app.kondis.takeout

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.logFailure
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** The takeout screen of one [TakeoutSource]; make it with [Factory], keyed by the source. */
@HiltViewModel(assistedFactory = TakeoutViewModel.Factory::class)
class TakeoutViewModel
    @AssistedInject
    constructor(
        @Assisted source: TakeoutSource,
        importers: TakeoutImporters,
    ) : ViewModel() {
        private val importer = importers[source]

        val state: StateFlow<TakeoutState> = importer.state

        private var pollJob: Job? = null

        init {
            viewModelScope.launch {
                runCatching { importer.open() }.logFailure(TAG, "Could not open the takeout import")
            }
        }

        /**
         * Follows the import on the server while the screen is visible: every second while it changes, backing
         * off to every five seconds while it does not.
         */
        fun setVisible(visible: Boolean) {
            pollJob?.cancel()
            if (!visible) return
            pollJob =
                viewModelScope.launch {
                    var wait = POLL_MIN_MILLIS
                    while (isActive) {
                        val changed =
                            runCatching { importer.poll() }
                                .logFailure(TAG, "Could not follow the takeout import")
                                .getOrNull()
                        wait = if (changed == true) POLL_MIN_MILLIS else minOf(wait + POLL_MIN_MILLIS, POLL_MAX_MILLIS)
                        delay(wait)
                    }
                }
        }

        /** A file the user picked: the one to resume when an upload waits for it, else a new import. */
        fun pick(uri: Uri) {
            if (state.value.resume != null) importer.resume(uri) else importer.start(uri)
        }

        fun resume() = importer.resume()

        fun cancel() = importer.cancel()

        fun importAnother() = importer.dismiss()

        fun dismissNotice() = importer.dismissNotice()

        @AssistedFactory
        interface Factory {
            fun create(source: TakeoutSource): TakeoutViewModel
        }

        private companion object {
            const val POLL_MIN_MILLIS = 1_000L
            const val POLL_MAX_MILLIS = 5_000L
        }
    }

private const val TAG = "KondisTakeout"
