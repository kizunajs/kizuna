import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Kizuna, type ApiDefinition } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import { definePlugin, route } from 'kizunajs/plugin';
import { FileSchema } from 'kizunajs/schemas';
import { generateKotlinClient } from './generator.js';

const k = new Kizuna();

const baseConfig = {
    namespaceName: 'TestAPI',
};

describe('Kotlin generator: retry', () => {
    it('takes a RetryPolicy and hands it to every request', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        getUser: {
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({
                                    id: z.string(),
                                }),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('data class RetryPolicy(');
        expect(output).toContain('private val retry: RetryPolicy? = null,');
        expect(output).toContain('val httpResponse = Kizuna.send(client, requestBuilder.build(), retry)');
        expect(output).toContain('val idempotent = request.method in setOf("GET", "HEAD", "OPTIONS", "PUT", "DELETE")');
    });
});

describe('Kotlin generator: text bodies', () => {
    it('reads a text body as its text, never as JSON', () => {
        const contract = defineConfig({
            routes: [
                {
                    exportUsers: {
                        method: 'GET',
                        path: '/users/export',
                        responses: {
                            200: {
                                body: z.string(),
                                contentType: 'text/csv',
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val payload = data.decodeToString()');
        expect(output).not.toContain('json.decodeFromString<String>(data.decodeToString())');
    });
});

describe('Kotlin generator: z.void()', () => {
    it('emits no body param and Response return for z.void() body and response', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'POST',
                        path: '/ping/:id',
                        body: z.void(),
                        responses: {
                            204: z.void(),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun ping(build: TestAPIClient.Ping.Scope.() -> TestAPIClient.Ping.Args)');
        expect(output).not.toContain('class Body');
        // Void success returns Unit, no Response wrapper is emitted.
        expect(output).not.toContain(': TestAPIClient.Ping.Result');
        expect(output).toContain('sealed class Failure');
    });
});

describe('Kotlin generator: nullable', () => {
    const contract = defineConfig({
        routes: [
            k.routes({
                users: {
                    getUser: k.route({
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'NullableUser',
                                schema: z.object({
                                    id: z.string(),
                                    appVersion: z.string().nullable(),
                                    releaseNotes: z.string().nullable().optional(),
                                }),
                            }),
                        },
                    }),
                },
            }),
        ],
    }).api;

    it('maps a nullable field to a nullable type with no default, since its key is required', () => {
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val appVersion: String?,');
        expect(output).not.toContain('val appVersion: String? = null');
    });

    it('maps a nullish field to an optional that defaults to null and is left out', () => {
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val releaseNotes: String? = null');
        expect(output).not.toContain('Nullish');
    });

    it('maps a nullish query field to an optional, since a query string has no null', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        listUsers: {
                            method: 'GET',
                            path: '/users',
                            query: z.object({
                                cursor: z.string().nullish(),
                            }),
                            responses: {
                                200: z.object({
                                    ok: z.boolean(),
                                }),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('val cursor: String? = null');
        expect(output).not.toContain('Nullish');
    });

    it('leaves a null form field out', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        uploadAvatar: {
                            method: 'POST',
                            path: '/avatar',
                            contentType: 'multipart/form-data',
                            body: z.object({
                                file: z.instanceof(File),
                                caption: z.string().optional(),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('if (body.caption != null) {');
        expect(output).toContain('for (text in Kizuna.stringifyQueryValue(body.caption)) {');
        expect(output).toContain('multipartBuilder.addFormDataPart("caption", text)');
    });

    it('sends each item of a form list as a part of its own', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        addPhotos: {
                            method: 'POST',
                            path: '/photos',
                            contentType: 'multipart/form-data',
                            body: z.object({
                                tags: z.array(z.string()),
                                photos: z.array(FileSchema),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('for (text in Kizuna.stringifyQueryValue(body.tags)) {');
        expect(output).toContain('multipartBuilder.addFormDataPart("tags", text)');
        expect(output).toContain('for (file in body.photos) {');
        expect(output).toContain(
            'multipartBuilder.addFormDataPart("photos", file.filename, file.data.toRequestBody(file.mimeType.toMediaType()))'
        );
    });

    it('leaves @Serializable off a body whose only files are in a list', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        addPhotos: {
                            method: 'POST',
                            path: '/photos',
                            contentType: 'multipart/form-data',
                            body: z.object({
                                photos: z.array(FileSchema),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toMatch(/(?<!@Serializable\n\s*)data class Input\(/);
    });
});

describe('Kotlin generator: z.union()', () => {
    it('resolves one-or-many union (array | single.transform) to list type', () => {
        const contract = defineConfig({
            routes: [
                {
                    getByIds: {
                        method: 'GET',
                        path: '/items',
                        query: z.object({
                            ids: z.union([
                                z.array(z.string().uuid()).min(1).max(20),
                                z
                                    .string()
                                    .uuid()
                                    .transform((id) => [id]),
                            ]),
                        }),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('ids: List<String>');
        expect(output).not.toContain('JsonElement');
    });

    it('resolves union where all branches have the same type', () => {
        const contract = defineConfig({
            routes: [
                {
                    search: {
                        method: 'GET',
                        path: '/search',
                        query: z.object({
                            tag: z.union([z.string(), z.string()]),
                        }),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('tag: String');
        expect(output).not.toContain('JsonElement');
    });
});

describe('Kotlin generator: z.iso.datetime()', () => {
    it('maps z.iso.datetime() to Kotlin Instant, not String', () => {
        const contract = defineConfig({
            routes: [
                {
                    listEvents: {
                        method: 'GET',
                        path: '/events',
                        responses: {
                            200: z.object({
                                occurredAt: z.iso.datetime(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val occurredAt: Instant');
        expect(output).not.toContain('val occurredAt: String');
    });

    it('maps z.string().datetime() to Kotlin Instant (legacy style)', () => {
        const contract = defineConfig({
            routes: [
                {
                    listEvents: {
                        method: 'GET',
                        path: '/events',
                        responses: {
                            200: z.object({
                                occurredAt: z.string().datetime(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val occurredAt: Instant');
        expect(output).not.toContain('val occurredAt: String');
    });
});

describe('Kotlin generator: z.string().transform()', () => {
    it('resolves z.string().transform() to String (input type)', () => {
        const contract = defineConfig({
            routes: [
                {
                    list: {
                        method: 'GET',
                        path: '/list',
                        query: z.object({
                            label: z.string().transform((value) => value.trim()),
                        }),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('label: String');
        expect(output).not.toContain('JsonElement');
    });
});

describe('Kotlin generator: namespace wrapper', () => {
    it('wraps all types in an object named after config.namespaceName', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: Kizuna.model({ title: 'Error', schema: z.object({ id: z.string() }) }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('object TestAPI {');
        expect(output).toContain('data class Error(');
        expect(output).toContain('class TestAPIClient');
    });
});

describe('Kotlin generator: keyword property @SerialName', () => {
    it('emits @SerialName when a field name is a Kotlin keyword', () => {
        const contract = defineConfig({
            routes: [
                {
                    createUser: {
                        method: 'POST',
                        path: '/users',
                        body: z.object({
                            when: z.string(),
                            name: z.string(),
                        }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val `when`: String');
        expect(output).toContain('@SerialName');
    });
});

describe('Kotlin generator: Unit error responses', () => {
    it('emits data object for Unit error status in sealed Failure', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({ name: z.string() }),
                            401: z.void(),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data object Unauthorized : Failure()');
        expect(output).toContain('throw TestAPIClient.GetUser.Failure.Unauthorized');
    });
});

describe('Kotlin generator: z.int() maps to Int', () => {
    it('maps z.int() to Kotlin Int, not Double', () => {
        const contract = defineConfig({
            routes: [
                {
                    getStats: {
                        method: 'GET',
                        path: '/stats',
                        responses: {
                            200: z.object({
                                count: z.int(),
                                ratio: z.number(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val count: Int');
        expect(output).toContain('val ratio: Double');
    });
});

describe('Kotlin generator: doc comments on auto-named types', () => {
    it('emits a KDoc comment for an auto-named data class with a description', () => {
        const contract = defineConfig({
            routes: [
                {
                    healthCheck: {
                        method: 'GET',
                        path: '/health',
                        responses: {
                            200: z.object({ ok: z.boolean() }).meta({ description: 'Health check response' }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('/** Health check response */');
    });
});

describe('Kotlin generator: array type qualification', () => {
    it('array response type is placed inside Ok body field', () => {
        const contract = defineConfig({
            routes: [
                {
                    listItems: {
                        method: 'GET',
                        path: '/items',
                        responses: {
                            200: z.array(z.object({ id: z.string() })),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain(': TestAPIClient.ListItems.Result');
        expect(output).toContain('data class Result(val body: List<ResponseItem>)');
    });

    it('array response type in sub-client uses Ok body field', () => {
        const contract = defineConfig({
            routes: [
                {
                    items: {
                        list: {
                            method: 'GET',
                            path: '/items',
                            responses: {
                                200: z.array(z.object({ id: z.string() })),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain(': TestAPIClient.ItemsList.Result');
        expect(output).toContain('data class Result(val body: List<ResponseItem>)');
    });

    it('qualifies array element types in sub-client method parameters', () => {
        const contract = defineConfig({
            routes: [
                {
                    items: {
                        bulkCreate: {
                            method: 'POST',
                            path: '/items',
                            body: z.object({
                                tags: z.array(z.string()),
                            }),
                            responses: {
                                200: z.object({ ok: z.boolean() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('tags: List<String>');
        expect(output).not.toContain('TestAPI.List<String>');
    });

    it('qualifies array of user-defined types in query params', () => {
        const contract = defineConfig({
            routes: [
                {
                    items: {
                        list: {
                            method: 'GET',
                            path: '/items',
                            query: z.object({
                                kinds: z.array(z.enum(['a', 'b'])),
                            }),
                            responses: {
                                200: z.object({ ok: z.boolean() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // Within the operation object, the enum element resolves to its local name, a List of the
        // user-defined type, never the built-in List mis-qualified with the client namespace.
        expect(output).toContain('val kinds: List<QueryKindsItem>');
        expect(output).not.toContain('TestAPIClient.List<');
    });
});

describe('Kotlin generator: nested sub-client routing', () => {
    it('emits a sub-client class for a grouped router key', () => {
        const contract = defineConfig({
            routes: [
                {
                    users: {
                        getById: {
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({ id: z.string() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('class TestAPIUsersClient');
        expect(output).toContain('val users = TestAPIUsersClient(');
    });

    it('uses the leaf method name for grouped routes, not the full joined name', () => {
        const contract = defineConfig({
            routes: [
                {
                    users: {
                        getById: {
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({ id: z.string() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun getById(build: TestAPIClient.UsersGetById.Scope.() -> TestAPIClient.UsersGetById.Args)');
        expect(output).not.toContain('suspend fun usersGetById');
    });

    it('uses the full joined name for type naming to avoid collisions across groups', () => {
        const contract = defineConfig({
            routes: [
                {
                    users: {
                        getById: {
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({ id: z.string() }),
                            },
                        },
                    },
                    posts: {
                        getById: {
                            method: 'GET',
                            path: '/posts/:id',
                            responses: {
                                200: z.object({ id: z.string() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('TestAPIClient.UsersGetById.Result');
        expect(output).toContain('TestAPIClient.PostsGetById.Result');
    });

    it('keeps flat routes directly on the client when mixed with grouped routes', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                    health: {
                        check: {
                            method: 'GET',
                            path: '/health',
                            auth: false,
                            responses: {
                                200: z.object({ ok: z.boolean() }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun ping()');
        expect(output).toContain('class TestAPIHealthClient');
        expect(output).toContain('suspend fun check()');
    });
});

describe('Kotlin generator: responseHeaders', () => {
    it('emits Ok with body and headers when response headers are declared', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: {
                                body: z.object({ id: z.string() }),
                                headers: z.object({
                                    'x-request-id': z.string().optional(),
                                }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Response(');
        expect(output).toContain('val body:');
        expect(output).toContain('val headers: Headers');
        expect(output).toContain('data class Headers(');
        expect(output).toContain('val xRequestId: String?');
    });

    it('reads the header from response and passes it to Ok constructor', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: {
                                body: z.object({ id: z.string() }),
                                headers: z.object({
                                    'x-request-id': z.string().optional(),
                                }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val xRequestId = Kizuna.header<String>(json, httpResponse, "x-request-id", isString = true)');
    });

    it('reads a required header and a number header as their declared types', () => {
        const contract = defineConfig({
            routes: [
                {
                    searchUsers: {
                        method: 'GET',
                        path: '/users/search',
                        responses: {
                            200: {
                                body: z.object({
                                    ids: z.array(z.string()),
                                }),
                                headers: z.object({
                                    'x-request-id': z.string(),
                                    'x-total-count': z.int(),
                                }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val xRequestId: String,');
        expect(output).toContain('val xTotalCount: Int');
        expect(output).toContain('val xRequestId = Kizuna.requiredHeader<String>(json, httpResponse, "x-request-id", isString = true)');
        expect(output).toContain('val xTotalCount = Kizuna.requiredHeader<Int>(json, httpResponse, "x-total-count", isString = false)');
    });

    it('passes null for a header a status leaves out', () => {
        const contract = defineConfig({
            routes: [
                {
                    createTask: {
                        method: 'POST',
                        path: '/tasks',
                        responses: {
                            200: {
                                body: z.object({
                                    id: z.string(),
                                }),
                                headers: z.object({
                                    'x-request-id': z.string(),
                                }),
                            },
                            201: {
                                body: z.object({
                                    id: z.string(),
                                }),
                                headers: z.object({
                                    location: z.string(),
                                }),
                            },
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val xRequestId: String?');
        expect(output).toContain('val location: String?');
        expect(output).toContain('Headers(xRequestId = xRequestId, location = null)');
        expect(output).toContain('Headers(xRequestId = null, location = location)');
    });

    it('routes without responseHeaders emit Response with body only', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Result(val body:');
        expect(output).not.toContain('val headers: Headers');
    });
});

describe('Kotlin generator: owned type nesting', () => {
    it('nests an enum class inside its owning data class and removes it from top level', () => {
        const contract = defineConfig({
            routes: [
                {
                    getVideo: {
                        method: 'GET',
                        path: '/videos/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Video',
                                schema: z.object({
                                    id: z.string(),
                                    status: z.enum(['encoding', 'encoded', 'failed']),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Video(');
        expect(output).toContain('enum class Status');
        expect(output).toContain('val status: Status');
        expect(output).not.toContain('enum class VideoStatus');
    });

    it('nests an inline object inside its parent data class', () => {
        const contract = defineConfig({
            routes: [
                {
                    getPage: {
                        method: 'GET',
                        path: '/pages/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Page',
                                schema: z.object({
                                    id: z.string(),
                                    images: z.object({
                                        portrait: z.string(),
                                        landscape: z.string().optional(),
                                    }),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Page(');
        expect(output).toContain('data class Images(');
        expect(output).toContain('val images: Images');
        expect(output).not.toContain('data class PageImages');
    });

    it('does not nest an inline object that has its own meta.id', () => {
        const Image = Kizuna.model({
            title: 'Image',
            schema: z.object({
                url: z.string(),
                width: z.number().int(),
            }),
        });
        const contract = defineConfig({
            routes: [
                {
                    getPage: {
                        method: 'GET',
                        path: '/pages/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Page',
                                schema: z.object({
                                    id: z.string(),
                                    image: Image,
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Page(');
        expect(output).toContain('data class Image(');
        expect(output).toContain('val image: Image');
        const pageSection = output.slice(output.indexOf('data class Page('));
        const pageEnd = pageSection.indexOf('\n\n');
        const imageInPage = pageSection.indexOf('data class Image(');
        expect(imageInPage === -1 || imageInPage > pageEnd).toBe(true);
    });

    it('handles deeply nested inline objects', () => {
        const contract = defineConfig({
            routes: [
                {
                    getPage: {
                        method: 'GET',
                        path: '/pages/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Page',
                                schema: z.object({
                                    settings: z.object({
                                        theme: z.object({
                                            color: z.string(),
                                        }),
                                    }),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).not.toContain('data class PageSettings');
        expect(output).not.toContain('data class PageSettingsTheme');
        expect(output).toContain('data class Settings(');
        expect(output).toContain('data class Theme(');
    });

    it('keeps sibling anonymous objects apart when one field name is a prefix of another (identical shapes)', () => {
        const contract = defineConfig({
            routes: [
                {
                    getOrderItem: {
                        method: 'GET',
                        path: '/order-items/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'FittingProductOrderItem',
                                schema: z.object({
                                    type: z.literal('fittingItem'),
                                    image: z
                                        .object({
                                            id: z.string(),
                                            url: z.string(),
                                        })
                                        .nullable()
                                        .optional(),
                                    images: z
                                        .array(
                                            z.object({
                                                id: z.string(),
                                                url: z.string(),
                                            })
                                        )
                                        .optional(),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // `ImagesItem` must nest under the parent, not get claimed by `Image` as `sItem`
        expect(output).toContain('data class Image(');
        expect(output).toContain('data class ImagesItem(');
        expect(output).toContain('val images: List<ImagesItem>?');
        expect(output).not.toContain('data class sItem');
        expect(output).not.toContain('FittingProductOrderItemImagesItem');
    });
});

describe('Kotlin generator: @Deprecated', () => {
    const DeprecatedFieldSchema = z.object({
        id: z.string(),
        email: z.string().meta({
            deprecated: true,
        }),
    });
    const deprecationRoutes = k.routes({
        getUserById: k.route({
            method: 'GET',
            path: '/users/by-id/:id',
            deprecated: true,
            responses: {
                200: DeprecatedFieldSchema,
            },
        }),
        oldRoute: k.route({
            method: 'GET',
            path: '/old',
            deprecated: 'use newRoute instead',
            responses: {
                200: z.object({
                    ok: z.boolean(),
                }),
            },
        }),
        sunsetRoute: k.route({
            method: 'GET',
            path: '/sunset',
            deprecated: {
                message: 'use newRoute instead',
                date: '2026-03-01T00:00:00Z',
                link: 'https://example.com/changelog/old',
            },
            sunset: '2027-01-01T00:00:00Z',
            responses: {
                200: z.object({
                    ok: z.boolean(),
                }),
            },
        }),
        getUser: k.route({
            method: 'GET',
            path: '/users/:id',
            responses: {
                200: DeprecatedFieldSchema,
            },
        }),
        getUserByIdV2: k.route({
            method: 'GET',
            path: '/users/v2/:id',
            responses: {
                200: z.object({
                    id: z.string(),
                    email: z.string().meta({
                        deprecated: 'use email_address instead',
                    }),
                }),
            },
        }),
    });
    const deprecatedContract = defineConfig({
        routes: [deprecationRoutes],
    }).api;

    const generate = (routes: ApiDefinition['routes']): string => generateKotlinClient({ routes } as ApiDefinition, baseConfig);

    it('emits @Deprecated on a deprecated route method', () => {
        const output = generate({ getUserById: deprecatedContract.routes.getUserById });
        expect(output).toContain('@Deprecated');
        expect(output).toContain('fun getUserById');
    });

    it('does not include a custom message on a bare @deprecated route', () => {
        const output = generate({ getUserById: deprecatedContract.routes.getUserById });
        expect(output).toContain('@Deprecated("Deprecated")');
    });

    it('emits @Deprecated with message on a deprecated route with a message', () => {
        const output = generate({ oldRoute: deprecatedContract.routes.oldRoute });
        expect(output).toContain('@Deprecated("use newRoute instead")');
        expect(output).toContain('fun oldRoute');
    });

    it('emits the object form message on a route with a deprecation date and sunset', () => {
        const output = generate({ sunsetRoute: deprecatedContract.routes.sunsetRoute });
        expect(output).toContain('@Deprecated("use newRoute instead")');
        expect(output).toContain('fun sunsetRoute');
    });

    it('emits @Deprecated on a deprecated field in a response data class', () => {
        const output = generate({ getUser: deprecatedContract.routes.getUser });
        expect(output).toContain('@Deprecated');
        expect(output).toContain('val email: String');
    });

    it('emits @Deprecated with message on a deprecated field with a message', () => {
        const output = generate({ getUserByIdV2: deprecatedContract.routes.getUserByIdV2 });
        expect(output).toContain('@Deprecated("use email_address instead")');
        expect(output).toContain('val email: String');
    });
});

describe('Kotlin generator: HEAD method', () => {
    it('returns Unit on success and throws a void NotFound for HEAD', () => {
        const contract = defineConfig({
            routes: [
                {
                    checkUser: {
                        method: 'HEAD',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                id: z.string(),
                                name: z.string(),
                            }),
                            404: z.void(),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun checkUser(build: TestAPIClient.CheckUser.Scope.() -> TestAPIClient.CheckUser.Args)');
        expect(output).not.toContain(': TestAPIClient.CheckUser.Result');
        expect(output).toContain('data object NotFound : Failure()');
    });

    it('generates OPTIONS method with normal body decoding', () => {
        const contract = defineConfig({
            routes: [
                {
                    describeUsers: {
                        method: 'OPTIONS',
                        path: '/users',
                        responses: {
                            200: z.object({
                                allow: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun describeUsers()');
        expect(output).toContain('decodeFromString');
    });
});

describe('Kotlin generator: automatic validation error', () => {
    it('adds BadRequest variant in sealed Failure for route with body', () => {
        const contract = defineConfig({
            routes: [
                {
                    createUser: {
                        method: 'POST',
                        path: '/users',
                        body: z.object({
                            name: z.string(),
                        }),
                        responses: {
                            201: z.object({
                                id: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class BadRequest(val body: TestAPIClient.ValidationError) : Failure()');
        expect(output).toContain('data class ValidationError(');
        expect(output).toContain('data class ValidationIssue(');
    });

    it('does not add validation case for a route that validates nothing', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).not.toContain('ValidationError');
        expect(output).not.toContain('ValidationIssue');
    });

    it('uses ValidationError variant when route also declares 400', () => {
        const contract = defineConfig({
            routes: [
                {
                    createUser: {
                        method: 'POST',
                        path: '/users',
                        body: z.object({
                            name: z.string(),
                        }),
                        responses: {
                            201: z.object({
                                id: z.string(),
                            }),
                            400: z.object({
                                message: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class BadRequest(val body: Response400) : Failure()');
        expect(output).toContain('data class ValidationError(val body: TestAPIClient.ValidationError) : Failure()');
    });

    it('groups duplicate status codes into a single when branch', () => {
        const contract = defineConfig({
            routes: [
                {
                    createUser: {
                        method: 'POST',
                        path: '/users',
                        body: z.object({
                            name: z.string(),
                        }),
                        responses: {
                            201: z.object({
                                id: z.string(),
                            }),
                            400: z.object({
                                message: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        const matches = output.match(/400 -> \{/g);
        expect(matches).toHaveLength(1);
    });
});

describe('Kotlin generator: @SerialName for wire names', () => {
    it('emits @SerialName when property name is sanitized from a hyphenated wire name', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                'first-name': z.string(),
                                'last-name': z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('@SerialName("first-name")');
        expect(output).toContain('val firstName: String');
        expect(output).toContain('@SerialName("last-name")');
        expect(output).toContain('val lastName: String');
    });

    it('preserves snake_case field names as valid Kotlin identifiers', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                first_name: z.string(),
                                last_name: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val first_name: String');
        expect(output).toContain('val last_name: String');
        expect(output).not.toContain('@SerialName');
        // Verbatim wire names are intentional; the file is exempt from the snake_case naming inspections.
        expect(output).toContain(
            '@file:Suppress("PropertyName", "LocalVariableName", "ConstructorParameterNaming", "SpellCheckingInspection", "unused", "RedundantVisibilityModifier", "RedundantUnitReturnType")'
        );
    });
});

describe('Kotlin generator: camelCaseProperties option', () => {
    const contract = defineConfig({
        routes: [
            {
                getStats: {
                    method: 'GET',
                    path: '/stats',
                    responses: {
                        200: z.object({
                            total_count: z.int(),
                            page_size: z.int(),
                        }),
                    },
                },
            },
        ],
    }).api;

    it('keeps wire names verbatim by default', () => {
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val total_count: Int');
        expect(output).not.toContain('@SerialName');
    });

    it('converts to camelCase with @SerialName when enabled', () => {
        const output = generateKotlinClient(contract, {
            ...baseConfig,
            camelCaseProperties: true,
        });
        expect(output).toContain('@SerialName("total_count") val totalCount: Int');
        expect(output).toContain('@SerialName("page_size") val pageSize: Int');
        expect(output).not.toContain('val total_count');
        // camelCase output has no underscores to flag, so the naming inspections are dropped ,
        // but the brand/library/redundancy suppressions still apply.
        expect(output).toContain(
            '@file:Suppress("SpellCheckingInspection", "unused", "RedundantVisibilityModifier", "RedundantUnitReturnType")'
        );
        expect(output).not.toContain('PropertyName');
    });
});

describe('Kotlin generator: z.bigint() maps to Long', () => {
    it('maps z.bigint() to Kotlin Long', () => {
        const contract = defineConfig({
            routes: [
                {
                    getStats: {
                        method: 'GET',
                        path: '/stats',
                        responses: {
                            200: z.object({
                                totalBytes: z.bigint(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val totalBytes: Long');
    });
});

describe('Kotlin generator: discriminated union', () => {
    it('emits a sealed interface with @JsonClassDiscriminator for discriminated unions', () => {
        const contract = defineConfig({
            routes: [
                {
                    send: {
                        method: 'POST',
                        path: '/send',
                        body: z.discriminatedUnion('channel', [
                            z.object({
                                channel: z.literal('email'),
                                to: z.string(),
                            }),
                            z.object({
                                channel: z.literal('sms'),
                                phone: z.string(),
                            }),
                        ]),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('@JsonClassDiscriminator("channel")');
        expect(output).toContain('sealed interface Input');
        expect(output).toContain('@SerialName("email")');
        expect(output).toContain('@SerialName("sms")');
    });

    const statusContract = defineConfig({
        routes: [
            {
                setStatus: {
                    method: 'PUT',
                    path: '/status',
                    body: z.discriminatedUnion('kind', [
                        z.object({
                            kind: z.literal('available'),
                            message: z.string(),
                        }),
                        z.object({
                            kind: z.literal('away'),
                            message: z.string(),
                            away_until: z.iso.date(),
                        }),
                    ]),
                    responses: {
                        204: z.void(),
                    },
                },
            },
        ],
    }).api;

    it('writes the fields of a union declared on a route into its variants', () => {
        const output = generateKotlinClient(statusContract, baseConfig);
        expect(output).toContain('data class Available(override val message: String) : Input {');
        expect(output).toContain('override val kind: String get() = "available"');
        expect(output).not.toContain('val value: InputAvailable');
        expect(output).not.toContain('data class InputAvailable');
    });

    it('reads the fields every variant carries off the union', () => {
        const output = generateKotlinClient(statusContract, baseConfig);
        expect(output).toContain('sealed interface Input {\n            val kind: String\n            val message: String\n');
    });

    it('decodes a variant of a union declared on a route from the rest of the object when it is tolerant', () => {
        const output = generateKotlinClient(statusContract, {
            namespaceName: 'TestAPI',
            unknownEnumCase: true,
        });
        expect(output).toContain('"available" -> input.json.decodeFromJsonElement(Available.serializer(), body)');
        expect(output).toContain('is Available -> "available" to output.json.encodeToJsonElement(Available.serializer(), value)');
    });

    it('keeps the wire name of a renamed field in a union variant', () => {
        const output = generateKotlinClient(statusContract, {
            namespaceName: 'TestAPI',
            camelCaseProperties: true,
        });
        expect(output).toContain('@SerialName("away_until") val awayUntil: String');
    });

    it('emits a nested enum class for an inline z.enum, matching the field reference', () => {
        const contract = defineConfig({
            routes: [
                {
                    getVideo: {
                        method: 'GET',
                        path: '/videos/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Video',
                                schema: z.object({
                                    encodingStatus: z.enum(['encoding', 'encoded', 'failed']),
                                    url: z.string(),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // The inline enum nests under its owner and the field references the same name.
        expect(output).toContain('val encodingStatus: EncodingStatus');
        expect(output).toContain('enum class EncodingStatus');
        // No dangling reference to an enum that was never emitted.
        expect(output).not.toContain('VideoEncodingStatus');
    });

    it('emits a named enum model once and shares it between parents', () => {
        const BaseUnitSchema = Kizuna.model({
            title: 'BaseUnit',
            schema: z.enum(['g', 'ml']),
        });
        const contract = defineConfig({
            routes: [
                {
                    getFood: {
                        method: 'GET',
                        path: '/foods/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Food',
                                schema: z.object({
                                    id: z.string(),
                                    baseUnit: BaseUnitSchema,
                                }),
                            }),
                        },
                    },
                    getFoodEntry: {
                        method: 'GET',
                        path: '/food-entries/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'FoodEntry',
                                schema: z.object({
                                    id: z.string(),
                                    baseUnit: BaseUnitSchema,
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output.match(/enum class BaseUnit/g)).toHaveLength(1);
        expect(output).not.toContain('FoodBaseUnit');
        expect(output).not.toContain('FoodEntryBaseUnit');
        expect(output).toContain('val baseUnit: BaseUnit');
    });

    it('types a described model field as the model', () => {
        const ArticleStatusSchema = Kizuna.model({
            title: 'ArticleStatus',
            schema: z.enum(['draft', 'published']),
        });
        const contract = defineConfig({
            routes: [
                {
                    getArticle: {
                        method: 'GET',
                        path: '/articles/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Article',
                                schema: z.object({
                                    status: ArticleStatusSchema.describe('Set by the editor'),
                                    previousStatus: ArticleStatusSchema.meta({
                                        deprecated: true,
                                    }),
                                    scheduledStatus: ArticleStatusSchema.describe('Applied at the scheduled time').optional(),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output.match(/enum class \w*Status\b/g)).toEqual(['enum class ArticleStatus']);
        expect(output).toContain('val status: ArticleStatus');
        expect(output).toContain('val previousStatus: ArticleStatus');
        expect(output).toContain('val scheduledStatus: ArticleStatus? = null');
    });

    it('declares a model reached only through a described copy', () => {
        const AuthorSchema = Kizuna.model({
            title: 'Author',
            schema: z.object({
                name: z.string(),
            }),
        });
        const contract = defineConfig({
            routes: [
                {
                    getArticle: {
                        method: 'GET',
                        path: '/articles/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Article',
                                schema: z.object({
                                    writer: AuthorSchema.describe('Shown in the byline'),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val writer: Author');
        expect(output).toContain('data class Author(');
        expect(output).not.toContain('class Writer');
    });

    it('keeps a named enum model at top level when its title starts with the parent class name', () => {
        const FoodSourceSchema = Kizuna.model({
            title: 'FoodSource',
            schema: z.enum(['manual', 'barcode']),
        });
        const contract = defineConfig({
            routes: [
                {
                    getFood: {
                        method: 'GET',
                        path: '/foods/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Food',
                                schema: z.object({
                                    id: z.string(),
                                    source: FoodSourceSchema,
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('enum class FoodSource');
        expect(output).toContain('val source: FoodSource');
        expect(output).not.toContain('enum class Source');
    });

    it('emits union members under their model title so direct field references resolve', () => {
        const Video = Kizuna.model({
            title: 'Video',
            schema: z.object({
                encodingStatus: z.enum(['encoding', 'encoded', 'failed']),
                url: z.string(),
            }),
        });
        const ImageAttachment = Kizuna.model({
            title: 'ImageAttachment',
            schema: z.object({ kind: z.literal('image'), url: z.string(), order: z.string() }),
        });
        const VideoAttachment = Kizuna.model({
            title: 'VideoAttachment',
            schema: Video.extend({ kind: z.literal('video'), order: z.string() }),
        });
        const Attachment = Kizuna.model({
            title: 'Attachment',
            schema: z.discriminatedUnion('kind', [ImageAttachment, VideoAttachment]),
        });
        const contract = defineConfig({
            routes: [
                {
                    getMessage: {
                        method: 'GET',
                        path: '/messages/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Message',
                                schema: z.object({
                                    attachments: z.array(Attachment),
                                    images: z.array(ImageAttachment),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // Members are top-level data classes named after their title, implementing the sealed
        // interface, never nested under the discriminant literal.
        expect(output).toContain('sealed interface Attachment');
        expect(output).toContain('data class ImageAttachment(');
        expect(output).toContain('data class VideoAttachment(');
        expect(output).toContain(') : Attachment');
        expect(output).toContain('@SerialName("image")');
        expect(output).toContain('@SerialName("video")');
        // The direct field reference resolves to the emitted member type.
        expect(output).toContain('val images: List<ImageAttachment>');
        // The member's inline enum nests under it, referenced by the same name.
        expect(output).toContain('val encodingStatus: EncodingStatus');
        expect(output).toContain('enum class EncodingStatus');
        expect(output).not.toContain('VideoAttachmentEncodingStatus');
        // The discriminator field is dropped; kotlinx derives it from @SerialName.
        expect(output).not.toContain('val kind: String');
    });
});

describe('Kotlin generator: imports', () => {
    it('includes required imports in the generated file', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('import kotlinx.serialization.*');
        expect(output).toContain('import kotlinx.serialization.json.*');
        expect(output).toContain('import kotlinx.datetime.Instant');
        expect(output).toContain('import okhttp3.*');
    });
});

describe('Kotlin generator: throw-on-error model', () => {
    it('returns a Response wrapper and a sealed Failure for single-success routes', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({ name: z.string() }),
                            404: z.object({ detail: z.string() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain(
            'suspend fun getUser(build: TestAPIClient.GetUser.Scope.() -> TestAPIClient.GetUser.Args): TestAPIClient.GetUser.Result'
        );
        expect(output).toContain('data class Result(val body:');
        expect(output).toContain('sealed class Failure(message: String? = null) : Exception(message)');
        expect(output).toContain('data class NotFound(val body:');
        expect(output).toContain('class Unexpected(val statusCode: Int, val data: ByteArray) : Failure');
        expect(output).toContain('@Throws(TestAPIClient.GetUser.Failure::class)');
        // No sealed Response / Ok / getOrThrow in the throw model.
        expect(output).not.toContain('sealed interface Response');
        expect(output).not.toContain('getOrThrow');
    });

    it('wraps multi-status success in a sealed Success carried by Response.body', () => {
        const contract = defineConfig({
            routes: [
                {
                    archive: {
                        method: 'POST',
                        path: '/archive/:id',
                        responses: {
                            200: z.object({ alreadyArchived: z.boolean() }),
                            201: z.object({ archivedAt: z.string() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('sealed interface Success');
        expect(output).toContain('data class Status200(val body:');
        expect(output).toContain('data class Status201(val body:');
        expect(output).toContain('data class Result(val body: Success)');
    });

    it('throws the typed Failure for error statuses and returns Response on success', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({ name: z.string() }),
                            404: z.object({ detail: z.string() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('throw TestAPIClient.GetUser.Failure.NotFound(body = payload)');
        expect(output).toContain('return@use TestAPIClient.GetUser.Result(body = payload)');
        expect(output).toContain('throw TestAPIClient.GetUser.Failure.Unexpected(statusCode = statusCode, data = data)');
    });
});

describe('Kotlin generator: inline response body name', () => {
    it('names the inline 200 body Response, distinct from the Result wrapper', () => {
        const contract = defineConfig({
            routes: [
                {
                    listUsers: {
                        method: 'GET',
                        path: '/users',
                        responses: {
                            200: z.object({
                                users: z.array(z.string()),
                                total: z.number(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class Response(');
        expect(output).toContain('data class Result(val body: Response)');
    });
});

describe('Kotlin generator: enum query wire value', () => {
    it('carries the @SerialName as wireValue rather than guessing from the constant name', () => {
        const contract = defineConfig({
            routes: [
                {
                    listEvents: {
                        method: 'GET',
                        path: '/events',
                        query: z.object({
                            kind: z.enum(['userCreated', 'user.deleted']).optional(),
                        }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('enum class QueryKind(override val wireValue: String) : KizunaQueryValue');
        expect(output).toContain('@SerialName("userCreated") USERCREATED("userCreated")');
        expect(output).toContain('@SerialName("user.deleted") USER_DELETED("user.deleted")');
        expect(output).toContain('interface KizunaQueryValue');
        expect(output).toContain('is KizunaQueryValue -> listOf(value.wireValue)');
        // The old behaviour lowercased the constant name and dropped @SerialName.
        expect(output).not.toContain('value.name.lowercase()');
    });
});

describe('Kotlin generator: package declaration', () => {
    it('emits a package declaration when packageName is set', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, {
            namespaceName: 'TestAPI',
            packageName: 'com.example.api',
        });
        expect(output.split('\n').slice(0, 6)).toContain('package com.example.api');
    });

    it('omits the package declaration when packageName is absent', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).not.toContain('package ');
    });
});

describe('Kotlin generator: bodyless POST/PUT/PATCH', () => {
    it('sends an empty body so OkHttp does not reject a null body', () => {
        const contract = defineConfig({
            routes: [
                {
                    ping: {
                        method: 'POST',
                        path: '/ping/:id',
                        responses: {
                            204: z.void(),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('.method("POST", ByteArray(0).toRequestBody(null))');
        expect(output).not.toContain('.method("POST", null)');
    });

    it('keeps a null body for bodyless GET', () => {
        const contract = defineConfig({
            routes: [
                {
                    check: {
                        method: 'GET',
                        path: '/check',
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('.method("GET", null)');
    });
});

describe('Kotlin generator: grouped request components (params/body/query/headers)', () => {
    it('emits each group as a builder class and a builder-lambda method parameter', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        headers: z.object({ 'x-request-id': z.string() }),
                        responses: {
                            200: z.object({ id: z.string() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun getUser(build: TestAPIClient.GetUser.Scope.() -> TestAPIClient.GetUser.Args');
        expect(output).toContain('data class Params(val id: String)');
        expect(output).toContain('data class Headers(val xRequestId: String)');
        // the scope factory chains required channels; the request code reads fields off the built args
        expect(output).toContain('fun params(id: String): AfterParams = AfterParams(params = Params(id = id))');
        expect(output).toContain(
            'fun headers(xRequestId: String): AfterHeaders = AfterHeaders(params = params, headers = Headers(xRequestId = xRequestId))'
        );
        expect(output).toContain('val params = args.params');
        expect(output).toContain('Kizuna.encodePathSegment(params.id)');
    });

    it('emits a multi-field Query builder with all fields', () => {
        const contract = defineConfig({
            routes: [
                {
                    search: {
                        method: 'GET',
                        path: '/search',
                        query: z.object({ q: z.string(), limit: z.int() }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // required query (has required fields) → non-defaulted lambda parameter
        expect(output).toContain('suspend fun search(build: TestAPIClient.Search.Scope.() -> TestAPIClient.Search.Args)');
        expect(output).toContain('data class Query(');
        expect(output).toContain('val q: String,');
        expect(output).toContain('val limit: Int');
    });

    it('defaults an all-optional group to {} so it can be omitted at the call site', () => {
        const contract = defineConfig({
            routes: [
                {
                    list: {
                        method: 'GET',
                        path: '/items',
                        query: z.object({ page: z.int().optional(), limit: z.int().optional() }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('build: TestAPIClient.List.Scope.() -> TestAPIClient.List.Args = { query() }');
    });

    it('wraps an object body in a Body builder exposing its fields, built into the payload for encoding', () => {
        const contract = defineConfig({
            routes: [
                {
                    createUser: {
                        method: 'POST',
                        path: '/users',
                        body: Kizuna.model({
                            title: 'CreateUserInput',
                            schema: z.object({ name: z.string(), email: z.string().optional() }),
                        }),
                        responses: {
                            201: z.object({ id: z.string() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun createUser(build: TestAPIClient.CreateUser.Scope.() -> TestAPIClient.CreateUser.Args)');
        expect(output).toContain('data class Body(');
        expect(output).toContain('val name: String,');
        // the flattened body fields build the payload, required `name` non-null, optional `email` nullable
        expect(output).toContain('val payload = TestAPIClient.CreateUser.Input(name = body.name, email = body.email)');
        expect(output).toContain('json.encodeToString(payload)');
    });

    it('wraps a struct body in a Body builder carrying the payload directly', () => {
        const contract = defineConfig({
            routes: [
                {
                    send: {
                        method: 'POST',
                        path: '/send',
                        body: Kizuna.model({
                            title: 'BigInput',
                            schema: z.object({
                                a: z.string(),
                                b: z.string(),
                                c: z.string(),
                                d: z.string(),
                                e: z.string(),
                                f: z.string(),
                                g: z.string(),
                            }),
                        }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // >6 fields → the body is kept as a struct payload rather than flattened
        expect(output).toContain('data class Body(val payload: TestAPI.BigInput)');
        expect(output).toContain('json.encodeToString(body.payload)');
    });

    it('orders required groups before optional ones so optional groups keep trailing defaults', () => {
        const contract = defineConfig({
            routes: [
                {
                    list: {
                        method: 'GET',
                        path: '/users/:id',
                        query: z.object({ page: z.int().optional() }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('suspend fun list(build: TestAPIClient.List.Scope.() -> TestAPIClient.List.Args)');
        // the optional query is only reachable after the required params step
        expect(output).not.toContain('fun query(page: Int? = null): AfterQuery = AfterQuery(params = null');
        expect(output).toContain('fun query(page: Int? = null): AfterQuery = AfterQuery(params = params, query = Query(page = page))');
        const signatureCount = output.split('suspend fun list(').length - 1;
        expect(signatureCount).toBe(1);
    });

    it('sanitizes enum values that are not valid Kotlin identifiers (leading digit, dashes)', () => {
        const contract = defineConfig({
            routes: [
                {
                    listAssets: {
                        method: 'GET',
                        path: '/assets',
                        query: z.object({ kind: z.enum(['3d-model', 'image']) }),
                        responses: {
                            200: z.object({ ok: z.boolean() }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // dashes → underscores, leading digit → `_` prefix; the original value is kept as the wireValue
        expect(output).toContain('@SerialName("3d-model") _3D_MODEL("3d-model")');
        expect(output).not.toContain(' 3D_MODEL(');
    });
});

describe('Kotlin generator: request context', () => {
    const analytics = k.requestContext({
        headers: z.object({
            'x-session-id': z.string().optional(),
            'x-tenant': z.string(),
        }),
        context: z.object({
            sessionId: z.string().nullable(),
        }),
    });

    const ctxKConfig = {
        requestContext: {
            analytics,
        },
    };
    const ctxK = new Kizuna<{
        requestContext: {
            analytics: typeof analytics;
        };
    }>();

    const ctxContract = defineConfig({
        ...ctxKConfig,
        routes: [
            ctxK.routes({
                users: {
                    listUsers: ctxK.route({
                        method: 'GET',
                        path: '/users',
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                },
            }),
        ],
    }).api;

    it('emits a RequestContext class and a required constructor parameter', () => {
        const output = generateKotlinClient(ctxContract, baseConfig);
        expect(output).toContain('data class RequestContext');
        expect(output).toContain('requestContext: RequestContext,');
        expect(output).toContain('private val requestContextHeaders: Map<String, String> = buildMap');
        expect(output).toContain('for ((name, value) in requestContextHeaders) requestBuilder = requestBuilder.header(name, value)');
        expect(output).toContain('put("x-tenant", requestContext.xTenant)');
        expect(output).toContain('if (requestContext.xSessionId != null) put("x-session-id", requestContext.xSessionId!!)');
    });

    it('emits nothing when the contract declares no request context headers', () => {
        const plainContract = defineConfig({
            routes: [
                k.routes({
                    ping: k.route({
                        method: 'GET',
                        path: '/ping',
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                }),
            ],
        }).api;
        const output = generateKotlinClient(plainContract, baseConfig);
        expect(output).not.toContain('RequestContext');
        expect(output).not.toContain('requestContextHeaders');
    });
});

describe('Kotlin generator: ByteArray structural equality', () => {
    it('emits Failure.Unexpected/Decoding as plain classes, not data classes (no per-op boilerplate)', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                name: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // Thrown exceptions are never compared by value, so they stay plain classes ,
        // no `data`, no ByteArray equals/hashCode boilerplate, no ArrayInDataClass warning.
        expect(output).toContain('class Unexpected(val statusCode: Int, val data: ByteArray) : Failure("Unexpected status $statusCode")');
        expect(output).toContain(
            'class Decoding(override val cause: Throwable, val statusCode: Int, val data: ByteArray) : Failure(cause.message)'
        );
        expect(output).not.toContain('data class Unexpected');
        expect(output).not.toContain('data class Decoding');
    });

    it('overrides equals/hashCode on MultipartFile', () => {
        const contract = defineConfig({
            routes: [
                {
                    upload: {
                        method: 'POST',
                        path: '/upload',
                        contentType: 'multipart/form-data',
                        body: z.object({
                            file: z.instanceof(File),
                        }),
                        responses: {
                            201: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class MultipartFile(');
        expect(output).toContain(
            'override fun equals(other: Any?) = other is MultipartFile && data.contentEquals(other.data) && filename == other.filename && mimeType == other.mimeType'
        );
        expect(output).toContain(
            'override fun hashCode() = 31 * (31 * data.contentHashCode() + filename.hashCode()) + mimeType.hashCode()'
        );
    });
});

describe('Kotlin generator: emitted-syntax cleanups', () => {
    it('inlines the status code into the when expression', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                name: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('when (val statusCode = httpResponse.code) {');
        expect(output).not.toContain('val statusCode = httpResponse.code\n');
    });

    it('declares path as val when the route has no path params, var when it does', () => {
        const contract = defineConfig({
            routes: [
                {
                    listUsers: {
                        method: 'GET',
                        path: '/users',
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                name: z.string(),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('val path = "/users"');
        expect(output).toContain('var path = "/users/:id"');
    });

    it('emits an empty success branch for void-success routes', () => {
        const contract = defineConfig({
            routes: [
                {
                    remove: {
                        method: 'DELETE',
                        path: '/users/:id',
                        responses: {
                            204: z.void(),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('204 -> {}');
        expect(output).not.toContain('204 -> {\n');
    });
});

describe('Kotlin generator: unknownEnumCase', () => {
    const tolerantConfig = {
        namespaceName: 'TestAPI',
        unknownEnumCase: true,
    };

    const enumContract = (values: [string, ...string[]]): ApiDefinition =>
        defineConfig({
            routes: [
                {
                    getOrder: {
                        method: 'GET',
                        path: '/orders/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'Order',
                                schema: z.object({
                                    id: z.string(),
                                    status: z.enum(values),
                                }),
                            }),
                        },
                    },
                },
            ],
        }).api;

    it('emits a strict enum class by default', () => {
        const output = generateKotlinClient(enumContract(['encoding', 'encoded', 'failed']), baseConfig);
        expect(output).toContain('enum class Status(override val wireValue: String) : KizunaQueryValue');
        expect(output).not.toContain('sealed interface Status');
    });

    it('emits a sealed interface with an Unknown member when enabled', () => {
        const output = generateKotlinClient(enumContract(['encoding', 'encoded', 'failed']), tolerantConfig);
        expect(output).toContain('@Serializable(with = Status.Serializer::class)');
        expect(output).toContain('sealed interface Status : KizunaQueryValue');
        expect(output).toContain('data class Unknown(override val wireValue: String) : Status');
        expect(output).toContain('else -> Unknown(wireValue)');
        // descriptor/encoding imports are pulled in only when a tolerant enum needs them
        expect(output).toContain('import kotlinx.serialization.descriptors.*');
        expect(output).toContain('import kotlinx.serialization.encoding.*');
    });

    it('does not import serializer descriptors when the flag is off', () => {
        const output = generateKotlinClient(enumContract(['encoding', 'encoded', 'failed']), baseConfig);
        expect(output).not.toContain('import kotlinx.serialization.descriptors.*');
    });

    const activityContract = (extensible: boolean): ApiDefinition =>
        defineConfig({
            routes: [
                {
                    listActivity: {
                        method: 'GET',
                        path: '/activity',
                        responses: {
                            200: z.array(
                                Kizuna.model({
                                    title: 'Activity',
                                    schema: z.discriminatedUnion('kind', [
                                        z.object({
                                            kind: z.literal('taskCreated'),
                                            id: z.string(),
                                            title: z.string(),
                                        }),
                                        z.object({
                                            kind: z.literal('commentAdded'),
                                            id: z.string(),
                                            body: z.string(),
                                        }),
                                    ]),
                                    extensible,
                                })
                            ),
                        },
                    },
                },
            ],
        }).api;

    it('keeps a union strict by default', () => {
        const output = generateKotlinClient(activityContract(false), baseConfig);
        expect(output).toContain('@JsonClassDiscriminator("kind")');
        expect(output).not.toContain('data class Unknown(val wireValue: String) : Activity');
    });

    it('gives a union an Unknown member and a serializer that falls back to it when enabled', () => {
        const output = generateKotlinClient(activityContract(false), tolerantConfig);
        expect(output).toContain('@Serializable(with = Activity.Serializer::class)');
        expect(output).toContain('data class Unknown(val wireValue: String) : Activity');
        expect(output).toContain('"taskCreated" -> input.json.decodeFromJsonElement(TaskCreated.serializer(), body)');
        expect(output).toContain('else -> Unknown(kind ?: "")');
        expect(output).toContain('output.encodeJsonElement(JsonObject(mapOf("kind" to JsonPrimitive(kind)) + body.jsonObject))');
        expect(output).toContain('is Unknown -> throw SerializationException');
        expect(output).toContain('import kotlinx.serialization.descriptors.*');
    });

    it('gives an extensible union the Unknown member without the flag', () => {
        const output = generateKotlinClient(activityContract(true), baseConfig);
        expect(output).toContain('data class Unknown(val wireValue: String) : Activity');
        expect(output).not.toContain('@JsonClassDiscriminator("kind")');
    });

    it('gives an extensible enum the Unknown member without the flag, and leaves other enums strict', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [
                    {
                        getOrder: {
                            method: 'GET',
                            path: '/orders/:id',
                            responses: {
                                200: z.object({
                                    status: Kizuna.model({
                                        title: 'OrderStatus',
                                        schema: z.enum(['open', 'shipped']),
                                        extensible: true,
                                    }),
                                    priority: Kizuna.model({
                                        title: 'Priority',
                                        schema: z.enum(['low', 'high']),
                                    }),
                                }),
                            },
                        },
                    },
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('data class Unknown(override val wireValue: String) : OrderStatus');
        expect(output).toContain('enum class Priority(override val wireValue: String) : KizunaQueryValue');
    });
});

describe('Kotlin generator: union variants owned by a name-prefix class', () => {
    it('does not duplicate sealed variant payloads as nested classes', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'User',
                                schema: z.object({
                                    id: z.string(),
                                }),
                            }),
                        },
                    },
                    getActivity: {
                        method: 'GET',
                        path: '/activity',
                        responses: {
                            200: Kizuna.model({
                                title: 'UserActivityEvent',
                                schema: z.discriminatedUnion('kind', [
                                    z.object({
                                        kind: z.literal('started'),
                                        at: z.string(),
                                    }),
                                    z.object({
                                        kind: z.literal('done'),
                                        ok: z.boolean(),
                                    }),
                                ]),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        expect(output).toContain('data class User(val id: String)');
        expect(output).not.toContain('data class ActivityEventStarted');
        expect(output).toContain('data class Started(val at: String) : UserActivityEvent');
    });

    it('nests a variant-owned enum inside the variant, matching the Swift client', () => {
        const contract = defineConfig({
            routes: [
                {
                    getUser: {
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: Kizuna.model({
                                title: 'User',
                                schema: z.object({
                                    id: z.string(),
                                }),
                            }),
                        },
                    },
                    getSession: {
                        method: 'GET',
                        path: '/session',
                        responses: {
                            200: Kizuna.model({
                                title: 'UserSessionEvent',
                                schema: z.discriminatedUnion('kind', [
                                    z.object({
                                        kind: z.literal('login'),
                                        ipAddress: z.string(),
                                    }),
                                    z.object({
                                        kind: z.literal('logout'),
                                        reason: z.enum(['signed_out', 'session_expired']),
                                    }),
                                ]),
                            }),
                        },
                    },
                },
            ],
        }).api;
        const output = generateKotlinClient(contract, baseConfig);
        // inside the Logout variant the nested enum is already in scope
        expect(output).toContain('val reason: Reason');
        expect(output).toContain('enum class Reason');
        expect(output).not.toContain('UserSessionEventLogoutReason');
        expect(output).not.toContain('User.SessionEventLogoutReason');
    });
});

describe('Kotlin generator: streamed responses', () => {
    const contractRoutes = k.routes({
        reply: k.route({
            method: 'POST',
            path: '/reply',
            body: z.object({
                prompt: z.string(),
            }),
            responses: {
                200: {
                    stream: {
                        delta: z.object({
                            text: z.string(),
                        }),
                        done: z.object({
                            count: z.int(),
                        }),
                    },
                },
                400: z.object({
                    type: z.string(),
                    title: z.string(),
                    status: z.number(),
                    detail: z.string(),
                }),
            },
        }),
        lines: k.route({
            method: 'GET',
            path: '/lines',
            responses: {
                200: {
                    stream: z.string(),
                    contentType: 'text/plain',
                },
            },
        }),
    });

    it('emits an event type per named event and reads the body as a stream', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toContain('sealed interface Event');
        expect(output).toContain('data class Delta(val data: TestAPIClient.Reply.Delta) : Event');
        expect(output).toContain('data class Result(val body: Flow<Event>)');
        expect(output).toContain('if (httpResponse.code == 200)');
        expect(output).toContain(
            '"delta" -> TestAPIClient.Reply.Event.Delta(json.decodeFromString<TestAPIClient.Reply.Delta>(event.data))'
        );
        expect(output).toContain('fun serverSentEvents(response: Response, reconnect: Reconnection?): Flow<ServerSentEvent>');
        expect(output).toContain('import kotlinx.coroutines.flow.*');
    });

    it('reads a text stream line by line', () => {
        const output = generateKotlinClient(
            defineConfig({
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toContain('Flow<String>');
        expect(output).toContain('Kizuna.lines(httpResponse)');
    });

    it('skips a route that mixes a streamed status with another success status', () => {
        const mixed = k.routes({
            mixed: k.route({
                method: 'GET',
                path: '/mixed',
                responses: {
                    200: {
                        stream: z.string(),
                    },
                    202: z.object({
                        queued: z.boolean(),
                    }),
                },
            }),
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const output = generateKotlinClient(
            defineConfig({
                routes: [mixed],
            }).api,
            baseConfig
        );
        expect(output).not.toContain('mixed(');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('mixed'));
        warn.mockRestore();
    });
});

describe('Kotlin generator: the statuses the auth map adds', () => {
    const guardedKUser = k.identity.bearer({
        context: z.object({
            userId: z.string(),
        }),
    });
    const guardedKConfig = {
        auth: {
            identities: {
                user: guardedKUser,
            },
        },
    };

    const guardedContract = () =>
        defineConfig({
            ...guardedKConfig,
            routes: [
                {
                    getSecret: {
                        method: 'GET',
                        path: '/secret',
                        auth: 'user',
                        responses: {
                            200: z.object({
                                value: z.string(),
                            }),
                        },
                    },
                    health: {
                        method: 'GET',
                        path: '/health',
                        auth: false,
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    },
                },
            ],
        }).api;

    it('gives a guarded route the Unauthorized and Forbidden cases it never declared', () => {
        const output = generateKotlinClient(guardedContract(), baseConfig);

        expect(output).toContain('data class Unauthorized(val body: TestAPI.ProblemDetails) : Failure()');
        expect(output).toContain('data class Forbidden(val body: TestAPI.ProblemDetails) : Failure()');
        expect(output).toContain('throw TestAPIClient.GetSecret.Failure.Unauthorized');
    });

    it('leaves a public route without either', () => {
        const output = generateKotlinClient(guardedContract(), baseConfig);

        expect(output).not.toContain('TestAPIClient.Health.Failure.Unauthorized');
        expect(output).not.toContain('TestAPIClient.Health.Failure.Forbidden');
    });
});

describe('Kotlin generator: shapes the mapper used to give up on', () => {
    const Money = Kizuna.model({
        title: 'Money',
        schema: z.object({
            amount: z.number(),
        }),
    });

    const output = (schema: z.ZodType): string => {
        const contract = defineConfig({
            routes: [
                k.routes({
                    read: k.route({
                        method: 'GET',
                        path: '/thing',
                        responses: {
                            200: schema,
                        },
                    }),
                }),
            ],
        }).api;
        return generateKotlinClient(contract, baseConfig);
    };

    it('keeps a null inside a list, which an element cannot express by being optional', () => {
        expect(output(z.array(Money.nullable()))).toContain('List<TestAPI.Money?>');
    });

    it('drops an optional inside a list, where absence cannot happen', () => {
        expect(output(z.array(Money.optional()))).toContain('List<TestAPI.Money>');
    });

    it('keeps a null inside a record, so one null value decodes', () => {
        expect(output(z.record(z.string(), Money.nullable()))).toContain('Map<String, TestAPI.Money?>');
    });

    it('drops an optional inside a record, where absence cannot happen', () => {
        expect(output(z.record(z.string(), Money.optional()))).toContain('Map<String, TestAPI.Money>');
    });

    it('answers a binary body with ByteArray rather than a JSON container', () => {
        const kotlin = output(z.instanceof(Uint8Array));

        expect(kotlin).toContain('ByteArray');
        expect(kotlin).not.toContain('TestAPI.ByteArray');
        expect(kotlin).not.toContain('JsonElement');
    });

    it('hands back the bytes it received rather than parsing them as JSON', () => {
        const kotlin = output(z.instanceof(Uint8Array));

        expect(kotlin).toContain('val payload = data');
        expect(kotlin).not.toContain('json.decodeFromString<ByteArray>');
    });
});

const hiddenFixturePlugin = definePlugin({
    slug: 'status',
    setup: () => ({
        routes: {
            ping: route({
                method: 'GET',
                path: '/status/ping',
                responses: {
                    200: z.object({
                        ok: z.boolean(),
                    }),
                },
            }).handler(() => ({
                status: 200,
                body: {
                    ok: true,
                },
            })),
            internalProbe: route({
                method: 'GET',
                path: '/status/internal-probe',
                hidden: true,
                responses: {
                    200: z.object({
                        ok: z.boolean(),
                    }),
                },
            }).handler(() => ({
                status: 200,
                body: {
                    ok: true,
                },
            })),
        },
    }),
});

const hiddenFixtureContract = () =>
    defineConfig({
        routes: [
            {
                listUsers: {
                    method: 'GET',
                    path: '/users',
                    responses: {
                        200: z.array(z.string()),
                    },
                },
                healthCheck: {
                    method: 'GET',
                    path: '/health-check',
                    hidden: true,
                    responses: {
                        200: z.object({
                            ok: z.boolean(),
                        }),
                    },
                },
            },
        ],
        plugins: [hiddenFixturePlugin()],
    }).api;

describe('Kotlin generator: hidden routes and plugin routes', () => {
    it('leaves hidden routes and plugin routes out', () => {
        const output = generateKotlinClient(hiddenFixtureContract(), baseConfig);
        expect(output).toContain('listUsers');
        expect(output).not.toContain('healthCheck');
        expect(output).not.toContain('ping');
        expect(output).not.toContain('internalProbe');
    });
});

describe('Kotlin generator: brands', () => {
    const CenterId = Kizuna.brand('CenterId', z.string());
    const output = generateKotlinClient(
        defineConfig({
            routes: [
                {
                    getCenter: k.route({
                        method: 'GET',
                        path: '/centers/:centerId',
                        pathParams: z.object({
                            centerId: CenterId,
                        }),
                        responses: {
                            200: z.object({
                                id: CenterId,
                                parentId: CenterId.nullable(),
                            }),
                        },
                    }),
                },
            ],
        }).api,
        baseConfig
    );

    it('declares the brand once as a value class that prints as its value', () => {
        expect(output.match(/value class CenterId\(val value: String\)/g)).toHaveLength(1);
        expect(output).toContain('override fun toString(): String = value');
    });

    it('types a branded path param and response field as the brand', () => {
        expect(output).toContain('val centerId: TestAPI.CenterId');
        expect(output).toContain('val id: TestAPI.CenterId');
        expect(output).toContain('val parentId: TestAPI.CenterId?');
    });
});

describe('Kotlin generator: a model that holds itself', () => {
    const EventFilterSchema = Kizuna.model({
        title: 'EventFilter',
        schema: z.object({
            city: z.string().optional(),
            get or() {
                return z.array(EventFilterSchema).optional();
            },
        }),
    });

    const output = generateKotlinClient(
        defineConfig({
            routes: [
                k.routes({
                    searchEvents: k.route({
                        method: 'POST',
                        path: '/events/search',
                        summary: 'Search events',
                        tool: true,
                        body: EventFilterSchema,
                        responses: {
                            200: z.array(EventFilterSchema),
                        },
                    }),
                }),
            ],
        }).api,
        baseConfig
    );

    it('writes a data class that holds a list of itself', () => {
        expect(output).toContain('data class EventFilter(');
        expect(output).toContain('val or: List<EventFilter>? = null');
    });
});

describe('Kotlin generator: an API with no enums', () => {
    const output = generateKotlinClient(
        defineConfig({
            routes: [
                k.routes({
                    listEvents: k.route({
                        method: 'GET',
                        path: '/events',
                        query: z.object({
                            city: z.string().optional(),
                        }),
                        responses: {
                            200: z.array(z.string()),
                        },
                    }),
                }),
            ],
        }).api,
        baseConfig
    );

    it('never names KizunaQueryValue, which only an enum declares', () => {
        expect(output).not.toContain('KizunaQueryValue');
    });
});

describe('Kotlin generator: enum values that write the same constant', () => {
    const contractFor = (values: [string, ...string[]]) =>
        defineConfig({
            routes: [
                k.routes({
                    listTasks: k.route({
                        method: 'GET',
                        path: '/tasks',
                        query: z.object({
                            sort: z.array(z.enum(values)).optional(),
                        }),
                        responses: {
                            200: z.array(z.string()),
                        },
                    }),
                }),
            ],
        }).api;

    it('puts `_` in front of a value whose constant is already taken', () => {
        const output = generateKotlinClient(contractFor(['a.b', 'a-b', 'name', 'Name']), baseConfig);
        expect(output).toContain('@SerialName("a.b") A_B("a.b")');
        expect(output).toContain('@SerialName("a-b") _A_B("a-b")');
        expect(output).toContain('@SerialName("name") NAME("name")');
        expect(output).toContain('@SerialName("Name") _NAME("Name")');
    });

    it('does the same for an enum with an unknown case', () => {
        const output = generateKotlinClient(contractFor(['a.b', 'a-b']), {
            ...baseConfig,
            unknownEnumCase: true,
        });
        expect(output).toContain('data object _A_B : ');
        expect(output).toContain('"a-b" -> _A_B');
    });
});

describe('Kotlin generator: an object in a query', () => {
    const output = generateKotlinClient(
        defineConfig({
            routes: [
                k.routes({
                    listEvents: k.route({
                        method: 'GET',
                        path: '/events',
                        query: z.object({
                            limit: z.int().optional(),
                            filter: z
                                .object({
                                    city: z.string().optional(),
                                })
                                .optional(),
                        }),
                        responses: {
                            200: z.array(z.string()),
                        },
                    }),
                }),
            ],
        }).api,
        baseConfig
    );

    it('sends the object as one JSON text, and a value as before', () => {
        expect(output).toContain('urlBuilder.addQueryParameter("filter", Kizuna.encodeQueryJson(json, query.filter))');
        expect(output).toContain('for (stringValue in Kizuna.stringifyQueryValue(query.limit))');
    });

    it('encodes it with its keys sorted', () => {
        expect(output).toContain('fun sortJsonKeys(element: JsonElement): JsonElement');
    });

    it('leaves the JSON helper out of a client that never sends one', () => {
        const plain = generateKotlinClient(
            defineConfig({
                routes: [
                    k.routes({
                        listEvents: k.route({
                            method: 'GET',
                            path: '/events',
                            responses: {
                                200: z.array(z.string()),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(plain).not.toContain('encodeQueryJson');
    });
});

describe('Kotlin generator: a model whose fields are all optional', () => {
    const TextFilterSchema = Kizuna.model({
        title: 'TextFilter',
        schema: z.object({
            equals: z.string().optional(),
            contains: z.string().optional(),
        }),
    });
    const EventWhereSchema = Kizuna.model({
        title: 'EventWhere',
        schema: z.object({
            city: TextFilterSchema.optional(),
            get or() {
                return z.array(EventWhereSchema).optional();
            },
        }),
    });
    const EventSchema = Kizuna.model({
        title: 'Event',
        schema: z.object({
            id: z.string(),
            city: z.string().optional(),
        }),
    });
    const output = generateKotlinClient(
        defineConfig({
            routes: [
                k.routes({
                    listEvents: k.route({
                        method: 'GET',
                        path: '/events',
                        query: z.object({
                            where: EventWhereSchema.optional(),
                        }),
                        responses: {
                            200: z.array(EventSchema),
                        },
                    }),
                }),
            ],
        }).api,
        baseConfig
    );

    it('gets a builder that sets one field per block', () => {
        expect(output).toContain('annotation class KizunaDsl');
        expect(output).toContain('fun city(build: TextFilter.Builder.() -> Unit)');
        expect(output).toContain('fun or(build: EventWhere.ListBuilder.() -> Unit)');
        expect(output).toContain('fun build(): EventWhere = EventWhere(city = city, or = or)');
    });

    it('gets a list builder that adds one filter per block', () => {
        expect(output).toContain('items += EventWhere(city = TextFilter.Builder().apply(build).build())');
        expect(output).toContain('fun build(): List<EventWhere> = items.toList()');
    });

    it('is reached from the query scope without naming the type', () => {
        expect(output).toContain(
            'fun where(build: TestAPI.EventWhere.Builder.() -> Unit): TestAPI.EventWhere = TestAPI.EventWhere.Builder().apply(build).build()'
        );
    });

    it('leaves a model with a required field to its constructor', () => {
        expect(output).not.toContain('fun id(');
    });
});

describe('Kotlin generator: the automatic 400 for each validated part', () => {
    const outputFor = (definition: Record<string, unknown>) =>
        generateKotlinClient(
            defineConfig({
                routes: [
                    k.routes({
                        getForecast: k.route({
                            method: 'GET',
                            path: '/weather/:station',
                            responses: {
                                200: z.object({
                                    summary: z.string(),
                                }),
                            },
                            ...definition,
                        } as never),
                    }),
                ],
            }).api,
            baseConfig
        );

    it('lists it for a route that validates only its path parameters', () => {
        const output = outputFor({
            pathParams: z.object({
                station: z.enum(['bergen', 'oslo']),
            }),
        });
        expect(output).toContain('data class BadRequest(val body: TestAPIClient.ValidationError) : Failure()');
    });

    it('lists it for a route that validates only its headers', () => {
        const output = outputFor({
            headers: z.object({
                'x-request-id': z.string(),
            }),
        });
        expect(output).toContain('data class BadRequest(val body: TestAPIClient.ValidationError) : Failure()');
    });
});

describe('Kotlin generator: field types in a model', () => {
    const TaskSchema = Kizuna.model({
        title: 'Task',
        schema: z.object({
            id: z.string(),
            states: z.record(z.string(), z.enum(['open', 'closed'])),
        }),
    });
    const TaskEventSchema = Kizuna.model({
        title: 'TaskEvent',
        schema: z.discriminatedUnion('kind', [
            z.object({
                kind: z.literal('moved'),
                columns: z.record(z.string(), z.enum(['todo', 'done'])),
            }),
            z.object({
                kind: z.literal('tagged'),
                tags: z.array(
                    z.object({
                        name: z.string(),
                    })
                ),
            }),
        ]),
    });
    const AttachmentSchema = Kizuna.model({
        title: 'Attachment',
        schema: z.object({
            file: FileSchema,
            caption: z.string(),
        }),
    });
    const output = generateKotlinClient(
        defineConfig({
            routes: [
                k.routes({
                    getTask: k.route({
                        method: 'GET',
                        path: '/tasks',
                        responses: {
                            200: TaskSchema,
                        },
                    }),
                    getTaskEvent: k.route({
                        method: 'GET',
                        path: '/task-events',
                        responses: {
                            200: TaskEventSchema,
                        },
                    }),
                    uploadAttachment: k.route({
                        method: 'POST',
                        path: '/attachments',
                        contentType: 'multipart/form-data',
                        body: AttachmentSchema,
                        responses: {
                            204: z.void(),
                        },
                    }),
                }),
            ],
        }).api,
        baseConfig
    );

    it('names an enum it owns in a map by its short name', () => {
        expect(output).toContain('val states: Map<String, StatesValue>');
        expect(output).toContain('enum class StatesValue(override val wireValue: String) : KizunaQueryValue');
    });

    it('names a file by the client MultipartFile', () => {
        expect(output).toContain(['    data class Attachment(', '        val file: TestAPIClient.MultipartFile,'].join('\n'));
    });

    it('names the types a union variant owns by their short names', () => {
        expect(output).toContain('val columns: Map<String, ColumnsValue>');
        expect(output).toContain('data class Tagged(val tags: List<TagsItem>) : TaskEvent');
    });
});
