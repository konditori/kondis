package app.kondis.takeout

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import app.kondis.data.logFailure
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

private val Context.takeoutDataStore by preferencesDataStore(name = "takeout_upload")

/**
 * The upload this device started, so it can carry on after the app was closed: which import it feeds, the
 * document it reads (kept readable with a persistable URI permission) and the account it belongs to.
 */
@Serializable
data class SavedTakeoutUpload(
    val accountKey: String,
    val importId: String,
    val uri: String,
    val name: String,
    val size: Long,
)

/** The saved upload of each [TakeoutSource], so a stalled Strava upload and a stalled Kondis one keep apart. */
@Singleton
class TakeoutUploadStore
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
        private val json: Json,
    ) {
        suspend fun load(source: TakeoutSource): SavedTakeoutUpload? {
            val text =
                try {
                    context.takeoutDataStore.data
                        .first()[key(source)]
                } catch (error: IOException) {
                    logFailure(TAG, "Could not read the saved takeout upload", error)
                    null
                } ?: return null
            return runCatching { json.decodeFromString<SavedTakeoutUpload>(text) }
                .logFailure(TAG, "Could not decode the saved takeout upload")
                .getOrNull()
        }

        suspend fun save(
            source: TakeoutSource,
            upload: SavedTakeoutUpload,
        ) {
            context.takeoutDataStore.edit { it[key(source)] = json.encodeToString(upload) }
        }

        suspend fun clear(source: TakeoutSource) {
            context.takeoutDataStore.edit { it.remove(key(source)) }
        }

        private companion object {
            // Strava keeps the key from when there was one import for both kinds of takeout, so an upload saved
            // then resumes as a Strava one; the server files those imports under Strava too.
            val STRAVA_UPLOAD = stringPreferencesKey("upload")
            val KONDIS_UPLOAD = stringPreferencesKey("upload_kondis")

            fun key(source: TakeoutSource) =
                when (source) {
                    TakeoutSource.Strava -> STRAVA_UPLOAD
                    TakeoutSource.Kondis -> KONDIS_UPLOAD
                }
        }
    }

private const val TAG = "KondisTakeout"
