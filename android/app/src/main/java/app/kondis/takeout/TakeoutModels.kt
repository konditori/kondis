package app.kondis.takeout

import kotlinx.serialization.Serializable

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

/** A Strava takeout import as the server reports it. */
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
