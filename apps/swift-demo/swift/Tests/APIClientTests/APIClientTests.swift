import XCTest
@testable import APIClient

final class APIClientTests: XCTestCase {
    private var client: APIClient!

    override func setUp() async throws {
        try await super.setUp()
        let raw = ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:8000"
        guard let url = URL(string: raw) else {
            XCTFail("Invalid API_BASE_URL: \(raw)")
            return
        }
        // Routes declare cache policies and ETags, so a shared URLSession would answer a revalidated
        // request from its own cache, headers included. Every test goes to the wire.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        client = APIClient(baseURL: url, session: URLSession(configuration: configuration))
    }

    func testListUsersReturnsSeededUsers() async throws {
        let response = try await client.users.listUsers(
            .query(page: 1, limit: 10)
        )
        XCTAssertGreaterThanOrEqual(response.body.users.count, 2)
        XCTAssertGreaterThanOrEqual(response.body.total, 2)
        let names = response.body.users.map(\.name)
        XCTAssertTrue(names.contains("Ada Lovelace"), "expected Ada in seeded users; got \(names)")
        XCTAssertTrue(names.contains("Linus Torvalds"), "expected Linus in seeded users; got \(names)")
    }

    func testListUsersPagination() async throws {
        let firstPage = try await client.users.listUsers(
            .query(page: 1, limit: 1)
        )
        XCTAssertEqual(firstPage.body.users.count, 1)
        let secondPage = try await client.users.listUsers(
            .query(page: 2, limit: 1)
        )
        XCTAssertEqual(secondPage.body.users.count, 1)
        XCTAssertNotEqual(firstPage.body.users[0].id, secondPage.body.users[0].id)
    }

    func testListUsersSendsANestedFilterAsJSON() async throws {
        let response = try await client.users.listUsers(.query(where: .or([
            .name(.contains("ada")),
            .and([
                .email(.contains("@example.com")),
                .name(.equals("Linus Torvalds")),
            ]),
        ])))
        let names = Set(response.body.users.map(\.name))
        XCTAssertTrue(names.contains("Ada Lovelace"), "expected Ada; got \(names)")
        XCTAssertTrue(names.contains("Linus Torvalds"), "expected Linus; got \(names)")
        XCTAssertTrue(response.body.users.allSatisfy { $0.name.lowercased().contains("ada") || $0.name == "Linus Torvalds" })
    }

    func testModelsWithAnIdAreIdentifiable() async throws {
        let response = try await client.users.listUsers(.query(page: 1, limit: 10))
        XCTAssertEqual(identifiers(of: response.body.users), response.body.users.map(\.id))
    }

    private func identifiers<Item: Identifiable>(of items: [Item]) -> [Item.ID] {
        items.map(\.id)
    }

    func testGetUserReturnsSeededUser() async throws {
        let result = try await client.users.getUser(
            .params(id: API.UserId("1")),
            .headers(xRequestId: "test-1")
        )
        XCTAssertEqual(result.body.id, API.UserId("1"))
        XCTAssertEqual(result.body.name, "Ada Lovelace")
        XCTAssertEqual(result.body.email, "ada@example.com")
        XCTAssertEqual(result.headers.xRequestId, "test-1")
    }

    func testTypedPathParamIsSentOnTheWire() async throws {
        let response = try await client.users.userActivity(
            .params(id: API.UserId("1"), year: 2024)
        )
        XCTAssertEqual(response.body.userId, API.UserId("1"))
        XCTAssertEqual(response.body.year, 2024)
        XCTAssertEqual(response.body.events, 24)
    }

    func testGetUserNotFoundThrowsTypedError() async throws {
        do {
            _ = try await client.users.getUser(
                .params(id: API.UserId("does-not-exist")),
                .headers(xRequestId: "test-2")
            )
            XCTFail("expected .notFound to be thrown")
        } catch .notFound(let payload) {
            XCTAssertFalse(payload.detail.isEmpty, "expected non-empty error message")
        } catch {
            XCTFail("expected GetUserFailure.notFound, got \(error)")
        }
    }

    func testCreateUserRoundTrip() async throws {
        let created = try await client.users.createUser(
            .body(
                name: "Grace Hopper",
                email: "grace@example.com",
                last_name: "Hopper"
            )
        )
        XCTAssertFalse(created.body.id.rawValue.isEmpty)
        XCTAssertEqual(created.body.name, "Grace Hopper")
        XCTAssertEqual(created.body.email, "grace@example.com")
        XCTAssertEqual(created.body.last_name, "Hopper")

        let fetched = try await client.users.getUser(
            .params(id: created.body.id),
            .headers(xRequestId: "test-3")
        )
        XCTAssertEqual(fetched.body, created.body)
    }

    func testSnakeCaseFieldDecodedFromSeed() async throws {
        let result = try await client.users.getUser(
            .params(id: API.UserId("1")),
            .headers(xRequestId: "snake-decode")
        )
        XCTAssertEqual(result.body.last_name, "Lovelace", "snake_case wire key 'last_name' must round-trip into Swift property 'last_name'")
    }

    @available(*, deprecated)
    func testDeleteUserRoundTrip() async throws {
        let created = try await client.users.createUser(
            .body(
                name: "Temp User",
                email: "temp@example.com"
            )
        )
        let result = try await client.users.deleteUser(
            .params(id: created.body.id)
        )
        XCTAssertTrue(result.body.success)

        do {
            _ = try await client.users.getUser(
                .params(id: created.body.id),
                .headers(xRequestId: "test-4")
            )
            XCTFail("expected getUser of deleted id to throw")
        } catch .notFound {
            // expected
        } catch {
            XCTFail("expected GetUserFailure.notFound, got \(error)")
        }
    }

    @available(*, deprecated)
    func testDeleteUserNotFoundThrowsTypedError() async throws {
        do {
            _ = try await client.users.deleteUser(
                .params(id: API.UserId("missing-id"))
            )
            XCTFail("expected .notFound to be thrown")
        } catch .notFound(let payload) {
            XCTAssertFalse(payload.detail.isEmpty)
        } catch {
            XCTFail("expected DeleteUserFailure.notFound, got \(error)")
        }
    }

    func testResponseHeaderEchoedInResult() async throws {
        let result = try await client.users.getUser(
            .params(id: API.UserId("1")),
            .headers(xRequestId: "trace-xyz-999")
        )
        XCTAssertEqual(result.headers.xRequestId, "trace-xyz-999", "server must echo x-request-id back and client must expose it on Result")
    }

    func testHyphenatedHeaderSentWithWireName() async throws {
        let captured = CapturedRequest()
        let url = URL(string: ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:8000")!
        let testClient = APIClient(baseURL: url, responseMiddleware: { request, _, _ in
            await captured.set(request: request)
        })
        _ = try await testClient.users.getUser(
            .params(id: API.UserId("1")),
            .headers(xRequestId: "trace-abc-123")
        )
        let value = await captured.headerValue(for: "x-request-id")
        XCTAssertEqual(value, "trace-abc-123", "expected hyphenated header to be sent under its wire name")
    }

    func testRequestMiddlewareRuns() async throws {
        let counter = MiddlewareCounter()
        let url = URL(string: ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:8000")!
        let testClient = APIClient(baseURL: url, requestMiddleware: { request in
            await counter.increment()
            request.setValue("integration-test", forHTTPHeaderField: "X-Test-Source")
        })
        _ = try await testClient.users.listUsers(
            .query(page: 1, limit: 1)
        )
        let count = await counter.value
        XCTAssertEqual(count, 1)
    }

    func testGetMeReturnsTheMembersPermissions() async throws {
        let url = URL(string: ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:8000")!
        let admin = APIClient(baseURL: url, requestMiddleware: { request in
            request.setValue("wst_admin", forHTTPHeaderField: "x-workspace-token")
        })
        let me = try await admin.workspace.getMe().body
        XCTAssertEqual(me.roles, [.admin])
        XCTAssertTrue(me.permissions.contains(.inviteSend))
        XCTAssertFalse(me.permissions.contains(.workspaceDelete))
    }

    func testAPermissionThisClientDoesNotKnowDecodesAsUnknown() throws {
        let decoded = try JSONDecoder().decode([API.Permission].self, from: Data(#"["invite:send", "report:export"]"#.utf8))
        XCTAssertEqual(decoded, [.inviteSend, .unknown("report:export")])
    }

    func testSearchUsersCoercedQuery() async throws {
        let response = try await client.users.searchUsers(
            .query(q: "ada", limit: 5, cursor: 0)
        )
        XCTAssertGreaterThanOrEqual(response.body.users.count, 0)
        XCTAssertGreaterThanOrEqual(response.headers.xTotalCount, 1)
    }

    func testSendNotificationEmail() async throws {
        let result = try await client.notifications.sendNotification(
            .body(
                .email(to: "alice@example.com", subject: "Hello")
            )
        )
        XCTAssertTrue(result.body.accepted)
    }

    func testSendNotificationSms() async throws {
        let result = try await client.notifications.sendNotification(
            .body(
                .sms(phone: "+1234567890", text: "Hi there")
            )
        )
        XCTAssertTrue(result.body.accepted)
    }

    func testSetStatusSendsAndReadsTheUnionDeclaredOnTheRoute() async throws {
        let result = try await client.users.setStatus(
            .params(id: API.UserId("1")),
            .init(payload: .away(message: "On holiday", until: "2026-12-28"))
        )
        XCTAssertEqual(result.body, .away(message: "On holiday", until: "2026-12-28"))
        XCTAssertEqual(result.body.kind, "away")
        XCTAssertEqual(result.body.message, "On holiday")
    }

    func testSetStatusSendsAVariantWithOnlySharedFields() async throws {
        let result = try await client.users.setStatus(
            .params(id: API.UserId("1")),
            .init(payload: .available(message: "At my desk"))
        )
        XCTAssertEqual(result.body, .available(message: "At my desk"))
    }

    func testGetUserPathParamWithSlashIsEncoded() async throws {
        // Without percent-encoding, /users/a/b would not match the :id route and Express
        // returns its generic HTML 404, surfacing as decoding/unexpectedStatus, not a typed error.
        // With encoding, the handler runs and returns the contract-shaped 404.
        do {
            _ = try await client.users.getUser(
                .params(id: API.UserId("a/b")),
                .headers(xRequestId: "test-5")
            )
            XCTFail("expected .notFound")
        } catch .notFound(let payload) {
            XCTAssertFalse(payload.detail.isEmpty)
        } catch {
            XCTFail("expected GetUserFailure.notFound for slash-id, got \(error)")
        }
    }

    func testListEventsDateQueryRoundTrip() async throws {
        let date = Date(timeIntervalSince1970: 1_700_000_000)
        let response = try await client.notifications.listEvents(
            .query(since: date)
        )
        guard let echoed = response.body.echo.since else {
            XCTFail("server did not echo `since`, query param missing")
            return
        }
        // echo.since is now Date (z.iso.datetime() → Date), no manual parsing needed
        XCTAssertEqual(echoed.timeIntervalSince1970, date.timeIntervalSince1970, accuracy: 1.0)
    }

    func testDatetimeFieldDecodesAsDate() async throws {
        // occurredAt: z.iso.datetime() must arrive as Date, not String.
        // Server sends "2026-04-01T10:00:00.000Z", fractional seconds path.
        let response = try await client.notifications.listEvents()
        guard let event = response.body.events.first else {
            XCTFail("expected at least one seeded event")
            return
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let expected = formatter.date(from: "2026-04-01T10:00:00.000Z")!
        XCTAssertEqual(event.occurredAt.timeIntervalSince1970, expected.timeIntervalSince1970, accuracy: 0.001,
                       "occurredAt should decode from fractional-seconds ISO8601 to Date")
    }

    func testListEventsEnumQuerySerializesRawValue() async throws {
        let response = try await client.notifications.listEvents(
            .query(kind: .login)
        )
        XCTAssertEqual(response.body.echo.kind, .login, "enum query param must round-trip via raw value, not case name")
    }

    func testListEventsArrayQueryRepeats() async throws {
        let ids = ["a", "b", "c"]
        let response = try await client.notifications.listEvents(
            .query(ids: ids)
        )
        XCTAssertEqual(response.body.echo.ids, ids, "array query param must serialize as repeated entries, not bracketed string")
    }

    func testRequestContextHeaderReachesHandler() async throws {
        // The contract declares `analytics` request context sourced from the
        // x-posthog-session-id header. A client sets it once on the initializer;
        // the server resolves it and the handler echoes it back.
        let url = URL(string: ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:8000")!
        let contextClient = APIClient(baseURL: url, requestContext: .init(xPosthogSessionId: "sess-swift-123"))
        let response = try await contextClient.notifications.listEvents()
        XCTAssertEqual(response.body.echo.sessionId, "sess-swift-123", "request context header should reach the handler")
    }

    func testRequestContextOmittedWhenNotSet() async throws {
        // The header is optional, so the default client sends nothing and the
        // resolver returns null.
        let response = try await client.notifications.listEvents()
        XCTAssertNil(response.body.echo.sessionId, "no request context header should resolve to null")
    }

    func testListEventsTransformQueryParam() async throws {
        // label uses z.string().transform(), the Swift client must accept String, not AnyCodable.
        let response = try await client.notifications.listEvents(
            .query(label: "hello")
        )
        XCTAssertEqual(response.body.echo.label, "hello", "transform query param must round-trip")
    }

    func testListEventsUnionQueryParam() async throws {
        // tagIds uses z.union([z.array(z.string()), z.string().transform(...)]), Swift client must
        // accept [String], not AnyCodable. Pass an array and verify the server echoes it back.
        let response = try await client.notifications.listEvents(
            .query(tagIds: ["tag-a", "tag-b"])
        )
        XCTAssertEqual(response.body.echo.tagIds, ["tag-a", "tag-b"], "union query param must round-trip as array")
    }

    func testArchiveUserSuccessSumType() async throws {
        let created = try await client.users.createUser(
            .body(
                name: "Archive Target",
                email: "archive@example.com"
            )
        )
        let firstResult = try await client.users.archiveUser(
            .params(id: created.body.id)
        )
        switch firstResult.body {
        case .status201(let payload):
            XCTAssertEqual(payload.userId, created.body.id)
            XCTAssertLessThan(abs(payload.archivedAt.timeIntervalSinceNow), 5)
        case .status200:
            XCTFail("first archive should return 201, got 200")
        }
        let secondResult = try await client.users.archiveUser(
            .params(id: created.body.id)
        )
        switch secondResult.body {
        case .status200(let payload):
            XCTAssertEqual(payload.userId, created.body.id)
            XCTAssertTrue(payload.alreadyArchived)
        case .status201:
            XCTFail("second archive should return 200, got 201")
        }
    }

    func testPingUserVoidBodyAndResponse() async throws {
        // pingUser has body: z.void() and responses: { 204: z.void() }.
        // The generated method takes no body param and returns Void, this test
        // confirms the client compiles and the server handles the request.
        let created = try await client.users.createUser(
            .body(
                name: "Ping Target",
                email: "ping@example.com"
            )
        )
        try await client.users.pingUser(
            .params(id: created.body.id)
        )
    }

    func testGetMyWorkSanitizedEnumAndVoidSuccessArm() async throws {
        // getMyWork has responses: { 200: { contentType: z.enum([...]) }, 204: z.void() }.
        // The 200 arm carries a body whose enum values ("image/jpeg", "3d-model", ...) are not
        // valid Swift identifiers, so the case names must be sanitized while the rawValue keeps
        // the original string. The 204 arm is a bare `.status204` case with no associated value.
        let result = try await client.users.getMyWork()
        switch result.body {
        case .status200(let payload):
            XCTAssertEqual(payload.contentType, .imageJpeg)
            XCTAssertEqual(payload.contentType.rawValue, "image/jpeg")
            XCTAssertFalse(payload.items.isEmpty)
            // exercise every sanitized case name so a regression in identifier sanitizing fails to compile
            XCTAssertEqual(APIClient.UsersGetMyWork.ResponseContentType.textPlain.rawValue, "text-plain")
            XCTAssertEqual(APIClient.UsersGetMyWork.ResponseContentType.videoMp4.rawValue, "video.mp4")
            XCTAssertEqual(APIClient.UsersGetMyWork.ResponseContentType._3dModel.rawValue, "3d-model")
        case .status204:
            XCTFail("expected 200 work items, got 204")
        }
    }

    func testHealthSubClientHistory() async throws {
        let result = try await client.health.history()
        XCTAssertGreaterThanOrEqual(result.body.count, 1)
        XCTAssertTrue(result.body[0].ok)
    }

    func testHealthSubClientCheck() async throws {
        let result = try await client.health.check()
        XCTAssertTrue(result.body.ok)
    }

    func testHealthSubClientVersion() async throws {
        let result = try await client.health.version()
        XCTAssertFalse(result.body.version.isEmpty)
    }

    func testHeadUserStripsBody() async throws {
        let created = try await client.users.createUser(
            .body(
                name: "Head Target",
                email: "head@example.com"
            )
        )
        // checkUser is a HEAD route, the generated method returns Void, no body to decode.
        try await client.users.checkUser(
            .params(id: created.body.id)
        )
    }

    func testOptionsDescribeUsers() async throws {
        let result = try await client.users.describeUsers()
        XCTAssertFalse(result.body.allow.isEmpty)
    }

    func testExportUsersReturnsRawCsv() async throws {
        // exportUsers declares `contentType: 'text/csv'` with a `z.string()` body, so the
        // client decodes the response as a raw UTF-8 string rather than JSON.
        let result = try await client.users.exportUsers()
        XCTAssertTrue(result.body.hasPrefix("id,name,email"), "expected CSV header; got \(result.body)")
        XCTAssertTrue(result.body.contains("Ada Lovelace"), "expected a seeded user row; got \(result.body)")
    }

    func testUserBadgeReturnsBinaryData() async throws {
        // userBadge declares `body: BinarySchema` with `application/octet-stream`, so the
        // client decodes the response as raw `Data` rather than JSON.
        let result = try await client.users.userBadge(.params(id: API.UserId("1")))
        let text = String(decoding: result.body, as: UTF8.self)
        XCTAssertEqual(text, "BADGE:1:Ada Lovelace")
    }

    func testRetryWaitsOutAWarmingUpServer() async throws {
        let retrying = APIClient(baseURL: client.baseURL, session: client.session, retry: APIClient.RetryPolicy(initialDelay: 0))
        let result = try await retrying.health.ready()
        XCTAssertTrue(result.body.ready)
    }

    func testWatchNotificationsResumesAfterADroppedConnection() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DroppingStreamURLProtocol.self]
        let resuming = APIClient(
            baseURL: client.baseURL,
            session: URLSession(configuration: configuration),
            reconnect: APIClient.ReconnectPolicy(reconnectionTime: 0)
        )
        let result = try await resuming.notifications.watchNotifications()
        var titles: [String] = []
        for try await notification in result.body {
            titles.append(notification.title)
        }
        XCTAssertEqual(titles, ["Invoice paid", "New comment", "Report ready"])
    }

    func testLastSessionEventNestedUnionPayloads() async throws {
        // UserSessionEvent's inline variants nest under the union as UserSessionEvent.Login /
        // .Logout, matching the Kotlin client. Switching over both arms proves the enum references
        // the nested types rather than the flat synthesized names.
        let login = try await client.users.lastSessionEvent(.params(id: API.UserId("1")))
        switch login.body {
        case .login(let payload):
            XCTAssertEqual(payload.ipAddress, "203.0.113.7")
            XCTAssertEqual(payload.at, Date(timeIntervalSince1970: 1_785_837_600))
        case .logout:
            XCTFail("user 1's last session event is a login")
        }

        let logout = try await client.users.lastSessionEvent(.params(id: API.UserId("2")))
        switch logout.body {
        case .login:
            XCTFail("user 2's last session event is a logout")
        case .logout(let payload):
            XCTAssertEqual(payload.reason, .session_expired)
        }
    }

    func testWebhookAnyCodableBody() async throws {
        let payload = APIClient.JSONValue.object([
            "event": .string("test"),
            "count": .int(42),
        ])
        let result = try await client.notifications.webhook(.body(payload))
        XCTAssertTrue(result.body.received)
    }

    func testUploadAvatarSendsTheFile() async throws {
        let bytes = Data(repeating: 0xAB, count: 16)
        let file = APIClient.MultipartFile(data: bytes, filename: "avatar.bin", mimeType: "application/octet-stream")
        let result = try await client.users.uploadAvatar(
            .body(
                file: file,
                userId: "1"
            )
        )
        XCTAssertEqual(result.body.size, 16)
        XCTAssertEqual(result.body.userId, "1")
    }

    func testAddPhotosSendsEachListItem() async throws {
        let result = try await client.photos.addPhotos(
            .body(
                ownerId: API.UserId("1"),
                visibility: .onlyMe,
                tags: ["work", "urgent"],
                photos: [
                    APIClient.MultipartFile(data: Data("beach".utf8), filename: "beach.png", mimeType: "image/png"),
                    APIClient.MultipartFile(data: Data("sunset".utf8), filename: "sunset.png", mimeType: "image/png"),
                ]
            )
        )
        XCTAssertEqual(result.body.ownerId, API.UserId("1"))
        XCTAssertEqual(result.body.visibility, .onlyMe)
        XCTAssertEqual(result.body.tags, ["work", "urgent"])
        XCTAssertEqual(result.body.photos.map(\.name), ["beach.png", "sunset.png"])
        XCTAssertEqual(result.body.photos.map(\.size), [5, 6])
    }

    func testAddPhotosSendsAListOfOne() async throws {
        let result = try await client.photos.addPhotos(
            .body(
                ownerId: API.UserId("1"),
                visibility: .everyone,
                tags: ["work"],
                photos: [
                    APIClient.MultipartFile(data: Data("beach".utf8), filename: "beach.png", mimeType: "image/png"),
                ]
            )
        )
        XCTAssertEqual(result.body.tags, ["work"])
        XCTAssertEqual(result.body.photos.map(\.name), ["beach.png"])
    }

    func testSetCoverPhotoReadsAModelWithDictionaries() async throws {
        let result = try await client.photos.setCoverPhoto(
            .body(
                photo: APIClient.MultipartFile(data: Data("beach".utf8), filename: "beach.png", mimeType: "image/png"),
                caption: "At the beach"
            )
        )
        XCTAssertEqual(result.body.name, "beach.png")
        XCTAssertEqual(result.body.caption, "At the beach")
        XCTAssertEqual(result.body.sizes["small"], API.Photo.SizesValue(width: 320, url: "/photos/cover-320.png"))
        XCTAssertEqual(result.body.sizes.mapValues(\.width), ["small": 320, "large": 1280])
        XCTAssertEqual(result.body.details, ["size": .int(5), "type": .string("image/png")])
    }

    func testAssistantReplyStreamsEvents() async throws {
        let result = try await client.assistant.reply(.body(prompt: "hello there"))
        var text = ""
        var done: APIClient.AssistantReply.Done?
        var events: [APIClient.AssistantReply.Event] = []
        for try await event in result.body {
            events.append(event)
            switch event {
            case .delta(let delta):
                text += delta.text
            case .done(let payload):
                done = payload
            case .tool_call, .tool_result, .tool_error:
                continue
            }
        }
        XCTAssertTrue(text.hasPrefix("You asked: hello there"), "got \(text)")
        XCTAssertEqual(done?.inputTokens, 2)
        XCTAssertGreaterThan(done?.outputTokens ?? 0, 5)
        XCTAssertTrue(APIClient.AssistantReply.readToolCalls(events).isEmpty)
    }

    func testTrackToolCallsFoldsCallsAndResults() throws {
        let events: [APIClient.AssistantReply.Event] = [
            .tool_call(.countWords(id: "toolu_01", input: .init(body: .init(text: "one two three")))),
            .tool_result(.countWords(id: "toolu_01", output: .init(words: 3))),
            .tool_call(.getForecast(id: "toolu_02", input: .init(params: .init(city: "Oslo"), query: .init(unit: .celsius)))),
        ]

        let tracked = APIClient.AssistantReply.readToolCalls(events)

        XCTAssertEqual(tracked.map(\.id), ["toolu_01", "toolu_02"])
        XCTAssertEqual(tracked[0].state, .done)
        XCTAssertEqual(tracked[1].state, .running)

        guard case .countWords(let counted)? = tracked[0].result else {
            return XCTFail("expected the countWords result, got \(String(describing: tracked[0].result))")
        }
        XCTAssertEqual(counted.output.words, 3)
    }

    func testAssistantReplyErrorStatusThrowsBeforeStreaming() async throws {
        do {
            _ = try await client.assistant.reply(.body(prompt: ""))
            XCTFail("expected a 400 to be thrown")
        } catch .badRequest(let problem) {
            XCTAssertEqual(problem.status, 400)
        } catch {
            XCTFail("expected .badRequest, got \(error)")
        }
    }

    func testCancellingAnInFlightRequestThrowsCancelled() async throws {
        // URLSession reports a cancelled task as URLError(.cancelled), so the send path has to
        // recognise that form and not just CancellationError.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StallingURLProtocol.self]
        let stalled = APIClient(baseURL: client.baseURL, session: URLSession(configuration: configuration))

        let request = Task { () -> (any Error)? in
            do {
                _ = try await stalled.users.getUser(
                    .params(id: API.UserId("1")),
                    .headers(xRequestId: "cancel-1")
                )
                return nil
            } catch {
                return error
            }
        }
        // Give the request time to reach the session, so the cancellation lands mid-flight.
        try await Task.sleep(for: .milliseconds(100))
        request.cancel()

        let thrown = await request.value
        guard let failure = thrown as? APIClient.UsersGetUser.Failure else {
            XCTFail("expected the cancelled request to throw a typed failure, got \(String(describing: thrown))")
            return
        }
        switch failure {
        case .cancelled:
            break
        default:
            XCTFail("expected .cancelled, got \(failure)")
        }
        XCTAssertTrue(failure.isCancelled)
        XCTAssertEqual((thrown as? any KizunaFailure)?.isCancelled, true)
    }

    func testIsCancelledIsFalseForOtherFailures() async throws {
        do {
            _ = try await client.users.getUser(
                .params(id: API.UserId("does-not-exist")),
                .headers(xRequestId: "cancel-2")
            )
            XCTFail("expected .notFound to be thrown")
        } catch {
            XCTAssertFalse(error.isCancelled)
            let thrown: any Error = error
            XCTAssertEqual((thrown as? any KizunaFailure)?.isCancelled, false)
        }
    }

    func testRequiredNullableFieldsAreSentAsNull() async throws {
        let preferences = API.UserPreferences(
            timezone: nil,
            mutedChannels: [
                API.MutedChannel(channel: "email", until: nil),
            ]
        )
        let updated = try await client.users.updatePreferences(
            .params(id: API.UserId("1")),
            .init(payload: preferences)
        )
        XCTAssertEqual(updated.body, preferences)

        let again = try await client.users.updatePreferences(
            .params(id: API.UserId("1")),
            .init(payload: updated.body)
        )
        XCTAssertEqual(again.body, preferences)

        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(preferences)) as? [String: Any]
        XCTAssertTrue(encoded?["timezone"] is NSNull, "a nullable field is sent as null")
        XCTAssertNil(encoded?["locale"], "an optional field is left out")
    }

    func testNullishFieldIsAnOptional() async throws {
        for signature in [nil, "Ada"] {
            let preferences = API.UserPreferences(timezone: "Europe/Oslo", signature: signature, mutedChannels: [])
            let updated = try await client.users.updatePreferences(
                .params(id: API.UserId("1")),
                .init(payload: preferences)
            )
            XCTAssertEqual(updated.body.signature, signature)
        }

        let encoded = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(API.UserPreferences(timezone: nil, mutedChannels: []))
        ) as? [String: Any]
        XCTAssertNil(encoded?["signature"], "a nil nullish field is left out")
    }
}

/// Streams notifications the way a lost mobile connection does: two events and a dropped connection, then the rest once
/// the client resumes from Last-Event-ID, then 204 when it reconnects with nothing newer. URLSession reports a stream the
/// server cuts off as a clean end, so only a stub can drop it on the client's side.
private final class DroppingStreamURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.value(forHTTPHeaderField: "Last-Event-ID") == "3" {
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: "HTTP/1.1", headerFields: [:])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/event-stream"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if request.value(forHTTPHeaderField: "Last-Event-ID") == "2" {
            client?.urlProtocol(self, didLoad: Data("id: 3\ndata: {\"title\":\"Report ready\"}\n\n".utf8))
            client?.urlProtocolDidFinishLoading(self)
        } else {
            client?.urlProtocol(self, didLoad: Data("id: 1\ndata: {\"title\":\"Invoice paid\"}\n\nid: 2\ndata: {\"title\":\"New comment\"}\n\n".utf8))
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { [self] in
                client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            }
        }
    }
    override func stopLoading() {}
}

/// Accepts a request and never answers it, so a test can cancel a request that is really in flight.
private final class StallingURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {}
    override func stopLoading() {}
}

private actor MiddlewareCounter {
    var value: Int = 0
    func increment() { value += 1 }
}

private actor CapturedRequest {
    var request: URLRequest?
    func set(request: URLRequest) { self.request = request }
    func headerValue(for name: String) -> String? {
        request?.value(forHTTPHeaderField: name)
    }
}
