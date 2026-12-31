package app.kondis.data.auth

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Headers
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class ServerCapabilityProberTest {
    private lateinit var server: MockWebServer
    private lateinit var prober: ServerCapabilityProber

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val context = ApplicationProvider.getApplicationContext<Application>()
        prober = ServerCapabilityProber(context, OkHttpClient(), Json { ignoreUnknownKeys = true })
    }

    @After
    fun tearDown() {
        server.close()
    }

    @Test
    fun `a clean 200 response means the deployment can be signed in to directly`() =
        runTest {
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to response(200, "{\"direct\":true}"),
                    "/api/v1/auth/setup" to response(200, "{\"setupRequired\":false}"),
                )

            val capability = prober.probe(serverUrl())

            assertEquals(ServerCapability.Direct, capability)
        }

    @Test
    fun `reports when the server still needs initial setup`() =
        runTest {
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to response(200, "{\"direct\":true}"),
                    "/api/v1/auth/setup" to response(200, "{\"setupRequired\":true}"),
                )

            val capability = prober.probe(serverUrl())

            assertEquals(ServerCapability.InitialSetupRequired, capability)
        }

    @Test
    fun `path-specific resource metadata still requests a token for the configured server`() =
        runTest {
            val resourceMetadataUrl = server.url("/.well-known/oauth-protected-resource").toString()
            val issuer = server.url("/").toString()
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to
                        response(
                            401,
                            body = "",
                            headers =
                                Headers
                                    .Builder()
                                    .add(
                                        "WWW-Authenticate",
                                        "Bearer resource_metadata=\"$resourceMetadataUrl\"",
                                    ).build(),
                        ),
                    "/.well-known/oauth-protected-resource" to
                        response(
                            200,
                            """{"resource":"${server.url(
                                "/api/v1/auth/capabilities",
                            )}","authorization_servers":["$issuer"],"scopes_supported":["profile"]}""",
                        ),
                    "/.well-known/oauth-authorization-server" to
                        response(
                            200,
                            """{"issuer":"$issuer","authorization_endpoint":"${issuer}authorize","token_endpoint":"${issuer}token"}""",
                        ),
                )

            val capability = prober.probe(serverUrl()) as ServerCapability.ExternalOAuth

            assertEquals(server.url("/api/v1").toString(), capability.resource)
            assertEquals(listOf("profile"), capability.scopes)
        }

    @Test
    fun `finds an issuer that puts its OpenID configuration after its own path`() =
        runTest {
            val resourceMetadataUrl = server.url("/.well-known/oauth-protected-resource").toString()
            val issuer = server.url("/realms/home").toString()
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to
                        response(
                            401,
                            body = "",
                            headers =
                                Headers
                                    .Builder()
                                    .add("WWW-Authenticate", "Bearer resource_metadata=\"$resourceMetadataUrl\"")
                                    .build(),
                        ),
                    "/.well-known/oauth-protected-resource" to
                        response(200, """{"resource":"$issuer","authorization_servers":["$issuer"]}"""),
                    "/realms/home/.well-known/openid-configuration" to
                        response(
                            200,
                            """{"issuer":"$issuer","authorization_endpoint":"$issuer/auth","token_endpoint":"$issuer/token"}""",
                        ),
                )

            val capability = prober.probe(serverUrl()) as ServerCapability.ExternalOAuth

            assertEquals("$issuer/auth", capability.authorizationEndpoint)
        }

    @Test
    fun `a bare 401 challenge falls back to the Cloudflare-documented direct well-known shape`() =
        runTest {
            val issuer = server.url("/").toString()
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to
                        response(
                            401,
                            body = "",
                            headers =
                                Headers
                                    .Builder()
                                    .add(
                                        "WWW-Authenticate",
                                        "Bearer realm=\"Cloudflare Access\"",
                                    ).build(),
                        ),
                    "/.well-known/oauth-authorization-server" to
                        response(
                            200,
                            """{"issuer":"$issuer","authorization_endpoint":"${issuer}authorize","token_endpoint":"${issuer}token"}""",
                        ),
                )

            val capability = prober.probe(serverUrl()) as ServerCapability.ExternalOAuth

            assertEquals("${issuer}authorize", capability.authorizationEndpoint)
        }

    @Test
    fun `a 401 with no discoverable metadata anywhere is reported as an unsupported gateway`() =
        runTest {
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to response(401, ""),
                )

            val capability = prober.probe(serverUrl())

            assertTrue(capability is ServerCapability.UnsupportedGateway)
            assertTrue((capability as ServerCapability.UnsupportedGateway).reason.contains("does not advertise"))
        }

    @Test
    fun `a redirect to a Cloudflare Access login page names Managed OAuth as the fix`() =
        runTest {
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to
                        response(
                            302,
                            "",
                            Headers
                                .Builder()
                                .add(
                                    "Location",
                                    "https://myteam.cloudflareaccess.com/cdn-cgi/access/login",
                                ).build(),
                        ),
                )

            val capability = prober.probe(serverUrl())

            assertTrue(capability is ServerCapability.UnsupportedGateway)
            assertTrue((capability as ServerCapability.UnsupportedGateway).reason.contains("Managed OAuth"))
        }

    @Test
    fun `a redirect to an unrecognized login page is reported generically`() =
        runTest {
            server.dispatcher =
                respondTo(
                    "/api/v1/auth/capabilities" to
                        response(302, "", Headers.Builder().add("Location", "https://sso.example.com/login").build()),
                )

            val capability = prober.probe(serverUrl())

            assertTrue(capability is ServerCapability.UnsupportedGateway)
            assertTrue((capability as ServerCapability.UnsupportedGateway).reason.contains("cannot complete"))
        }

    @Test
    fun `an unreachable server is reported without throwing`() =
        runTest {
            val unreachableUrl = serverUrl()
            server.close()

            val capability = prober.probe(unreachableUrl)

            assertTrue(capability is ServerCapability.UnsupportedGateway)
            assertTrue((capability as ServerCapability.UnsupportedGateway).reason.contains("Unable to reach"))
        }

    private fun serverUrl() = server.url("/").toString().trimEnd('/')

    private fun response(
        code: Int,
        body: String,
        headers: Headers = Headers.Builder().build(),
    ) = MockResponse(code, headers, body)

    private fun respondTo(vararg routes: Pair<String, MockResponse>): Dispatcher {
        val byPath = routes.toMap()
        return object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                byPath[request.url.encodedPath] ?: response(404, "")
        }
    }
}
