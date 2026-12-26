package app.kondis.data.remote

import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityImageOrder
import app.kondis.model.ActivityPage
import app.kondis.model.ActivityRoute
import app.kondis.model.ActivityTotals
import app.kondis.model.ActivityUpdate
import app.kondis.model.ActivityVideoUpload
import app.kondis.model.BestEffortHistory
import app.kondis.model.Comment
import app.kondis.model.CommentPage
import app.kondis.model.CreateActivityVideo
import app.kondis.model.LikeState
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.PersonSearchResult
import app.kondis.model.ProfileRecords
import app.kondis.strength.ActiveStrength
import app.kondis.strength.ExerciseDetail
import app.kondis.strength.FinishStrength
import app.kondis.strength.LiftBests
import app.kondis.strength.StartStrength
import app.kondis.strength.StrengthDocument
import app.kondis.strength.StrengthExercise
import app.kondis.strength.StrengthExerciseContext
import app.kondis.strength.StrengthHistory
import app.kondis.strength.StrengthLiveActivity
import app.kondis.strength.StrengthLiveView
import app.kondis.strength.StrengthOps
import app.kondis.strength.StrengthPreferences
import app.kondis.strength.StrengthRoutine
import app.kondis.takeout.CreateTakeoutImport
import app.kondis.takeout.ServerCapabilities
import app.kondis.takeout.TakeoutImport
import app.kondis.takeout.TakeoutImportList
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Multipart
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Part
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming
import retrofit2.http.Url

@Serializable data class LoginRequest(
    val email: String,
    val password: String,
)

@Serializable data class LoginResponse(
    val accessToken: String,
    val user: LoginUserResponse,
)

@Serializable data class LoginUserResponse(
    val id: String,
    val role: String = "user",
    val unitSystem: String? = null,
)

@Serializable data class CurrentUserResponse(
    val id: String,
    val email: String,
    val firstName: String,
    val lastName: String,
    val role: String,
    val unitSystem: String? = null,
)

@Serializable data class LiveActivityCreateRequest(
    val clientSessionId: String,
    val sport: String,
    val startedAt: String,
)

@Serializable data class LivePointRequest(
    val sequence: Int,
    val recordedAt: String,
    val latitude: Double,
    val longitude: Double,
    val altitude: Double? = null,
    val accuracyMeters: Float,
)

@Serializable data class LiveActivityPointsRequest(
    val points: List<LivePointRequest>,
    val elapsedSeconds: Long,
    val distanceMeters: Double,
)

@Serializable data class LiveActivityStateRequest(
    val status: String,
    val elapsedSeconds: Long,
    val distanceMeters: Double,
)

@Serializable data class LiveActivityResponse(
    val id: String,
    val lastSequence: Int,
)

@Serializable data class LiveActivityShareResponse(
    val token: String,
    val expiresAt: String? = null,
)

/** Where the server is with an uploaded activity file. */
@Serializable data class ActivityUpload(
    val status: String,
    val error: String? = null,
    val activityId: String? = null,
) {
    companion object {
        const val PARSED = "parsed"
        const val DUPLICATE = "duplicate"
        const val FAILED = "failed"
    }
}

@Serializable data class ActivityUploadList(
    val uploads: List<ActivityUpload>,
)

@Serializable data class CommentCreateRequest(
    val body: String,
)

@Serializable data class ActivityEventsTicketResponse(
    val token: String,
)

@Serializable data class JobCountsResponse(
    val active: Int,
    val queued: Int,
    val deferred: Int,
    val ready: Int,
    val failed: Int,
    val total: Int,
)

@Serializable data class QueueStateResponse(
    val paused: Boolean,
)

@Serializable data class QueueStatusResponse(
    val jobCounts: JobCountsResponse,
    val queueStatus: QueueStateResponse,
)

@Serializable data class AllJobStatusResponse(
    val activityParsing: QueueStatusResponse,
    val backgroundTask: QueueStatusResponse,
    val imageProcessing: QueueStatusResponse,
    val storage: QueueStatusResponse,
    /** Servers from before videos have no such queue. */
    val videoProcessing: QueueStatusResponse? = null,
)

@Serializable data class JobHistoryEntryResponse(
    val id: String,
    val name: String,
    val queue: String,
    val status: String,
    val createdAt: String,
    val startedAt: String? = null,
    val finishedAt: String? = null,
    val durationMs: Long? = null,
    val attempt: Int,
    val error: String? = null,
)

@Serializable data class JobHistoryResponse(
    val jobs: List<JobHistoryEntryResponse>,
)

@Serializable data class QueueCommandRequest(
    val command: String,
)

interface KondisApi {
    @GET("strength/workouts/active")
    suspend fun activeStrength(): ActiveStrength

    @GET("strength/workouts")
    suspend fun strengthHistory(
        @Query("limit") limit: Int = 20,
    ): StrengthHistory

    @POST("strength/workouts")
    suspend fun startStrength(
        @Body input: StartStrength,
    ): StrengthDocument

    @GET("strength/workouts/{id}")
    suspend fun strengthWorkout(
        @Path("id") id: String,
    ): StrengthDocument

    @POST("strength/workouts/{id}/ops")
    suspend fun applyStrengthOps(
        @Path("id") id: String,
        @Body ops: StrengthOps,
    ): JsonObject

    @POST("strength/workouts/{id}/finish")
    suspend fun finishStrength(
        @Path("id") id: String,
        @Body input: FinishStrength,
    ): StrengthDocument

    @DELETE("strength/workouts/{id}")
    suspend fun discardStrength(
        @Path("id") id: String,
    )

    @GET("strength/exercises")
    suspend fun strengthExercises(): List<StrengthExercise>

    @GET("strength/exercises/{id}/context")
    suspend fun strengthExerciseContext(
        @Path("id") id: String,
    ): StrengthExerciseContext

    @GET("strength/bests")
    suspend fun strengthBests(): List<LiftBests>

    @GET("strength/exercises/{id}")
    suspend fun strengthExerciseDetail(
        @Path("id") id: String,
    ): ExerciseDetail

    @GET("strength/routines")
    suspend fun strengthRoutines(): List<StrengthRoutine>

    /** Saves only the preferences in [changes]; the answer holds all of them. */
    @PATCH("strength/preferences")
    suspend fun updateStrengthPreferences(
        @Body changes: JsonObject,
    ): StrengthPreferences

    @GET("live-activities")
    suspend fun liveStrengthActivities(): List<StrengthLiveActivity>

    @GET("strength/workouts/{id}/live")
    suspend fun liveStrengthWorkout(
        @Path("id") id: String,
    ): StrengthLiveView

    @POST("auth/login")
    suspend fun login(
        @Body request: LoginRequest,
    ): LoginResponse

    @POST("auth/logout")
    suspend fun logout()

    @GET("auth/me")
    suspend fun me(): CurrentUserResponse

    /** Saves only the profile fields in [changes], such as {"unitSystem": "imperial"}. */
    @PATCH("users/me")
    suspend fun updateMe(
        @Body changes: JsonObject,
    ): JsonObject

    @POST("auth/activity-events-ticket")
    suspend fun activityEventsTicket(): ActivityEventsTicketResponse

    @GET("jobs")
    suspend fun jobStatus(): AllJobStatusResponse

    @GET("jobs/history")
    suspend fun jobHistory(
        @Query("limit") limit: Int = 75,
    ): JobHistoryResponse

    @PUT("jobs/{name}")
    suspend fun updateJobQueue(
        @Path("name") name: String,
        @Body request: QueueCommandRequest,
    ): QueueStatusResponse

    @POST("live-activities")
    suspend fun createLiveActivity(
        @Body request: LiveActivityCreateRequest,
    ): LiveActivityResponse

    @POST("live-activities/{id}/points")
    suspend fun uploadLivePoints(
        @Path("id") id: String,
        @Body request: LiveActivityPointsRequest,
    ): LiveActivityResponse

    @PATCH("live-activities/{id}")
    suspend fun updateLiveActivity(
        @Path("id") id: String,
        @Body request: LiveActivityStateRequest,
    ): LiveActivityResponse

    @POST("live-activities/{id}/share")
    suspend fun createLiveActivityShare(
        @Path("id") id: String,
    ): LiveActivityShareResponse

    @DELETE("live-activities/{id}")
    suspend fun discardLiveActivity(
        @Path("id") id: String,
    )

    @GET("activities")
    suspend fun activities(
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 50,
        @Query("search") search: String? = null,
    ): ActivityPage

    @GET("feed")
    suspend fun feed(
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 50,
        @Query("search") search: String? = null,
    ): ActivityPage

    /**
     * What an activity's page shows. Its track has the points that show on a map of the whole route; [activityRoute]
     * has all of them. An older server sends everything here.
     */
    @GET("activities/{id}?track=simplified&analysis=splits")
    suspend fun activity(
        @Path("id") id: String,
    ): ActivityDetail

    /** An activity's track with every recorded point. */
    @GET("activities/{id}?analysis=none")
    suspend fun activityRoute(
        @Path("id") id: String,
    ): ActivityRoute

    @PUT("activities/{id}/like")
    suspend fun like(
        @Path("id") id: String,
    ): LikeState

    @DELETE("activities/{id}/like")
    suspend fun unlike(
        @Path("id") id: String,
    ): LikeState

    @GET("activities/{id}/comments")
    suspend fun comments(
        @Path("id") id: String,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 50,
    ): CommentPage

    @POST("activities/{id}/comments")
    suspend fun comment(
        @Path("id") id: String,
        @Body request: CommentCreateRequest,
    ): Comment

    @GET("people")
    suspend fun people(
        @Query("query") query: String,
    ): List<PersonSearchResult>

    @GET("people/{id}")
    suspend fun person(
        @Path("id") id: String,
    ): PersonSearchResult

    /** A page of someone's log, without the route tracks: the log draws no maps. */
    @GET("people/{id}/activities")
    suspend fun personActivities(
        @Path("id") id: String,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 50,
        @Query("track") track: String = "none",
    ): ActivityPage

    /** Totals per local month and sport; [timeZone] places activities saved without an offset. */
    @GET("people/{id}/activities/totals")
    suspend fun personActivityTotals(
        @Path("id") id: String,
        @Query("timeZone") timeZone: String,
    ): ActivityTotals

    @GET("people/{id}/records")
    suspend fun personRecords(
        @Path("id") id: String,
    ): ProfileRecords

    @PUT("people/{id}/block")
    suspend fun block(
        @Path("id") id: String,
    )

    @DELETE("people/{id}/block")
    suspend fun unblock(
        @Path("id") id: String,
    )

    @POST("people/{id}/follow-request")
    suspend fun follow(
        @Path("id") id: String,
    )

    @DELETE("people/{id}/follow-request")
    suspend fun cancelFollowRequest(
        @Path("id") id: String,
    )

    @DELETE("people/{id}/follow")
    suspend fun unfollow(
        @Path("id") id: String,
    )

    @PUT("activities/{id}")
    suspend fun updateActivity(
        @Path("id") id: String,
        @Body update: ActivityUpdate,
    ): Activity

    @DELETE("activities/{id}")
    suspend fun deleteActivity(
        @Path("id") id: String,
    )

    @GET("activities/{id}/matched-routes")
    suspend fun matchedRoutes(
        @Path("id") id: String,
    ): MatchedRouteHistory

    @GET("activities/best-efforts/{sport}/{type}")
    suspend fun bestEfforts(
        @Path("sport") sport: String,
        @Path("type") type: String,
    ): BestEffortHistory

    @Multipart
    @POST("upload/activity")
    suspend fun uploadActivity(
        @Part externalId: MultipartBody.Part,
        @Part file: MultipartBody.Part,
    )

    /** The upload sent with this externalId, if any. Servers from before uploads could be looked up answer 404. */
    @GET("uploads")
    suspend fun uploads(
        @Query("externalId") externalId: String,
    ): ActivityUploadList

    /** The photo goes as the raw body: firewalls such as Cloudflare's OWASP rules block some JPEGs sent as multipart. */
    @POST("activities/{id}/images")
    suspend fun uploadActivityImage(
        @Path("id") id: String,
        @Body image: RequestBody,
        @Query("filename") filename: String? = null,
        @Query("caption") caption: String? = null,
    ): ActivityImage

    @PATCH("activities/{activityId}/images/{imageId}")
    suspend fun updateActivityImage(
        @Path("activityId") activityId: String,
        @Path("imageId") imageId: String,
        @Body order: ActivityImageOrder,
    ): ActivityImage

    @DELETE("activities/{activityId}/images/{imageId}")
    suspend fun deleteActivityImage(
        @Path("activityId") activityId: String,
        @Path("imageId") imageId: String,
    )

    /** Starts a video upload: the server makes the item, still `uploading`, and says how to send its bytes. */
    @POST("activities/{activityId}/videos")
    suspend fun createActivityVideo(
        @Path("activityId") activityId: String,
        @Body request: CreateActivityVideo,
    ): ActivityVideoUpload

    /**
     * Sends the video's bytes from [offset], `min(chunkSize, size - offset)` of them. A chunk the server already
     * holds answers with its current state; 409 when [offset] is past what it holds or it takes no more chunks.
     */
    @PUT("activities/{activityId}/videos/{videoId}/upload")
    suspend fun uploadActivityVideoChunk(
        @Path("activityId") activityId: String,
        @Path("videoId") videoId: String,
        @Query("offset") offset: Long,
        @Body chunk: RequestBody,
    ): ActivityVideoUpload

    /** The owner's view of a video: how much has arrived, then how its conversion goes. */
    @GET("activities/{activityId}/videos/{videoId}")
    suspend fun activityVideo(
        @Path("activityId") activityId: String,
        @Path("videoId") videoId: String,
    ): ActivityVideoUpload

    /** Upload formats and limits, such as the largest takeout the server takes. */
    @GET("capabilities")
    suspend fun capabilities(): ServerCapabilities

    /**
     * Starts a takeout import from [source] (a [app.kondis.takeout.TakeoutSource.wire]) in `receiving`; cancels
     * the user's other imports from the same source still receiving.
     */
    @POST("upload/{source}/imports")
    suspend fun createTakeoutImport(
        @Path("source") source: String,
        @Body request: CreateTakeoutImport,
    ): TakeoutImport

    /**
     * Sends the archive's bytes from [offset], `min(chunkSize, size - offset)` of them, as
     * `application/octet-stream`. 409 when [offset] is past what the server holds: fetch the import and go on
     * from `archive.received`.
     */
    @PUT("upload/{source}/imports/{id}/archive")
    suspend fun uploadTakeoutChunk(
        @Path("source") source: String,
        @Path("id") id: String,
        @Query("offset") offset: Long,
        @Body chunk: RequestBody,
    ): TakeoutImport

    @GET("upload/{source}/imports/{id}")
    suspend fun takeoutImport(
        @Path("source") source: String,
        @Path("id") id: String,
    ): TakeoutImport

    /** The user's ten most recent takeout imports from [source], newest first. */
    @GET("upload/{source}/imports")
    suspend fun takeoutImports(
        @Path("source") source: String,
    ): TakeoutImportList

    @POST("upload/{source}/imports/{id}/cancel")
    suspend fun cancelTakeoutImport(
        @Path("source") source: String,
        @Path("id") id: String,
    )

    @Streaming
    @GET
    suspend fun activityImage(
        @Url path: String,
    ): ResponseBody
}
