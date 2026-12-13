package com.kizuna.demo

import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.*

class APIClientTest {
    private lateinit var client: APIClient

    @BeforeTest
    fun setUp() {
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        client = APIClient(baseUrl = baseUrl)
    }

    @Test
    fun testListUsersReturnsSeededUsers() = runTest {
        val response = client.users.listUsers {
            query(
                page = 1,
                limit = 10,
            )
        }
        assertTrue(response.body.users.size >= 2)
        assertTrue(response.body.total >= 2)
        val names = response.body.users.map { it.name }
        assertTrue("Ada Lovelace" in names)
        assertTrue("Linus Torvalds" in names)
    }

    @Test
    fun testGetMeReturnsTheMembersPermissions() = runTest {
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        val admin = APIClient(baseUrl = baseUrl, requestInterceptor = { request -> request.header("x-workspace-token", "wst_admin") })
        val me = admin.workspace.getMe().body
        assertEquals(listOf<API.Role>(API.Role.ADMIN), me.roles)
        assertTrue(API.Permission.INVITE_SEND in me.permissions)
        assertFalse(API.Permission.WORKSPACE_DELETE in me.permissions)
    }

    @Test
    fun testAPermissionThisClientDoesNotKnowDecodesAsUnknown() {
        val decoded = Json.decodeFromString<List<API.Permission>>("""["invite:send", "report:export"]""")
        assertEquals(listOf(API.Permission.INVITE_SEND, API.Permission.Unknown("report:export")), decoded)
    }

    @Test
    fun testListUsersPagination() = runTest {
        val first = client.users.listUsers {
            query(
                page = 1,
                limit = 1,
            )
        }
        val second = client.users.listUsers {
            query(
                page = 2,
                limit = 1,
            )
        }
        assertEquals(1, first.body.users.size)
        assertEquals(1, second.body.users.size)
        assertNotEquals(first.body.users[0].id, second.body.users[0].id)
    }

    @Test
    fun testListUsersSendsANestedFilterAsJson() = runTest {
        val response = client.users.listUsers {
            query(
                where = where {
                    or {
                        name {
                            contains = "ada"
                        }
                        and {
                            email {
                                contains = "@example.com"
                            }
                            name {
                                equals = "Linus Torvalds"
                            }
                        }
                    }
                },
            )
        }
        val names = response.body.users.map { it.name }
        assertTrue("Ada Lovelace" in names)
        assertTrue("Linus Torvalds" in names)
        assertTrue(response.body.users.all { "ada" in it.name.lowercase() || it.name == "Linus Torvalds" })
    }

    @Test
    fun testGetUserReturnsSeededUser() = runTest {
        val response = client.users.getUser {
            params(
                id = API.UserId("1"),
            ).headers(
                xRequestId = "test-1",
            )
        }
        assertEquals(API.UserId("1"), response.body.id)
        assertEquals("Ada Lovelace", response.body.name)
        assertEquals("ada@example.com", response.body.email)
    }

    @Test
    fun testTypedPathParamIsSentOnTheWire() = runTest {
        val response = client.users.userActivity {
            params(
                id = API.UserId("1"),
                year = 2024,
            )
        }
        assertEquals(API.UserId("1"), response.body.userId)
        assertEquals(2024, response.body.year)
        assertEquals(24, response.body.events)
    }

    @Test
    fun testRetryWaitsOutAWarmingUpServer() = runTest {
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        val retrying = APIClient(baseUrl = baseUrl, retry = APIClient.RetryPolicy(initialDelay = kotlin.time.Duration.ZERO))
        val response = retrying.health.ready()
        assertTrue(response.body.ready)
    }

    @Test
    fun testWatchNotificationsResumesAfterADroppedConnection() = runTest {
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        val resuming = APIClient(baseUrl = baseUrl, reconnect = APIClient.ReconnectPolicy(reconnectionTime = kotlin.time.Duration.ZERO))
        val response = resuming.notifications.watchNotifications()
        assertEquals(listOf("Invoice paid", "New comment", "Report ready"), response.body.take(3).toList().map { it.title })
    }

    @Test
    fun testExportUsersReturnsTheCsvAsText() = runTest {
        val response = client.users.exportUsers()
        assertTrue(response.body.startsWith("id,name,email"))
        assertTrue(response.body.contains("Ada Lovelace"))
    }

    @Test
    fun testGetUserNotFoundThrowsTypedError() = runTest {
        val failure = assertFailsWith<APIClient.UsersGetUser.Failure.NotFound> {
            client.users.getUser {
                params(
                    id = API.UserId("does-not-exist"),
                ).headers(
                    xRequestId = "test-2",
                )
            }
        }
        assertTrue(failure.body.detail.isNotEmpty())
    }

    @Test
    fun testCreateUserRoundTrip() = runTest {
        val response = client.users.createUser {
            body(
                name = "Grace Hopper",
                email = "grace@example.com",
                last_name = "Hopper",
            )
        }
        assertTrue(response.body.id.value.isNotEmpty())
        assertEquals("Grace Hopper", response.body.name)
        assertEquals("Hopper", response.body.last_name)
    }

    @Test
    fun testSnakeCaseFieldDecodedFromSeed() = runTest {
        val response = client.users.getUser {
            params(
                id = API.UserId("1"),
            ).headers(
                xRequestId = "snake-decode",
            )
        }
        assertEquals("Lovelace", response.body.last_name)
    }

    @Suppress("DEPRECATION")
    @Test
    fun testDeleteUserRoundTrip() = runTest {
        val created = client.users.createUser {
            body(
                name = "Temp User",
                email = "temp@example.com",
            )
        }
        val deleted = client.users.deleteUser {
            params(
                id = created.body.id,
            )
        }
        assertTrue(deleted.body.success)

        assertFailsWith<APIClient.UsersGetUser.Failure.NotFound> {
            client.users.getUser {
                params(
                    id = created.body.id,
                ).headers(
                    xRequestId = "test-4",
                )
            }
        }
    }

    @Test
    fun testResponseHeaderEchoedInResult() = runTest {
        val response = client.users.getUser {
            params(
                id = API.UserId("1"),
            ).headers(
                xRequestId = "trace-xyz-999",
            )
        }
        assertEquals("trace-xyz-999", response.headers.xRequestId)
    }

    @Test
    fun testSearchUsersCoercedQuery() = runTest {
        val response = client.users.searchUsers {
            query(
                q = "ada",
                limit = 5,
                cursor = 0,
            )
        }
        assertTrue(response.body.users.size >= 0)
        assertTrue(response.headers.xTotalCount >= 1)
    }

    @Test
    fun testLastSessionEventSealedVariants() = runTest {
        val login = client.users.lastSessionEvent {
            params(
                id = API.UserId("1"),
            )
        }
        val loginEvent = login.body
        assertIs<API.UserSessionEvent.Login>(loginEvent)
        assertEquals("203.0.113.7", loginEvent.ipAddress)
        assertEquals(Instant.parse("2026-08-04T10:00:00Z"), loginEvent.at)

        val logout = client.users.lastSessionEvent {
            params(
                id = API.UserId("2"),
            )
        }
        val logoutEvent = logout.body
        assertIs<API.UserSessionEvent.Logout>(logoutEvent)
        assertEquals(API.UserSessionEvent.Logout.Reason.SESSION_EXPIRED, logoutEvent.reason)
    }

    @Test
    fun testSendNotificationEmail() = runTest {
        val event = API.EmailEvent(
            to = "alice@example.com",
            subject = "Hello"
        )
        val response = client.notifications.sendNotification {
            body(
                payload = event,
            )
        }
        assertTrue(response.body.accepted)
    }

    @Test
    fun testSendNotificationSms() = runTest {
        val event = API.SmsEvent(
            phone = "+1234567890",
            text = "Hi there"
        )
        val response = client.notifications.sendNotification {
            body(
                payload = event,
            )
        }
        assertTrue(response.body.accepted)
    }

    @Test
    fun testSetStatusSendsAndReadsTheUnionDeclaredOnTheRoute() = runTest {
        val response = client.users.setStatus {
            params(
                id = API.UserId("1"),
            ).body(
                payload = APIClient.UsersSetStatus.Input.Away(
                    message = "On holiday",
                    until = "2026-12-28",
                ),
            )
        }
        val status = response.body
        assertIs<APIClient.UsersSetStatus.Response.Away>(status)
        assertEquals("away", status.kind)
        assertEquals("On holiday", status.message)
        assertEquals("2026-12-28", status.until)
    }

    @Test
    fun testSetStatusSendsAVariantWithOnlySharedFields() = runTest {
        val response = client.users.setStatus {
            params(
                id = API.UserId("1"),
            ).body(
                payload = APIClient.UsersSetStatus.Input.Available(
                    message = "At my desk",
                ),
            )
        }
        assertEquals(APIClient.UsersSetStatus.Response.Available(message = "At my desk"), response.body)
    }

    @Test
    fun testListEventsEnumQuerySerializesRawValue() = runTest {
        val response = client.notifications.listEvents {
            query(
                kind = API.EventKind.LOGIN,
            )
        }
        assertEquals(API.EventKind.LOGIN, response.body.echo.kind)
    }

    @Test
    fun testListEventsArrayQueryRepeats() = runTest {
        val eventIds = listOf("a", "b", "c")
        val response = client.notifications.listEvents {
            query(
                ids = eventIds,
            )
        }
        assertEquals(eventIds, response.body.echo.ids)
    }

    @Test
    fun testListEventsTransformQueryParam() = runTest {
        val response = client.notifications.listEvents {
            query(
                label = "hello",
            )
        }
        assertEquals("hello", response.body.echo.label)
    }

    @Test
    fun testListEventsUnionQueryParam() = runTest {
        val response = client.notifications.listEvents {
            query(
                tagIds = listOf("tag-a", "tag-b"),
            )
        }
        assertEquals(listOf("tag-a", "tag-b"), response.body.echo.tagIds)
    }

    @Test
    fun testRequestContextHeaderReachesHandler() = runTest {
        // The contract declares `analytics` request context sourced from the
        // x-posthog-session-id header. A client sets it once on the constructor;
        // the server resolves it and the handler echoes it back.
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        val contextClient = APIClient(baseUrl = baseUrl, requestContext = APIClient.RequestContext(xPosthogSessionId = "sess-kotlin-123"))
        val response = contextClient.notifications.listEvents()
        assertEquals("sess-kotlin-123", response.body.echo.sessionId)
    }

    @Test
    fun testRequestContextOmittedWhenNotSet() = runTest {
        val response = client.notifications.listEvents()
        assertNull(response.body.echo.sessionId)
    }

    @Test
    fun testArchiveUserMultiStatus() = runTest {
        val created = client.users.createUser {
            body(
                name = "Archive Target",
                email = "archive@example.com",
            )
        }

        when (
            val body = client.users.archiveUser {
                params(
                    id = created.body.id,
                )
            }.body
        ) {
            is APIClient.UsersArchiveUser.Success.Status201 -> assertEquals(created.body.id, body.body.userId)
            is APIClient.UsersArchiveUser.Success.Status200 -> fail("first archive should return 201")
        }

        when (
            val body = client.users.archiveUser {
                params(
                    id = created.body.id,
                )
            }.body
        ) {
            is APIClient.UsersArchiveUser.Success.Status200 -> {
                assertEquals(created.body.id, body.body.userId)
                assertTrue(body.body.alreadyArchived)
            }
            is APIClient.UsersArchiveUser.Success.Status201 -> fail("second archive should return 200")
        }
    }

    @Test
    fun testPingUserVoidBodyAndResponse() = runTest {
        val created = client.users.createUser {
            body(
                name = "Ping Target",
                email = "ping@example.com",
            )
        }
        client.users.pingUser {
            params(
                id = created.body.id,
            )
        }
    }

    @Test
    fun testHealthSubClientCheck() = runTest {
        val response = client.health.check()
        assertTrue(response.body.ok)
    }

    @Test
    fun testHealthSubClientVersion() = runTest {
        val response = client.health.version()
        assertTrue(response.body.version.isNotEmpty())
    }

    @Test
    fun testHealthSubClientHistory() = runTest {
        val response = client.health.history()
        assertTrue(response.body.size >= 1)
        assertTrue(response.body[0].ok)
    }

    @Test
    fun testHeadUserStripsBody() = runTest {
        val created = client.users.createUser {
            body(
                name = "Head Target",
                email = "head@example.com",
            )
        }
        client.users.checkUser {
            params(
                id = created.body.id,
            )
        }
    }

    @Test
    fun testCheckUserNotFoundThrows() = runTest {
        // HEAD responses carry no body (RFC 9110), so the 404 cannot decode into ProblemDetails ,
        // it still surfaces as a typed Failure for this operation.
        assertFailsWith<APIClient.UsersCheckUser.Failure> {
            client.users.checkUser {
                params(
                    id = API.UserId("does-not-exist"),
                )
            }
        }
    }

    @Test
    fun testOptionsDescribeUsers() = runTest {
        val response = client.users.describeUsers()
        assertTrue(response.body.allow.isNotEmpty())
    }

    @Test
    fun testValidateConfigKeywordEscaping() = runTest {
        val response = client.notifications.validateConfig {
            body(
                default = "standard",
                interval = 30,
            )
        }
        assertEquals("ok", response.body.status)
    }

    @Test
    fun testAssistantReplyStreamsEvents() = runTest {
        val result = client.assistant.reply {
            body(
                prompt = "hello there",
            )
        }
        val text = StringBuilder()
        var done: APIClient.AssistantReply.Done? = null
        val events = mutableListOf<APIClient.AssistantReply.Event>()
        result.body.collect { event ->
            events.add(event)
            when (event) {
                is APIClient.AssistantReply.Event.Delta -> text.append(event.data.text)
                is APIClient.AssistantReply.Event.Done -> done = event.data
                else -> Unit
            }
        }
        assertTrue(text.startsWith("You asked: hello there"), text.toString())
        assertEquals(2, done?.inputTokens)
        assertTrue((done?.outputTokens ?: 0) > 5)
        assertTrue(APIClient.AssistantReply.readToolCalls(events).isEmpty())
    }

    @Test
    fun testTrackToolCallsFoldsCallsAndResults() {
        val events = listOf(
            APIClient.AssistantReply.Event.ToolCall(
                APIClient.AssistantReply.ToolCall.CountWords(
                    id = "toolu_01",
                    input =
                        APIClient.AssistantReply.ToolCallCountWordsInput(
                            body = APIClient.AssistantReply.ToolCallCountWordsInputBody(text = "one two three")
                        ),
                )
            ),
            APIClient.AssistantReply.Event.ToolResult(
                APIClient.AssistantReply.ToolResult.CountWords(
                    id = "toolu_01",
                    output = APIClient.AssistantReply.ToolResultCountWordsOutput(words = 3),
                )
            ),
        )

        val tracked = APIClient.AssistantReply.readToolCalls(events)

        assertEquals(listOf("toolu_01"), tracked.map { it.id })
        assertEquals(APIClient.AssistantReply.ToolCallRecord.State.Done, tracked[0].state)

        val result = tracked[0].result
        assertTrue(result is APIClient.AssistantReply.ToolResult.CountWords)
        assertEquals(3, result.output.words)
    }

    @Test
    fun testToolCallEncodesItsFieldsBesideTheName() {
        val call = APIClient.AssistantReply.ToolCall.CountWords(
            id = "toolu_01",
            input =
                APIClient.AssistantReply.ToolCallCountWordsInput(
                    body = APIClient.AssistantReply.ToolCallCountWordsInputBody(text = "one two three")
                ),
        )
        val encoded = Json.encodeToString<APIClient.AssistantReply.ToolCall>(call)
        assertEquals("""{"name":"countWords","id":"toolu_01","input":{"body":{"text":"one two three"}}}""", encoded)
        assertEquals(call, Json.decodeFromString<APIClient.AssistantReply.ToolCall>(encoded))
    }

    @Test
    fun testAssistantChatDecodesToolCallsFromTheStream() = runTest {
        val baseUrl = System.getenv("API_BASE_URL") ?: "http://localhost:8765"
        val signedIn = APIClient(baseUrl = baseUrl, requestInterceptor = { request -> request.header("Authorization", "Bearer tok_ada") })
        val result = signedIn.assistant.chat {
            body(
                prompt = "what are my notes",
            )
        }
        val events = result.body.toList()

        val call = events.filterIsInstance<APIClient.AssistantChat.Event.ToolCall>().single().data
        assertIs<APIClient.AssistantChat.ToolCall.Notes_list>(call)
        assertEquals("notes.list", call.name)

        val tracked = APIClient.AssistantChat.readToolCalls(events)
        assertEquals(listOf(call.id), tracked.map { it.id })
        assertEquals(APIClient.AssistantChat.ToolCallRecord.State.Done, tracked[0].state)
        assertIs<APIClient.AssistantChat.ToolResult.Notes_list>(tracked[0].result)
    }

    @Test
    fun testAssistantReplyErrorStatusThrowsBeforeStreaming() = runTest {
        assertFailsWith<APIClient.AssistantReply.Failure.BadRequest> {
            client.assistant.reply {
                body(
                    prompt = "",
                )
            }
        }
    }

    @Test
    fun testGetUserPathParamWithSlashIsEncoded() = runTest {
        assertFailsWith<APIClient.UsersGetUser.Failure.NotFound> {
            client.users.getUser {
                params(
                    id = API.UserId("a/b"),
                ).headers(
                    xRequestId = "test-5",
                )
            }
        }
    }

    @Test
    fun testRequiredNullableFieldsAreSentAsNull() = runTest {
        val updated = client.users.updatePreferences {
            params(
                id = API.UserId("1"),
            ).body(
                timezone = null,
                mutedChannels = listOf(
                    API.MutedChannel(
                        channel = "email",
                        until = null,
                    ),
                ),
            )
        }
        assertNull(updated.body.timezone)
        assertNull(updated.body.mutedChannels[0].until)

        val encoded = Json.encodeToString(updated.body)
        assertTrue(""""timezone":null""" in encoded, "a nullable field is sent as null")
        assertTrue(""""until":null""" in encoded, "a nested nullable field is sent as null")
        assertFalse(""""locale"""" in encoded, "an optional field is left out")
    }

    @Test
    fun testNullishFieldIsAnOptional() = runTest {
        for (signature in listOf(null, "Ada")) {
            val updated = client.users.updatePreferences {
                params(
                    id = API.UserId("1"),
                ).body(
                    timezone = "Europe/Oslo",
                    signature = signature,
                    mutedChannels = emptyList(),
                )
            }
            assertEquals(signature, updated.body.signature)
        }

        val encoded = Json.encodeToString(
            API.UserPreferences(
                timezone = null,
                mutedChannels = emptyList(),
            )
        )
        assertFalse(""""signature"""" in encoded, "a null nullish field is left out")
    }

    @Test
    fun testAddPhotosSendsEachListItem() = runTest {
        val added = client.photos.addPhotos {
            body(
                ownerId = API.UserId("1"),
                visibility = API.PhotoVisibility.ONLY_ME,
                tags = listOf("work", "urgent"),
                photos = listOf(
                    APIClient.MultipartFile("beach".toByteArray(), "beach.png", "image/png"),
                    APIClient.MultipartFile("sunset".toByteArray(), "sunset.png", "image/png"),
                ),
            )
        }
        assertEquals(API.UserId("1"), added.body.ownerId)
        assertEquals(API.PhotoVisibility.ONLY_ME, added.body.visibility)
        assertEquals(listOf("work", "urgent"), added.body.tags)
        assertEquals(listOf("beach.png", "sunset.png"), added.body.photos.map { it.name })
        assertEquals(listOf(5, 6), added.body.photos.map { it.size })
    }

    @Test
    fun testAddPhotosSendsAListOfOne() = runTest {
        val added = client.photos.addPhotos {
            body(
                ownerId = API.UserId("1"),
                visibility = API.PhotoVisibility.EVERYONE,
                tags = listOf("work"),
                photos = listOf(
                    APIClient.MultipartFile("beach".toByteArray(), "beach.png", "image/png"),
                ),
            )
        }
        assertEquals(listOf("work"), added.body.tags)
        assertEquals(listOf("beach.png"), added.body.photos.map { it.name })
    }

    @Test
    fun testSetCoverPhotoReadsAModelWithMaps() = runTest {
        val cover = client.photos.setCoverPhoto {
            body(
                photo = APIClient.MultipartFile("beach".toByteArray(), "beach.png", "image/png"),
                caption = "At the beach",
            )
        }
        assertEquals("beach.png", cover.body.name)
        assertEquals("At the beach", cover.body.caption)
        assertEquals(API.Photo.SizesValue(width = 320.0, url = "/photos/cover-320.png"), cover.body.sizes["small"])
        assertEquals(mapOf("small" to 320.0, "large" to 1280.0), cover.body.sizes.mapValues { (_, size) -> size.width })
        assertEquals(mapOf("size" to JsonPrimitive(5), "type" to JsonPrimitive("image/png")), cover.body.details)
    }
}
