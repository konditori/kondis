package app.kondis.takeout

import kotlinx.serialization.Serializable

/**
 * Where a takeout comes from. Each source has its own imports on the server, under `upload/[wire]/imports`, and
 * takes only its own kind of archive. The keys name the text the takeout screen shows for it.
 */
enum class TakeoutSource(
    val wire: String,
    val titleKey: String,
    val descriptionKey: String,
    val howToKey: String,
    val chooseZipKey: String,
) {
    Strava("strava", "import_strava_title", "import_strava_description", "takeout_how_to", "strava_choose_zip"),
    Kondis(
        "kondis",
        "import_kondis_title",
        "import_kondis_description",
        "kondis_takeout_how_to",
        "kondis_choose_zip",
    ),
    ;

    /** The API path its imports live under, as a server administrator sees it. */
    val apiPath: String get() = "/api/v1/upload/$wire/imports"
}

/** The archive a takeout import receives in chunks; see docs-takeout-contract.md. */
@Serializable
data class TakeoutArchive(
    val name: String,
    val size: Long,
    val received: Long = 0,
    val chunkSize: Long,
)

@Serializable
data class TakeoutFailure(
    val itemKey: String,
    val name: String? = null,
    val error: String? = null,
)

/** A takeout import as the server reports it. */
@Serializable
data class TakeoutImport(
    val importId: String,
    val status: String,
    /** Null only for imports made before chunked uploads existed. */
    val archive: TakeoutArchive? = null,
    /** Activities found in the archive; null until it is scanned. */
    val total: Int? = null,
    val uploaded: Int = 0,
    val processed: Int = 0,
    val failed: Int = 0,
    val duplicates: Int = 0,
    val error: String? = null,
    val failures: List<TakeoutFailure> = emptyList(),
    val createdAt: String,
    val updatedAt: String,
) {
    val state: TakeoutStatus get() = TakeoutStatus.from(status)

    /** Activities that were imported as new, not counting duplicates and failures. */
    val imported: Int get() = (processed - duplicates - failed).coerceAtLeast(0)
}

@Serializable
data class TakeoutImportList(
    val imports: List<TakeoutImport> = emptyList(),
)

@Serializable
data class CreateTakeoutImport(
    val name: String,
    val size: Long,
)

@Serializable
data class ServerCapabilities(
    val uploads: UploadCapabilities? = null,
)

@Serializable
data class UploadCapabilities(
    val limits: UploadLimits? = null,
    /** Servers from before videos leave it out: they take none. */
    val video: VideoCapabilities? = null,
)

/** Whether the server takes activity videos, and how large and how long. */
@Serializable
data class VideoCapabilities(
    val enabled: Boolean = false,
    val maxBytes: Long? = null,
    val chunkBytes: Long? = null,
    val maxDurationSeconds: Long? = null,
)

@Serializable
data class UploadLimits(
    val takeoutArchiveBytes: Long? = null,
)

enum class TakeoutStatus(
    val wire: String,
) {
    Receiving("receiving"),
    Scanning("scanning"),
    Uploading("uploading"),
    Processing("processing"),
    Completed("completed"),
    Failed("failed"),
    Cancelled("cancelled"),
    ;

    val finished: Boolean get() = this == Completed || this == Failed || this == Cancelled

    companion object {
        /** A status this app does not know yet reads as processing: the server is still busy with it. */
        fun from(value: String): TakeoutStatus = entries.firstOrNull { it.wire == value } ?: Processing
    }
}
