package app.kondis.model

import app.kondis.strength.StrengthSummary
import kotlinx.serialization.Serializable

@Serializable
data class Activity(
    val id: String,
    val sport: String,
    val name: String?,
    val description: String?,
    val excludeFromRankings: Boolean,
    val tags: List<String> = emptyList(),
    val startedAt: String,
    val timezoneOffsetMinutes: Int?,
    val metrics: ActivityMetrics?,
    val createdAt: String,
    val updatedAt: String,
    val topBestEfforts: List<BestEffortSummary>? = null,
    val achievementCount: Int? = null,
    val track: Track? = null,
    val images: List<ActivityImage> = emptyList(),
    val userId: String? = null,
    val athlete: SocialUser? = null,
    val likeCount: Int = 0,
    val commentCount: Int = 0,
    val viewerLiked: Boolean = false,
    val strength: StrengthSummary? = null,
    /** Where the activity was done: a recording's first point, or where a strength workout was logged. */
    val location: Coordinates? = null,
) {
    /** This activity as its page draws it before the detail is there: without what only the detail has. */
    fun withoutDetail() =
        ActivityDetail(
            id = id,
            sport = sport,
            name = name,
            description = description,
            excludeFromRankings = excludeFromRankings,
            tags = tags,
            startedAt = startedAt,
            timezoneOffsetMinutes = timezoneOffsetMinutes,
            metrics = metrics,
            createdAt = createdAt,
            updatedAt = updatedAt,
            track = track,
            analysis = null,
            bestEfforts = null,
            matchedRouteCount = null,
            images = images,
            userId = userId,
            athlete = athlete,
            likeCount = likeCount,
            commentCount = commentCount,
            viewerLiked = viewerLiked,
            strength = strength,
            location = location,
        )
}

/** A position on the map, in degrees. */
@Serializable
data class Coordinates(
    val latitude: Double,
    val longitude: Double,
)

@Serializable
data class SocialUser(
    val id: String,
    val firstName: String,
    val lastName: String,
    val avatarUrl: String? = null,
) {
    val name: String get() = "$firstName $lastName".trim()
}

@Serializable
data class SocialRelation(
    val following: Boolean,
    val incomingRequest: Boolean,
    val outgoingRequest: Boolean,
    val blockedByViewer: Boolean,
    val blockedViewer: Boolean,
)

@Serializable
data class PersonSearchResult(
    val user: SocialUser,
    val relation: SocialRelation,
)

@Serializable
data class LikeState(
    val liked: Boolean,
    val likeCount: Int,
)

@Serializable
data class Comment(
    val id: String,
    val body: String,
    val createdAt: String,
    val updatedAt: String,
    val user: SocialUser,
)

@Serializable
data class CommentPage(
    val comments: List<Comment>,
    val nextCursor: String? = null,
)

/** A photo's new place among the activity's photos; the caption is left as it is. */
@Serializable
data class ActivityImageOrder(
    val sortOrder: Int,
)

/**
 * A photo or video on an activity. Videos share the photos' list, order and endpoints; servers from before videos
 * send no [kind], which reads as a photo.
 */
@Serializable
data class ActivityImage(
    val id: String,
    val kind: String = KIND_IMAGE,
    val caption: String? = null,
    val sortOrder: Int = 0,
    val width: Int? = null,
    val height: Int? = null,
    /** A video's length; null for photos. */
    val durationMs: Long? = null,
    /** `uploading`, `pending`, `processing`, `ready` or `failed`. Activities carry only ready items. */
    val status: String = "ready",
    /** How far a video's conversion has come, 0 to 1, while it is processing. */
    val progress: Double? = null,
    /** Why a video could not be processed, for its owner. */
    val error: String? = null,
    val thumbnail: String? = null,
    /** For a video, its poster frame. */
    val preview: String? = null,
    val original: String? = null,
    /** The MP4 every player plays; videos only. */
    val video: String? = null,
) {
    val isVideo: Boolean get() = kind == KIND_VIDEO

    companion object {
        const val KIND_IMAGE = "image"
        const val KIND_VIDEO = "video"
    }
}

/** What the server is told before a video's bytes are sent. */
@Serializable
data class CreateActivityVideo(
    val filename: String,
    val size: Long,
    val caption: String? = null,
)

/** How much of a video the server holds; [chunkSize] is the length of every chunk but the last. */
@Serializable
data class VideoUploadProgress(
    val size: Long,
    val received: Long = 0,
    val chunkSize: Long,
)

/** A video on its way to an activity: the item as it stands and, while bytes are due, how many arrived. */
@Serializable
data class ActivityVideoUpload(
    val video: ActivityImage,
    val upload: VideoUploadProgress? = null,
)

@Serializable
data class ActivityUpdate(
    val name: String? = null,
    val description: String? = null,
    val excludeFromRankings: Boolean? = null,
    val sport: String? = null,
    val tags: List<String>? = null,
)

@Serializable
data class ActivityMetrics(
    val elapsedTime: Double,
    val movingTime: Double?,
    val distance: Double?,
    val elevationGain: Double?,
    val elevationLoss: Double?,
    val avgSpeed: Double?,
    val maxSpeed: Double?,
    val avgHr: Int?,
    val maxHr: Int?,
    val avgCadence: Double?,
    val maxCadence: Double?,
    val avgPower: Double?,
    val maxPower: Double?,
    val normalizedPower: Double?,
    val calories: Double?,
)

@Serializable
data class BestEffortSummary(
    val type: String,
    val value: Double,
    val overallRank: Int,
    val yearRank: Int,
)

@Serializable
data class BestEffortHistory(
    val sport: String,
    val type: String,
    val valueKind: String,
    val higherIsBetter: Boolean,
    val distance: Double? = null,
    val duration: Double? = null,
    val options: List<BestEffortOption> = emptyList(),
    val efforts: List<BestEffortHistoryEffort> = emptyList(),
)

@Serializable
data class BestEffortOption(
    val type: String,
    val valueKind: String,
)

@Serializable
data class BestEffortHistoryEffort(
    val activityId: String,
    val activityName: String?,
    val sport: String,
    val startedAt: String,
    val elapsedTime: Double,
    val value: Double,
    val overallRank: Int,
    val year: Int,
    val yearRank: Int,
)

@Serializable
data class Track(
    val type: String,
    val coordinates: List<List<Double>>,
) {
    /** Whether this is [full] with some points left out between its ends, as in the feed. */
    fun simplifies(full: Track): Boolean {
        if (coordinates.firstOrNull() != full.coordinates.firstOrNull()) return false
        if (coordinates.lastOrNull() != full.coordinates.lastOrNull()) return false
        val points = full.coordinates.iterator()
        return coordinates.all { point ->
            while (points.hasNext()) if (points.next() == point) return@all true
            false
        }
    }
}

@Serializable
data class ActivityPage(
    val activities: List<Activity>,
    val nextCursor: String?,
    val total: Int,
)

@Serializable
data class ActivityDetail(
    val id: String,
    val sport: String,
    val name: String?,
    val description: String?,
    val excludeFromRankings: Boolean,
    val tags: List<String> = emptyList(),
    val startedAt: String,
    val timezoneOffsetMinutes: Int?,
    val metrics: ActivityMetrics?,
    val createdAt: String,
    val updatedAt: String,
    val track: Track?,
    val analysis: ActivityAnalysis?,
    val bestEfforts: List<BestEffort>?,
    val matchedRouteCount: Int?,
    val images: List<ActivityImage> = emptyList(),
    val userId: String? = null,
    val athlete: SocialUser? = null,
    val likeCount: Int = 0,
    val commentCount: Int = 0,
    val viewerLiked: Boolean = false,
    val strength: StrengthSummary? = null,
    val location: Coordinates? = null,
) {
    fun summary() =
        Activity(
            id = id,
            sport = sport,
            name = name,
            description = description,
            excludeFromRankings = excludeFromRankings,
            tags = tags,
            startedAt = startedAt,
            timezoneOffsetMinutes = timezoneOffsetMinutes,
            metrics = metrics,
            createdAt = createdAt,
            updatedAt = updatedAt,
            track = track,
            images = images,
            userId = userId,
            athlete = athlete,
            likeCount = likeCount,
            commentCount = commentCount,
            viewerLiked = viewerLiked,
            strength = strength,
            location = location,
        )
}

/** The part of an activity that a map to zoom in on needs. */
@Serializable
data class ActivityRoute(
    val track: Track?,
)

@Serializable
data class ActivityAnalysis(
    val splits: List<ActivitySplit>,
)

@Serializable
data class MatchedRouteHistory(
    val sourceActivityId: String,
    val activities: List<Activity>?,
)

@Serializable
data class ActivitySplit(
    val distance: Double,
    val elapsedTime: Double,
    val startTime: Double,
    val endTime: Double,
    val avgHr: Int?,
    val elevationChange: Double?,
)

@Serializable
data class BestEffort(
    val type: String,
    val value: Double,
    val distance: Double,
    val elapsedTime: Double,
    val startTime: Double,
    val endTime: Double,
    val avgHr: Int?,
    val elevationChange: Double?,
    val overallRank: Int,
    val year: Int,
    val yearRank: Int,
)
