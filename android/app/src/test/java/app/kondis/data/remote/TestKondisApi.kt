package app.kondis.data.remote

import kotlinx.serialization.json.Json
import mockwebserver3.MockWebServer
import okhttp3.MediaType.Companion.toMediaType
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

private val json = Json { ignoreUnknownKeys = true }

/** This server's API, set up as [KondisApiFactory] does but without the session's headers. */
fun MockWebServer.kondisApi(): KondisApi =
    Retrofit
        .Builder()
        .baseUrl(url("/api/v1/"))
        .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
        .build()
        .create(KondisApi::class.java)
