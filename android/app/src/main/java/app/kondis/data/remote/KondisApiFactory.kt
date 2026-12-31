package app.kondis.data.remote
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.settings.AppSettings
import kotlinx.serialization.json.Json
import okhttp3.Cache
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.time.Duration
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class KondisApiFactory
    @Inject
    constructor(
        private val client: OkHttpClient,
        private val json: Json,
        private val externalAuthManager: ExternalAuthManager,
    ) {
        /** Pictures wait for each other, five at a time, and nothing else waits for them. */
        private val imageRequests = Dispatcher()

        /**
         * Builds an API client for [settings]'s server, attaching a fresh perimeter OAuth access
         * token (see [ExternalAuthManager]) whenever the deployment is signed in through one. This is
         * the standard way to reach the API; use [create] directly only for requests that must
         * bypass the current session (for example the capability probe).
         */
        suspend fun create(settings: AppSettings): KondisApi =
            create(settings.serverUrl, settings.accessToken, externalAuthManager.freshAccessTokenOrNull())

        /**
         * [create] with room for large request bodies: a 16 MiB takeout chunk, a photo or a long recording on a slow
         * uplink, or a server that takes a while to store it, outlasts the client's default ten-second timeouts.
         */
        suspend fun createForLargeUploads(settings: AppSettings): KondisApi =
            create(
                settings.serverUrl,
                settings.accessToken,
                externalAuthManager.freshAccessTokenOrNull(),
                timeout = LARGE_UPLOAD_TIMEOUT,
            )

        /**
         * An HTTP client for media the API links to, such as an activity video's stream, that a player fetches
         * itself rather than through [KondisApi]. It adds the same headers as the API client, but only to requests
         * for [settings]'s server, and follows no redirects, so the credentials never reach another origin.
         */
        suspend fun mediaClient(settings: AppSettings): OkHttpClient {
            val headers = authHeaders(settings.accessToken, externalAuthManager.freshAccessTokenOrNull())
            val server = runCatching { normalizeBaseUrl(settings.serverUrl) }.getOrNull()?.toHttpUrlOrNull()
            return client
                .newBuilder()
                .followRedirects(false)
                .followSslRedirects(false)
                .addInterceptor { chain ->
                    val request = chain.request()
                    if (server == null || !sameOrigin(server, request.url)) return@addInterceptor chain.proceed(request)
                    val builder = request.newBuilder()
                    headers.forEach { (name, value) -> builder.header(name, value) }
                    chain.proceed(builder.build())
                }.build()
        }

        /**
         * An API client for photos and profile pictures, which keeps what it downloads in [cache]. The credentials
         * only go to [settings]'s server: the pictures may be on a public media host.
         */
        suspend fun createForImages(
            settings: AppSettings,
            cache: Cache,
        ): KondisApi =
            api(
                settings.serverUrl,
                mediaClient(settings)
                    .newBuilder()
                    .dispatcher(imageRequests)
                    .cache(cache)
                    .build(),
            )

        /**
         * @param accessToken the Kondis-issued session token, sent in a dedicated header so it never
         *   collides with a perimeter gateway's own `Authorization` bearer token.
         * @param externalAccessToken the perimeter OAuth/OIDC access token, when the deployment is
         *   behind one (for example Cloudflare Access Managed OAuth); sent as `Authorization: Bearer`,
         *   matching what any such gateway expects to see.
         */
        fun create(
            baseUrl: String,
            accessToken: String? = null,
            externalAccessToken: String? = null,
            timeout: Duration? = null,
        ): KondisApi =
            api(
                baseUrl,
                client
                    .newBuilder()
                    .apply {
                        if (timeout != null) {
                            readTimeout(timeout)
                            writeTimeout(timeout)
                        }
                    }.followRedirects(false)
                    .followSslRedirects(false)
                    .addInterceptor { chain ->
                        val requestBuilder = chain.request().newBuilder()
                        authHeaders(accessToken, externalAccessToken).forEach { (name, value) ->
                            requestBuilder.header(name, value)
                        }
                        chain.proceed(requestBuilder.build())
                    }.build(),
            )

        private fun api(
            baseUrl: String,
            client: OkHttpClient,
        ): KondisApi =
            Retrofit
                .Builder()
                .baseUrl(normalizeApiBaseUrl(baseUrl))
                .client(client)
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(KondisApi::class.java)

        companion object {
            private const val API_BASE_PATH = "/api/v1/"
            private val LARGE_UPLOAD_TIMEOUT: Duration = Duration.ofMinutes(2)

            /** Whether [url] is on [server]'s scheme, host and port: only there do the credentials go. */
            internal fun sameOrigin(
                server: HttpUrl,
                url: HttpUrl,
            ): Boolean = server.scheme == url.scheme && server.host == url.host && server.port == url.port

            internal fun authHeaders(
                accessToken: String?,
                externalAccessToken: String?,
            ): Map<String, String> =
                buildMap {
                    if (externalAccessToken != null) put("Authorization", "Bearer $externalAccessToken")
                    if (accessToken != null) put("X-Kondis-Authorization", "Bearer $accessToken")
                }

            /**
             * Turns what someone typed as the server address into the deployment root URL that is
             * stored and called, without a trailing slash. An address without a scheme gets
             * `https://`, so `kondis.example.com` and `192.168.1.10:2293` both work; plain HTTP must
             * be asked for with an explicit `http://`. A scheme is only recognised by `://`, since
             * `192.168.1.10:2293` would otherwise read as the scheme `192.168.1.10`. A query or fragment, as in an
             * address copied from the browser, is dropped.
             */
            fun normalizeBaseUrl(value: String): String {
                val trimmed = value.trim()
                val hasScheme = "://" in trimmed
                require(!hasScheme || trimmed.substringBefore("://").lowercase() in setOf("http", "https")) {
                    "Server URL must use http:// or https://"
                }
                val withScheme = if (hasScheme) trimmed else "https://$trimmed"
                val url = withScheme.toHttpUrlOrNull() ?: throw IllegalArgumentException("Server URL is invalid")
                val path = url.encodedPath.trimEnd('/')
                require(path.isEmpty()) {
                    "Enter the server URL (without ${API_BASE_PATH.trimEnd('/')})"
                }
                return url
                    .newBuilder()
                    .encodedPath("/")
                    .query(null)
                    .fragment(null)
                    .build()
                    .toString()
                    .trimEnd('/')
            }

            private fun normalizeApiBaseUrl(value: String): String {
                val baseUrl = normalizeBaseUrl(value)
                return baseUrl.trimEnd('/') + API_BASE_PATH
            }
        }
    }
