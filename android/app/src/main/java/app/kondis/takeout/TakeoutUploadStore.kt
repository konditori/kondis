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

@Singleton
class TakeoutUploadStore
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
        private val json: Json,
    ) {
        suspend fun load(): SavedTakeoutUpload? {
            val text =
                try {
                    context.takeoutDataStore.data
                        .first()[UPLOAD]
                } catch (error: IOException) {
                    logFailure(TAG, "Could not read the saved takeout upload", error)
                    null
                } ?: return null
            return runCatching { json.decodeFromString<SavedTakeoutUpload>(text) }
                .logFailure(TAG, "Could not decode the saved takeout upload")
                .getOrNull()
        }

        suspend fun save(upload: SavedTakeoutUpload) {
            context.takeoutDataStore.edit { it[UPLOAD] = json.encodeToString(upload) }
        }

        suspend fun clear() {
            context.takeoutDataStore.edit { it.remove(UPLOAD) }
        }

        private companion object {
            val UPLOAD = stringPreferencesKey("upload")
        }
    }

private const val TAG = "KondisTakeout"
