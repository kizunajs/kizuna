import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Kizuna, type ApiDefinition } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import { definePlugin, route } from 'kizunajs/plugin';
import { FileSchema } from 'kizunajs/schemas';
import { generateSwiftClient } from './generator.js';

interface Config {
    groups: typeof kGroups;
}

const k = new Kizuna<Config>();

const kGroups = k.groups({
    api: 'API',
});
const config = {
    groups: kGroups,
};

const baseConfig = {
    namespaceName: 'TestAPI',
};

describe('Swift generator: z.void()', () => {
    it('emits no body param and Void return for z.void() body and response', () => {
        const contractRoutes = k.routes({
            ping: k.route({
                method: 'POST',
                path: '/ping/:id',
                body: z.void(),
                responses: {
                    204: z.void(),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('func ping(_ params: TestAPIClient.Ping.Params) async throws(TestAPIClient.Ping.Failure)');
        // single path param → a Params struct + group-named `.params(id:)` factory, called as `.params(id: ...)`
        expect(output).toContain('public static func params(id: String) -> Self');
        expect(output).not.toContain('_ body: ');
    });
});

describe('Swift generator: z.union()', () => {
    it('resolves one-or-many union (array | single.transform) to array type', () => {
        const contractRoutes = k.routes({
            getByIds: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('ids: [String]');
        expect(output).not.toContain('AnyCodable');
    });

    it('resolves union where all branches have the same type', () => {
        const contractRoutes = k.routes({
            search: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('tag: String');
        expect(output).not.toContain('AnyCodable');
    });
});

describe('Swift generator: z.iso.datetime()', () => {
    it('maps z.iso.datetime() to Swift Date, not String', () => {
        const contractRoutes = k.routes({
            listEvents: k.route({
                method: 'GET',
                path: '/events',
                responses: {
                    200: z.object({
                        occurredAt: z.iso.datetime(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('let occurredAt: Date');
        expect(output).not.toContain('let occurredAt: String');
    });

    it('maps z.string().datetime() to Swift Date (legacy style)', () => {
        const contractRoutes = k.routes({
            listEvents: k.route({
                method: 'GET',
                path: '/events',
                responses: {
                    200: z.object({
                        occurredAt: z.string().datetime(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('let occurredAt: Date');
        expect(output).not.toContain('let occurredAt: String');
    });

    it('encodes Date with fractional-seconds ISO8601 in the generated client', () => {
        const contractRoutes = k.routes({
            createEvent: k.route({
                method: 'POST',
                path: '/events',
                body: z.object({
                    occurredAt: z.iso.datetime(),
                }),
                responses: {
                    201: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('Kizuna.makeJSONEncoder()');
    });
});

describe('Swift generator: z.pipe() and z.string().transform()', () => {
    it('resolves a string→number pipe (transform().pipe(z.number())) to Double', () => {
        const contractRoutes = k.routes({
            search: k.route({
                method: 'GET',
                path: '/search',
                query: z.object({
                    limit: z
                        .string()
                        .transform((value) => Number(value))
                        .pipe(z.number()),
                }),
                responses: {
                    200: z.object({
                        total: z.number(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('limit: Double');
        expect(output).not.toContain('AnyCodable');
    });

    it('resolves z.string().transform() to String (input type)', () => {
        const contractRoutes = k.routes({
            list: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('label: String');
        expect(output).not.toContain('AnyCodable');
    });
});

describe('Swift generator: namespace wrapper', () => {
    it('wraps all types in a public enum named after config.name', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                responses: {
                    200: Kizuna.model({ title: 'Error', schema: z.object({ id: z.string() }) }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public enum TestAPI {');
        expect(output).toContain('    public struct Error:');
        expect(output).toContain('public final class TestAPIClient: Sendable');
    });

    it('uses Swift.Error and Foundation.Data inside the namespace to avoid shadowing', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                responses: {
                    200: z.object({ id: z.string() }),
                    404: z.object({ message: z.string() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('Swift.Error');
        expect(output).toContain('Foundation.Data');
        expect(output).not.toMatch(/:\s*Error,/);
        expect(output).not.toMatch(/\(Error\)/);
    });
});

describe('Swift generator: keyword property CodingKeys', () => {
    it('emits explicit CodingKeys when a field name is a Swift keyword', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
                method: 'POST',
                path: '/users',
                body: z.object({
                    default: z.string(),
                    name: z.string(),
                }),
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let `default`: String');
        expect(output).toContain('private enum CodingKeys');
        expect(output).toContain('case `default`');
    });
});

describe('Swift generator: camelCaseProperties option', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
                getStats: k.route({
                    method: 'GET',
                    path: '/stats',
                    responses: {
                        200: z.object({
                            total_count: z.int(),
                            page_size: z.int(),
                        }),
                    },
                }),
            }),
        ],
    }).api;

    it('keeps wire names verbatim by default', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let total_count: Int');
        expect(output).not.toContain('case totalCount');
    });

    it('converts to camelCase with CodingKeys when enabled', () => {
        const output = generateSwiftClient(contract, {
            ...baseConfig,
            camelCaseProperties: true,
        });
        expect(output).toContain('public let totalCount: Int');
        expect(output).toContain('public let pageSize: Int');
        expect(output).toContain('case totalCount = "total_count"');
        expect(output).toContain('case pageSize = "page_size"');
        expect(output).not.toContain('public let total_count');
    });
});

describe('Swift generator: Void error responses', () => {
    it('emits a bare enum case and a direct throw for a Void error status', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                responses: {
                    200: z.object({ name: z.string() }),
                    401: z.void(),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('case unauthorized\n');
        expect(output).not.toContain('case unauthorized(Void)');
        expect(output).toContain('throw TestAPIClient.GetUser.Failure.unauthorized');
        expect(output).not.toContain('decoder.decode(Void.self');
    });

    it('emits a bare enum case and a payload-free return for a Void arm in a multi-status success union', () => {
        const contractRoutes = k.routes({
            getMyWork: k.route({
                method: 'GET',
                path: '/work',
                responses: {
                    200: z.object({ items: z.array(z.string()) }),
                    204: z.void(),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).not.toContain('decoder.decode(Void.self');
        expect(output).toContain('case status204');
        expect(output).not.toContain('case status204(Void)');
        expect(output).toContain('.status204');
        expect(output).not.toContain('.status204(payload)');
    });
});

describe('Swift generator: z.int() maps to Int', () => {
    it('maps z.int() to Swift Int, not Double', () => {
        const contractRoutes = k.routes({
            getStats: k.route({
                method: 'GET',
                path: '/stats',
                responses: {
                    200: z.object({
                        count: z.int(),
                        ratio: z.number(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('let count: Int');
        expect(output).toContain('let ratio: Double');
    });
});

describe('Swift generator: doc comments on auto-named types', () => {
    it('emits a /// doc comment for an auto-named struct with a description', () => {
        const contractRoutes = k.routes({
            healthCheck: k.route({
                method: 'GET',
                path: '/health',
                responses: {
                    200: z.object({ ok: z.boolean() }).meta({ description: 'Health check response' }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('/// Health check response');
    });
});

describe('Swift generator: array type qualification', () => {
    it('array response type is placed inside Result body field with correct syntax', () => {
        const contractRoutes = k.routes({
            listItems: k.route({
                method: 'GET',
                path: '/items',
                responses: {
                    200: z.array(z.object({ id: z.string() })),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // return type is always Result, the array is the body, not the return type
        expect(output).toContain('-> TestAPIClient.ListItems.Result');
        // body field uses the short operation-local name inside the enum scope
        expect(output).toContain('public let body: [ResponseItem]');
        expect(output).not.toMatch(/public let body: TestAPIClient\.\[/);
    });

    it('array response type in sub-client is placed inside Result body field with correct syntax', () => {
        const contractRoutes = k.routes({
            items: {
                list: k.route({
                    method: 'GET',
                    path: '/items',
                    responses: {
                        200: z.array(z.object({ id: z.string() })),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('-> TestAPIClient.ItemsList.Result');
        expect(output).toContain('public let body: [ResponseItem]');
        expect(output).not.toMatch(/public let body: TestAPIClient\.\[/);
    });

    it('qualifies array element types in sub-client method parameters', () => {
        const contractRoutes = k.routes({
            items: {
                bulkCreate: k.route({
                    method: 'POST',
                    path: '/items',
                    body: z.object({
                        tags: z.array(z.string()),
                    }),
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // [String] is a primitive array, no namespace needed
        expect(output).toContain('tags: [String]');
        expect(output).not.toContain('TestAPI.[String]');
    });

    it('qualifies array of user-defined types in query params', () => {
        const contractRoutes = k.routes({
            items: {
                list: k.route({
                    method: 'GET',
                    path: '/items',
                    query: z.object({
                        kinds: z.array(z.enum(['a', 'b'])),
                    }),
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // single-field query → a Query struct; the array element is the operation-local enum (short name).
        // The element type must be well-formed `[Enum]` with the bracket outside any qualifier.
        expect(output).toMatch(/public let kinds: \[[A-Za-z]/);
        expect(output).not.toMatch(/TestAPIClient\.\[/);
        expect(output).not.toMatch(/\w\[/); // no `Type[`, bracket never trails the element
    });
});

describe('Swift generator: nested sub-client routing', () => {
    it('emits a Sendable sub-client struct for a grouped router key', () => {
        const contractRoutes = k.routes({
            users: {
                getById: k.route({
                    method: 'GET',
                    path: '/users/:id',
                    responses: {
                        200: z.object({ id: z.string() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct TestAPIUsersClient: Sendable');
        expect(output).toContain('private let client: TestAPIClient');
        expect(output).toContain('public var users: TestAPIUsersClient');
    });

    it('uses the leaf method name for grouped routes, not the full joined name', () => {
        const contractRoutes = k.routes({
            users: {
                getById: k.route({
                    method: 'GET',
                    path: '/users/:id',
                    responses: {
                        200: z.object({ id: z.string() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public func getById(_ params: TestAPIClient.UsersGetById.Params)');
        expect(output).not.toContain('public func usersGetById');
    });

    it('uses the full joined name for type naming to avoid collisions across groups', () => {
        const contractRoutes = k.routes({
            users: {
                getById: k.route({
                    method: 'GET',
                    path: '/users/:id',
                    responses: {
                        200: z.object({ id: z.string() }),
                    },
                }),
            },
            posts: {
                getById: k.route({
                    method: 'GET',
                    path: '/posts/:id',
                    responses: {
                        200: z.object({ id: z.string() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('TestAPIClient.UsersGetById.Failure');
        expect(output).toContain('TestAPIClient.PostsGetById.Failure');
    });

    it('sub-client methods forward to the held client without an actor hop', () => {
        const contractRoutes = k.routes({
            health: {
                check: k.route({
                    method: 'GET',
                    path: '/health',
                    auth: false,
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
                publish: k.route({
                    method: 'POST',
                    path: '/health/publish',
                    body: z.object({ note: z.string() }),
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // The body reads client state directly through the held reference, no local rebind, no await.
        expect(output).toContain('init(client: TestAPIClient)');
        expect(output).toContain('baseURL: client.baseURL');
        expect(output).toContain('using: client.encoder');
    });

    it('keeps flat routes directly on the client when mixed with grouped routes', () => {
        const contractRoutes = k.routes({
            ping: k.route({
                method: 'GET',
                path: '/ping',
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
            health: {
                check: k.route({
                    method: 'GET',
                    path: '/health',
                    auth: false,
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
            },
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // flat route still on actor
        expect(output).toContain('public func ping()');
        // grouped route on sub-client struct
        expect(output).toContain('public struct TestAPIHealthClient: Sendable');
        expect(output).toContain('public func check()');
    });
});

describe('Swift generator: responseHeaders', () => {
    it('emits a Result wrapper struct and changes the return type when response headers are declared', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Result: Sendable');
        expect(output).toContain('public let body:');
        expect(output).toContain('public let headers: Headers');
        expect(output).toContain('public struct Headers: Sendable');
        expect(output).toContain('public let xRequestId: String?');
        expect(output).toContain('-> TestAPIClient.GetUser.Result');
        expect(output).not.toContain('-> TestAPIClient.GetUser200');
    });

    it('reads the header from HTTPURLResponse and passes it to the Result init', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('let (data, statusCode, httpResponse) = try await Kizuna.send(&request');
        expect(output).toContain(
            'let xRequestId = try Kizuna.header(String.self, named: "x-request-id", isString: true, in: httpResponse, using: decoder, data: data, failure: TestAPIClient.GetUser.Failure.self)'
        );
        expect(output).toContain('return TestAPIClient.GetUser.Result(body: body, headers: .init(xRequestId: xRequestId))');
    });

    it('reads a required header and a number header as their declared types', () => {
        const contractRoutes = k.routes({
            searchUsers: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let xRequestId: String');
        expect(output).toContain('public let xTotalCount: Int');
        expect(output).toContain(
            'let xRequestId = try Kizuna.requiredHeader(String.self, named: "x-request-id", isString: true, in: httpResponse, using: decoder, data: data, failure: TestAPIClient.SearchUsers.Failure.self)'
        );
        expect(output).toContain(
            'let xTotalCount = try Kizuna.requiredHeader(Int.self, named: "x-total-count", isString: false, in: httpResponse, using: decoder, data: data, failure: TestAPIClient.SearchUsers.Failure.self)'
        );
    });

    it('passes nil for a header a status leaves out', () => {
        const contractRoutes = k.routes({
            createTask: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let xRequestId: String?');
        expect(output).toContain('public let location: String?');
        expect(output).toContain('headers: .init(xRequestId: xRequestId, location: nil)');
        expect(output).toContain('headers: .init(xRequestId: nil, location: location)');
    });

    it('routes without responseHeaders emit Result with body only: no headers property', () => {
        const contractRoutes = k.routes({
            ping: k.route({
                method: 'GET',
                path: '/ping',
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Result: Sendable');
        expect(output).toContain('public let body:');
        expect(output).not.toContain('public let headers: Headers');
        // this method discards the response object, it binds `_`, not a local `httpResponse`
        expect(output).toContain('let (data, statusCode, _) = try await Kizuna.send(&request');
        expect(output).toContain('return TestAPIClient.Ping.Result(body: body)');
    });
});

describe('Swift generator: owned type nesting', () => {
    it('nests a string enum inside its owning struct and removes it from top level', () => {
        const contractRoutes = k.routes({
            getVideo: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Video');
        expect(output).toContain('public enum Status: String, Codable, Sendable');
        expect(output).toContain('let status: Status');
        expect(output).not.toContain('public enum VideoStatus');
    });

    it('emits a named enum model once and shares it between parents', () => {
        const BaseUnitSchema = Kizuna.model({
            title: 'BaseUnit',
            schema: z.enum(['g', 'ml']),
        });
        const contractRoutes = k.routes({
            getFood: k.route({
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
            }),
            getFoodEntry: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output.match(/public enum BaseUnit: String, Codable, Sendable/g)).toHaveLength(1);
        expect(output).not.toContain('FoodBaseUnit');
        expect(output).not.toContain('FoodEntryBaseUnit');
        expect(output).toContain('public let baseUnit: BaseUnit');
    });

    it('types a described model field as the model, with its own description', () => {
        const ArticleStatusSchema = Kizuna.model({
            title: 'ArticleStatus',
            schema: z.enum(['draft', 'published']),
        });
        const contractRoutes = k.routes({
            getArticle: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output.match(/enum \w*Status\b/g)).toEqual(['enum ArticleStatus']);
        expect(output).toContain('/// Set by the editor\n        public let status: ArticleStatus');
        expect(output).toContain('public var previousStatus: ArticleStatus');
        expect(output).toContain('public let scheduledStatus: ArticleStatus?');
    });

    it('declares a model reached only through a described copy with its own description', () => {
        const AuthorSchema = Kizuna.model({
            title: 'Author',
            description: 'The person who wrote an article',
            schema: z.object({
                name: z.string(),
            }),
        });
        const contractRoutes = k.routes({
            getArticle: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('/// The person who wrote an article\n    public struct Author: Codable');
        expect(output).toContain('/// Shown in the byline\n        public let writer: Author');
        expect(output).not.toContain('struct Writer');
    });

    it('keeps a named enum model at top level when its title starts with the parent struct name', () => {
        const FoodSourceSchema = Kizuna.model({
            title: 'FoodSource',
            schema: z.enum(['manual', 'barcode']),
        });
        const contractRoutes = k.routes({
            getFood: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public enum FoodSource: String, Codable, Sendable');
        expect(output).toContain('public let source: FoodSource');
        expect(output).not.toContain('public enum Source:');
    });

    it('sanitizes enum values that are not valid Swift identifiers into camelCase case names', () => {
        const contractRoutes = k.routes({
            getFile: k.route({
                method: 'GET',
                path: '/files/:id',
                responses: {
                    200: Kizuna.model({
                        title: 'StoredFile',
                        schema: z.object({
                            id: z.string(),
                            contentType: z.enum(['image/jpeg', 'text-plain', 'video.mp4', '3d-model']),
                        }),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // sanitized case name, original value preserved as the rawValue
        expect(output).toContain('case imageJpeg = "image/jpeg"');
        expect(output).toContain('case textPlain = "text-plain"');
        expect(output).toContain('case videoMp4 = "video.mp4"');
        // leading digit gets an underscore prefix
        expect(output).toContain('case _3dModel = "3d-model"');
        // no unsanitized identifier leaks through
        expect(output).not.toContain('case image/jpeg');
        expect(output).not.toContain('case 3d');
    });

    it('leaves enum values that are already valid Swift identifiers untouched, including snake_case', () => {
        const contractRoutes = k.routes({
            getOrder: k.route({
                method: 'GET',
                path: '/orders/:id',
                responses: {
                    200: Kizuna.model({
                        title: 'Order',
                        schema: z.object({
                            id: z.string(),
                            status: z.enum(['in_progress', 'awaiting_payment', 'done']),
                        }),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // snake_case values are valid Swift identifiers, kept verbatim, NOT camelCased
        expect(output).toContain('case in_progress = "in_progress"');
        expect(output).toContain('case awaiting_payment = "awaiting_payment"');
        expect(output).toContain('case done = "done"');
        expect(output).not.toContain('case inProgress');
        expect(output).not.toContain('case awaitingPayment');
    });

    it('nests an inline object inside its parent struct', () => {
        const contractRoutes = k.routes({
            getPage: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Page');
        expect(output).toContain('public struct Images');
        expect(output).toContain('let images: Images');
        expect(output).not.toContain('public struct PageImages');
    });

    it('does not nest an inline object that has its own meta.id', () => {
        const Image = Kizuna.model({
            title: 'Image',
            schema: z.object({
                url: z.string(),
                width: z.number().int(),
            }),
        });
        const contractRoutes = k.routes({
            getPage: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Page');
        expect(output).toContain('public struct Image');
        expect(output).toContain('let image: Image');
        // Image is top-level, not nested inside Page
        const pageBlock = output.slice(output.indexOf('public struct Page'));
        const imageStructInPage = pageBlock.indexOf('public struct Image');
        const pageBlockEnd = pageBlock.indexOf('\n    }');
        expect(imageStructInPage === -1 || imageStructInPage > pageBlockEnd).toBe(true);
    });

    it('handles deeply nested inline objects', () => {
        const contractRoutes = k.routes({
            getPage: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).not.toContain('public struct PageSettings');
        expect(output).not.toContain('public struct PageSettingsTheme');
        expect(output).toContain('public struct Settings');
        expect(output).toContain('public struct Theme');
    });

    it('keeps sibling anonymous objects apart when one field name is a prefix of another (identical shapes)', () => {
        const contractRoutes = k.routes({
            getOrderItem: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // `ImagesItem` must nest under the parent, not get claimed by `Image` as `sItem`
        expect(output).toContain('public struct Image');
        expect(output).toContain('public struct ImagesItem');
        expect(output).toContain('let images: [ImagesItem]?');
        expect(output).not.toContain('struct sItem');
        expect(output).not.toContain('FittingProductOrderItemImagesItem');
    });
});

describe('Swift generator: retry', () => {
    it('takes a RetryPolicy and hands it to every request', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        getUser: k.route({
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({
                                    id: z.string(),
                                }),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('public struct RetryPolicy: Sendable');
        expect(output).toContain('timeout: TimeInterval = 30, retry: RetryPolicy? = nil');
        expect(output).toContain('Kizuna.send(&request, session: session, retry: retry,');
        expect(output).toContain('let idempotent = ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"].contains(request.httpMethod ?? "GET")');
    });
});

describe('Swift generator: nullable', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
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
            }),
        ],
    }).api;

    it('maps a nullable field to an optional with no default, since its key is required', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let appVersion: String?');
        expect(output).toContain('appVersion: String?,');
        expect(output).not.toContain('appVersion: String? = nil');
    });

    it('maps a nullish field to an optional that defaults to nil and is left out', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public let releaseNotes: String?');
        expect(output).toContain('releaseNotes: String? = nil');
        expect(output).not.toContain('Nullish');
    });

    it('sends a nullable field that holds nil as null', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public func encode(to encoder: Encoder) throws');
        expect(output).toContain('try container.encode(id, forKey: .id)');
        expect(output).toContain('try container.encode(appVersion, forKey: .appVersion)');
        expect(output).toContain('try container.encodeIfPresent(releaseNotes, forKey: .releaseNotes)');
    });

    it('maps a nullish query field to an optional, since a query string has no null', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        listUsers: k.route({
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
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('public let cursor: String?');
        expect(output).not.toContain('Nullish');
    });

    it('keeps synthesized encoding when no field is required and nullable', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        getUser: k.route({
                            method: 'GET',
                            path: '/users/:id',
                            responses: {
                                200: z.object({
                                    id: z.string(),
                                    email: z.string().optional(),
                                }),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('public let email: String?');
        expect(output).not.toContain('encoder.container(keyedBy: CodingKeys.self)');
    });

    it('leaves a nil form field out', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        uploadAvatar: k.route({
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
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('multipart.appendFile(name: "file", file: body.file)');
        expect(output).toContain('if let value = body.caption {');
        expect(output).toContain('multipart.appendField(name: "caption", value: value)');
    });

    it('sends each item of a form list as a part of its own', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        addPhotos: k.route({
                            method: 'POST',
                            path: '/photos',
                            contentType: 'multipart/form-data',
                            body: z.object({
                                tags: z.array(z.string()),
                                photos: z.array(FileSchema),
                                drafts: z.array(FileSchema).optional(),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('multipart.appendField(name: "tags", value: body.tags)');
        expect(output).toContain('for text in Kizuna.stringifyQueryValue(value) {');
        expect(output).toContain('for file in body.photos {');
        expect(output).toContain('multipart.appendFile(name: "photos", file: file)');
        expect(output).toContain('for file in value {');
        expect(output).toContain('multipart.appendFile(name: "drafts", file: file)');
    });

    it('leaves Codable off a body whose only files are in a list', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        addPhotos: k.route({
                            method: 'POST',
                            path: '/photos',
                            contentType: 'multipart/form-data',
                            body: z.object({
                                photos: z.array(FileSchema),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('public struct Input: Sendable, Equatable {');
    });

    it('sends a urlencoded body as a form', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        addComment: k.route({
                            method: 'POST',
                            path: '/comments',
                            contentType: 'application/x-www-form-urlencoded',
                            body: z.object({
                                text: z.string(),
                                tags: z.array(z.string()),
                                rating: z.int().optional(),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('form += Kizuna.queryItems(name: "text", value: body.text)');
        expect(output).toContain('form += Kizuna.queryItems(name: "tags", value: body.tags)');
        expect(output).toContain('form += Kizuna.queryItems(name: "rating", value: body.rating)');
        expect(output).toContain('request.httpBody = Kizuna.encodeForm(form)');
        expect(output).toContain('request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")');
        expect(output).not.toContain('Kizuna.encodeBody(&request');
    });
});

describe('Swift generator: @available(*, deprecated)', () => {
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
        ...config,
        routes: [deprecationRoutes],
    }).api;

    const generate = (routes: ApiDefinition['routes']): string => generateSwiftClient({ routes } as ApiDefinition, baseConfig);

    it('emits @available(*, deprecated) on a deprecated route method', () => {
        const output = generate({ getUserById: deprecatedContract.routes.getUserById });
        expect(output).toContain('@available(*, deprecated)');
        expect(output).toContain('func getUserById');
    });

    it('does not include message: on a bare @deprecated route', () => {
        const output = generate({ getUserById: deprecatedContract.routes.getUserById });
        expect(output).not.toContain('@available(*, deprecated, message:');
    });

    it('emits @available(*, deprecated, message:) on a deprecated route with a message', () => {
        const output = generate({ oldRoute: deprecatedContract.routes.oldRoute });
        expect(output).toContain('@available(*, deprecated, message: "use newRoute instead")');
        expect(output).toContain('func oldRoute');
    });

    it('emits the object form message on a route with a deprecation date and sunset', () => {
        const output = generate({ sunsetRoute: deprecatedContract.routes.sunsetRoute });
        expect(output).toContain('@available(*, deprecated, message: "use newRoute instead")');
        expect(output).toContain('func sunsetRoute');
    });

    it('emits @available(*, deprecated) on a deprecated field in a response struct', () => {
        const output = generate({ getUser: deprecatedContract.routes.getUser });
        expect(output).toContain('@available(*, deprecated)');
        expect(output).toContain('public var email: String { _email }');
    });

    it('does not include message: on a bare @deprecated field', () => {
        const output = generate({ getUser: deprecatedContract.routes.getUser });
        expect(output).not.toContain('@available(*, deprecated, message:');
    });

    it('emits @available(*, deprecated, message:) on a deprecated field with a message', () => {
        const output = generate({ getUserByIdV2: deprecatedContract.routes.getUserByIdV2 });
        expect(output).toContain('@available(*, deprecated, message: "use email_address instead")');
        expect(output).toContain('public var email: String { _email }');
    });

    it('stores a deprecated field in private storage and keeps the memberwise init parameter name', () => {
        const output = generate({ getUser: deprecatedContract.routes.getUser });
        expect(output).toContain('private let _email: String');
        expect(output).toContain('self._email = email');
        expect(output).not.toContain('self.email = email');
        expect(output).not.toContain('public let email: String');
    });

    it('maps deprecated-field storage back to the wire name in CodingKeys', () => {
        const output = generate({ getUser: deprecatedContract.routes.getUser });
        expect(output).toContain('case _email = "email"');
    });
});

describe('Swift generator: HEAD method', () => {
    it('generates Void return type and no body decoding regardless of the response schema', () => {
        const contractRoutes = k.routes({
            checkUser: k.route({
                method: 'HEAD',
                path: '/users/:id',
                responses: {
                    200: z.object({
                        id: z.string(),
                        name: z.string(),
                    }),
                    404: z.void(),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('func checkUser(_ params: TestAPIClient.CheckUser.Params) async throws(TestAPIClient.CheckUser.Failure)');
        expect(output).not.toContain('Kizuna.decode(');
        expect(output).not.toContain('Result(body:');
    });

    it('generates OPTIONS method with normal body decoding', () => {
        const contractRoutes = k.routes({
            describeUsers: k.route({
                method: 'OPTIONS',
                path: '/users',
                responses: {
                    200: z.object({
                        allow: z.string(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('func describeUsers() async throws(TestAPIClient.DescribeUsers.Failure)');
        expect(output).toContain('Kizuna.decode(');
    });
});

describe('Swift generator: automatic validation error', () => {
    it('adds badRequest case for route with body', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('case badRequest(TestAPIClient.ValidationError)');
        expect(output).toContain('struct ValidationError');
        expect(output).toContain('struct ValidationIssue');
    });

    it('does not add validation case for a route that validates nothing', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                responses: {
                    200: z.object({
                        id: z.string(),
                    }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).not.toContain('ValidationError');
        expect(output).not.toContain('ValidationIssue');
    });

    it('uses validationError case when route also declares 400', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('case badRequest(Response400)');
        expect(output).toContain('case validationError(TestAPIClient.ValidationError)');
    });

    it('groups duplicate status codes into a single switch case', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        const matches = output.match(/case 400:/g);
        expect(matches).toHaveLength(1);
    });

    it('tries each candidate type in a grouped case and throws the typed Failure without swallowing it', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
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
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // The body POST adds an automatic validation 400, so 400 is a grouped case with
        // multiple candidate types. Each is a `Kizuna.firstError` attempt: the first `try?`
        // that decodes wins and its typed Failure is returned, never swallowed.
        expect(output).toContain('throw Kizuna.firstError(statusCode: statusCode, data: data, [');
        expect(output).toContain(
            '{ (try? decoder.decode(TestAPIClient.CreateUser.Response400.self, from: data)).map(TestAPIClient.CreateUser.Failure.badRequest) },'
        );
        expect(output).not.toContain('catch let error as TestAPIClient.CreateUser.Failure');
        expect(output).not.toContain('} catch {}');
    });
});

describe('Swift generator: grouped request components (params/body/query/headers)', () => {
    it('emits each group as a distinct positional parameter with a group-named leading-dot factory', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                headers: z.object({ 'x-request-id': z.string() }),
                responses: {
                    200: z.object({ id: z.string() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // distinct positional params (compile-checked required) → call site `.params(id: …), .headers(xRequestId: …)`
        expect(output).toContain('func getUser(_ params: TestAPIClient.GetUser.Params, _ headers: TestAPIClient.GetUser.Headers)');
        // each group has a leading-dot factory named after the group, no `.init` at the call site
        expect(output).toContain('public static func params(id: String) -> Self');
        expect(output).toContain('public static func headers(xRequestId: String) -> Self');
    });

    it('emits a multi-field group factory taking all fields', () => {
        const contractRoutes = k.routes({
            search: k.route({
                method: 'GET',
                path: '/search',
                query: z.object({ q: z.string(), limit: z.int() }),
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // required query (has required fields) → non-defaulted positional param
        expect(output).toContain('func search(_ query: TestAPIClient.Search.Query)');
        expect(output).toContain('public struct Query: Sendable');
        expect(output).toContain('public let q: String');
        expect(output).toContain('public let limit: Int');
        expect(output).toContain('public static func query(');
    });

    it('defaults an all-optional group to .query() so it can be omitted at the call site', () => {
        const contractRoutes = k.routes({
            list: k.route({
                method: 'GET',
                path: '/items',
                query: z.object({ page: z.int().optional(), limit: z.int().optional() }),
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('_ query: TestAPIClient.List.Query = .query()');
    });

    it('wraps an object body in a Body group with a .body(...) factory building the Codable payload', () => {
        const contractRoutes = k.routes({
            createUser: k.route({
                method: 'POST',
                path: '/users',
                body: Kizuna.model({ title: 'CreateUserInput', schema: z.object({ name: z.string(), email: z.string().optional() }) }),
                responses: {
                    201: z.object({ id: z.string() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // body is a Body group; the factory builds the Codable payload, encoded via body.payload
        expect(output).toContain('func createUser(_ body: TestAPIClient.CreateUser.Body)');
        expect(output).toContain('public static func body(');
        expect(output).toContain('try Kizuna.encodeBody(&request, value: body.payload, using: encoder');
    });

    it('emits a leading-dot static factory per discriminated-union variant (no .init at call site)', () => {
        const contractRoutes = k.routes({
            notify: k.route({
                method: 'POST',
                path: '/notify',
                body: z.discriminatedUnion('channel', [
                    Kizuna.model({
                        title: 'EmailEvent',
                        schema: z.object({ channel: z.literal('email'), to: z.string(), subject: z.string() }),
                    }),
                    Kizuna.model({ title: 'SmsEvent', schema: z.object({ channel: z.literal('sms'), phone: z.string() }) }),
                ]),
                responses: {
                    202: z.object({ accepted: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // call site: `body: .email(to:, subject:)`, the discriminator literal is injected inside the factory
        expect(output).toContain('public static func email(to: String, subject: String) ->');
        expect(output).toContain('public static func sms(phone: String) ->');
        expect(output).toContain('channel: "email"');
    });

    it('emits union members as top-level structs so direct field references resolve', () => {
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
            ...config,
            routes: [
                k.routes({
                    getMessage: k.route({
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
                    }),
                }),
            ],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // Members are top-level structs; the enum cases wrap them by title.
        expect(output).toContain('public enum Attachment');
        expect(output).toContain('public struct ImageAttachment');
        expect(output).toContain('public struct VideoAttachment');
        expect(output).toContain('case image(ImageAttachment)');
        expect(output).toContain('case video(VideoAttachment)');
        // A member used directly as a field must reference the emitted member type.
        expect(output).toContain('public let images: [ImageAttachment]');
        // The member's inline enum nests under it, referenced by the same name.
        expect(output).toContain('public enum EncodingStatus');
        expect(output).toContain('public let encodingStatus: EncodingStatus');
        expect(output).not.toContain('VideoAttachmentEncodingStatus');
    });
});

describe('Swift generator: positional request groups (required-first, single signature)', () => {
    it('emits one signature with groups in required-first order', () => {
        const contractRoutes = k.routes({
            getUser: k.route({
                method: 'GET',
                path: '/users/:id',
                headers: z.object({ 'x-request-id': z.string() }),
                responses: {
                    200: z.object({ id: z.string() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // exactly one signature, groups must be passed in declared order
        const signatureCount = output.split('func getUser(').length - 1;
        expect(signatureCount).toBe(1);
        expect(output).toContain('func getUser(_ params: TestAPIClient.GetUser.Params, _ headers: TestAPIClient.GetUser.Headers)');
    });

    it('orders required groups before optional ones so optional groups keep trailing defaults', () => {
        const contractRoutes = k.routes({
            list: k.route({
                method: 'GET',
                path: '/users/:id',
                query: z.object({ page: z.int().optional() }),
                responses: {
                    200: z.object({ ok: z.boolean() }),
                },
            }),
        });

        const contract = defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        // required params first, optional query trailing with a default so it may be omitted
        expect(output).toContain('func list(_ params: TestAPIClient.List.Params, _ query: TestAPIClient.List.Query = .query())');
        const signatureCount = output.split('func list(').length - 1;
        expect(signatureCount).toBe(1);
    });
});

describe('Swift generator: request context', () => {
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

    it('emits a RequestContext struct and a required init parameter', () => {
        const output = generateSwiftClient(ctxContract, baseConfig);
        expect(output).toContain('public struct RequestContext: Sendable, Equatable');
        expect(output).toContain('requestContext: RequestContext,');
        expect(output).toContain('self.requestContextHeaders = requestContext.headerFields');
        expect(output).toContain('for (name, value) in client.requestContextHeaders { request.setValue(value, forHTTPHeaderField: name) }');
        expect(output).toContain('fields["x-tenant"] = xTenant');
        expect(output).toContain('if let xSessionId { fields["x-session-id"] = xSessionId }');
    });

    it('emits nothing when the contract declares no request context headers', () => {
        const plainContract = defineConfig({
            ...config,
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
        const output = generateSwiftClient(plainContract, baseConfig);
        expect(output).not.toContain('RequestContext');
        expect(output).not.toContain('requestContextHeaders');
    });
});

describe('Swift generator: Sendable client', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
                ping: k.route({
                    method: 'GET',
                    path: '/ping',
                    responses: {
                        200: z.object({ ok: z.boolean() }),
                    },
                }),
            }),
        ],
    }).api;

    it('emits a Sendable final class with immutable middleware storage', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public final class TestAPIClient: Sendable');
        expect(output).toContain('public let requestMiddleware: (@Sendable (inout URLRequest) async throws -> Void)?');
        expect(output).toContain('public let responseMiddleware: (@Sendable (URLRequest, Foundation.Data, URLResponse) async -> Void)?');
    });
});

describe('Swift generator: date handling', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
                events: k.route({
                    method: 'GET',
                    path: '/events',
                    query: z.object({ since: z.iso.datetime() }),
                    responses: {
                        200: z.object({ at: z.iso.datetime() }),
                    },
                }),
            }),
        ],
    }).api;

    it('uses Date.ISO8601FormatStyle for encoding and decoding', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('Date(raw, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))');
        expect(output).toContain('date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))');
    });

    it('encodes query-param dates through the same fractional-seconds helper as body dates', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('case let date as Date:');
        expect(output).toContain('return [encodeDate(date)]');
    });
});

describe('Swift generator: JSONValue', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
                webhook: k.route({
                    method: 'POST',
                    path: '/webhook',
                    body: z.any(),
                    responses: {
                        200: z.object({ received: z.boolean() }),
                    },
                }),
            }),
        ],
    }).api;

    it('emits a natively-Codable JSONValue enum for unknown payloads', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public enum JSONValue: Codable, Sendable, Equatable');
        expect(output).toContain('case object([String: JSONValue])');
        expect(output).toContain('case array([JSONValue])');
    });
});

describe('Swift generator: failure surface', () => {
    const contract = defineConfig({
        ...config,
        routes: [
            k.routes({
                getUser: k.route({
                    method: 'GET',
                    path: '/users/:id',
                    responses: {
                        200: z.object({ id: z.string() }),
                    },
                }),
            }),
        ],
    }).api;

    it('emits public failure protocols so apps can handle the shared cases generically', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public protocol KizunaFailure: Swift.Error');
        expect(output).toContain('public protocol KizunaDecodableFailure: KizunaFailure');
    });

    it('represents URL and response construction failures with dedicated cases', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('case invalidRequest');
        expect(output).toContain('case invalidResponse');
        expect(output).toContain('guard let url = components.url else { throw Failure.invalidRequest }');
        expect(output).toContain('guard let httpResponse = response as? HTTPURLResponse else { throw Failure.invalidResponse }');
    });

    it('maps the URLSession form of cancellation to .cancelled, not .requestFailed', () => {
        const output = generateSwiftClient(contract, baseConfig);
        // URLSession reports a cancelled task as URLError(.cancelled), never CancellationError, so
        // catching only the latter leaves every real cancellation looking like a request failure.
        const catches = output.match(/catch let error as URLError where error\.code == \.cancelled \{ throw Failure\.cancelled \}/g);
        expect(catches).toHaveLength(2);
        expect(output).toContain('catch is CancellationError { throw Failure.cancelled }');
    });

    it('exposes isCancelled on the protocol and every failure enum so a generic catch can test it', () => {
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('var isCancelled: Bool { get }');
        expect(output).toContain('public var isCancelled: Bool {');
        expect(output).toContain('if case .cancelled = self { return true }');
    });
});

describe('Swift generator: Result init', () => {
    it('emits a public init(body:) so consumers can construct results for tests and mocks', () => {
        const contract = defineConfig({
            ...config,
            routes: [
                k.routes({
                    getUser: k.route({
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({ id: z.string() }),
                        },
                    }),
                }),
            ],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toContain('public struct Result: Sendable');
        expect(output).toMatch(/public init\(body: [^)]+\) \{\s*\n\s*self\.body = body/);
    });

    it('includes headers in the public init when the route returns response headers', () => {
        const contract = defineConfig({
            ...config,
            routes: [
                k.routes({
                    getUser: k.route({
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: {
                                body: z.object({ id: z.string() }),
                                headers: z.object({ 'x-request-id': z.string().optional() }),
                            },
                        },
                    }),
                }),
            ],
        }).api;
        const output = generateSwiftClient(contract, baseConfig);
        expect(output).toMatch(/public init\(body: [^,]+, headers: Headers\) \{/);
    });
});

describe('Swift generator: unknownEnumCase', () => {
    const tolerantConfig = {
        namespaceName: 'TestAPI',
        unknownEnumCase: true,
    };

    const enumContract = (values: [string, ...string[]]): ApiDefinition => {
        const contractRoutes = k.routes({
            getOrder: k.route({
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
            }),
        });
        return defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
    };

    it('emits a strict String-backed enum by default', () => {
        const output = generateSwiftClient(enumContract(['encoding', 'encoded', 'failed']), baseConfig);
        expect(output).toContain('public enum Status: String, Codable, Sendable');
        expect(output).not.toContain('case unknown(String)');
    });

    it('emits a RawRepresentable enum with an unknown(String) fallback when enabled', () => {
        const output = generateSwiftClient(enumContract(['encoding', 'encoded', 'failed']), tolerantConfig);
        expect(output).toContain('public enum Status: RawRepresentable, Codable, Sendable, Hashable');
        expect(output).toContain('case unknown(String)');
        expect(output).toContain('default: self = .unknown(rawValue)');
        expect(output).toContain('case let .unknown(value): return value');
    });

    it('renames the fallback case to avoid colliding with a wire value named "unknown"', () => {
        const output = generateSwiftClient(enumContract(['known', 'unknown']), tolerantConfig);
        expect(output).toContain('case _unknown(String)');
        expect(output).toContain('default: self = ._unknown(rawValue)');
    });

    const activityContract = (): ApiDefinition => {
        const Activity = Kizuna.model({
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
        });
        const contractRoutes = k.routes({
            listActivity: k.route({
                method: 'GET',
                path: '/activity',
                responses: {
                    200: z.array(Activity),
                },
            }),
        });
        return defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
    };

    it('throws on an unknown union variant by default', () => {
        const output = generateSwiftClient(activityContract(), baseConfig);
        expect(output).not.toMatch(/case unknown\(String\)/);
        expect(output).toContain('Unknown discriminator');
        expect(output).toContain('public var id: String {');
    });

    it('decodes an unknown union variant as unknown(String) when enabled, and refuses to encode it', () => {
        const output = generateSwiftClient(activityContract(), tolerantConfig);
        expect(output).toContain('case unknown(String)');
        expect(output).toContain('    self = .unknown(kind)');
        expect(output).not.toContain('Unknown discriminator');
        expect(output).toContain('case .unknown(let kind):');
        expect(output).toContain('throw EncodingError.invalidValue');
    });

    it('reads the discriminator of an unknown variant, and other shared fields as optional', () => {
        const output = generateSwiftClient(activityContract(), tolerantConfig);
        expect(output).toContain('public var kind: String {');
        expect(output).toContain('case .unknown(let value): return value');
        expect(output).toContain('public var id: String? {');
        expect(output).toContain('case .unknown: return nil');
    });

    it('gives an extensible model the unknown case without the flag, and leaves the rest strict', () => {
        const OrderStatus = Kizuna.model({
            title: 'OrderStatus',
            schema: z.enum(['open', 'shipped']),
            extensible: true,
        });
        const Priority = Kizuna.model({
            title: 'Priority',
            schema: z.enum(['low', 'high']),
        });
        const contractRoutes = k.routes({
            getOrder: k.route({
                method: 'GET',
                path: '/orders/:id',
                responses: {
                    200: z.object({
                        status: OrderStatus,
                        priority: Priority,
                    }),
                },
            }),
        });
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toContain('public enum OrderStatus: RawRepresentable, Codable, Sendable, Hashable');
        expect(output).toContain('public enum Priority: String, Codable, Sendable');
    });
});

describe('Swift generator: union variants nest under their union', () => {
    const collidingContract = (): ApiDefinition => {
        const contractRoutes = k.routes({
            getUser: k.route({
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
            }),
            getActivity: k.route({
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
            }),
        });
        return defineConfig({
            ...config,
            routes: [contractRoutes],
        }).api;
    };

    it('nests variant payloads under the union, not the name-prefixed User struct', () => {
        const output = generateSwiftClient(collidingContract(), baseConfig);
        expect(output).toContain('public struct Started: Codable, Sendable, Equatable');
        // inside the enum the nested payload is already in scope, so no self-qualification
        expect(output).toContain('case started(Started)');
        expect(output).toContain('case done(Done)');
        expect(output).toContain('try single.decode(Started.self)');
        // the old prefix guess handed these to User, which does not own them
        expect(output).not.toContain('User.ActivityEventStarted');
        expect(output).not.toContain('case started(UserActivityEventStarted)');
    });

    it('still emits the per-variant factories when the payload is nested', () => {
        const output = generateSwiftClient(collidingContract(), baseConfig);
        expect(output).toContain('public static func started(at: String) -> UserActivityEvent');
        expect(output).toContain('.started(Started(kind: "started", at: at))');
    });
});

describe('Swift generator: streamed responses', () => {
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
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toContain('public enum Event: Sendable, Equatable');
        expect(output).toContain('case delta(Delta)');
        expect(output).toContain('public let body: AsyncThrowingStream<Event, Swift.Error>');
        expect(output).toContain('try await Kizuna.open(&request');
        expect(output).toContain(
            'case "delta": return .delta(try decoder.decode(TestAPIClient.Reply.Delta.self, from: Foundation.Data(event.data.utf8)))'
        );
        expect(output).toContain('let data = try await Kizuna.collect(bytes, failure: TestAPIClient.Reply.Failure.self)');
        expect(output).toContain('static func serverSentEvents(_ first: URLSession.AsyncBytes, reconnect: Reconnection?)');
    });

    it('runs the response middleware on a streamed response too', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toMatch(
            /Kizuna\.open\(&request, session: \S+, retry: \S+, requestMiddleware: \S+, responseMiddleware: \S*responseMiddleware,/
        );
        expect(output).toContain('if let responseMiddleware { await responseMiddleware(request, Foundation.Data(), response) }');
    });

    it('reads a text stream line by line', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
        expect(output).toContain('AsyncThrowingStream<String, Swift.Error>');
        expect(output).toContain('Kizuna.lines(bytes)');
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
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [mixed],
            }).api,
            baseConfig
        );
        expect(output).not.toContain('mixed(');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('mixed'));
        warn.mockRestore();
    });
});

describe('Swift generator: the statuses the auth map adds', () => {
    const guardedKGroups = k.groups({
        api: 'API',
    });
    const guardedKUser = k.identity.bearer({
        context: z.object({
            userId: z.string(),
        }),
    });
    const guardedKConfig = {
        groups: guardedKGroups,
        auth: {
            identities: {
                user: guardedKUser,
            },
        },
    };
    const guardedK = new Kizuna<{
        groups: typeof guardedKGroups;
        auth: {
            identities: {
                user: typeof guardedKUser;
            };
        };
    }>();

    const guardedContract = () => {
        const routes = guardedK.routes({
            getSecret: guardedK.route({
                method: 'GET',
                path: '/secret',
                auth: 'user',
                responses: {
                    200: z.object({
                        value: z.string(),
                    }),
                },
            }),
            health: guardedK.route({
                method: 'GET',
                path: '/health',
                auth: false,
                responses: {
                    200: z.object({
                        ok: z.boolean(),
                    }),
                },
            }),
        });
        return defineConfig({
            ...guardedKConfig,
            routes: [routes],
        }).api;
    };

    it('gives a guarded route the unauthorized and forbidden cases it never declared', () => {
        const output = generateSwiftClient(guardedContract(), baseConfig);

        expect(output).toContain('case unauthorized(TestAPI.ProblemDetails)');
        expect(output).toContain('case forbidden(TestAPI.ProblemDetails)');
        expect(output).toContain('throw TestAPIClient.GetSecret.Failure.unauthorized');
    });

    it('leaves a public route without either', () => {
        const output = generateSwiftClient(guardedContract(), baseConfig);

        expect(output).not.toContain('TestAPIClient.Health.Failure.unauthorized');
        expect(output).not.toContain('TestAPIClient.Health.Failure.forbidden');
    });
});

describe('Swift generator: shapes the mapper used to give up on', () => {
    const Money = Kizuna.model({
        title: 'Money',
        schema: z.object({
            amount: z.number(),
        }),
    });

    const output = (schema: z.ZodType): string => {
        const contractRoutes = k.routes({
            read: k.route({
                method: 'GET',
                path: '/thing',
                responses: {
                    200: schema,
                },
            }),
        });
        return generateSwiftClient(
            defineConfig({
                ...config,
                routes: [contractRoutes],
            }).api,
            baseConfig
        );
    };

    it('keeps a null inside an array, which an element cannot express by being optional', () => {
        expect(output(z.array(Money.nullable()))).toContain('[TestAPI.Money?]');
    });

    it('drops an optional inside an array, where absence cannot happen', () => {
        expect(output(z.array(Money.optional()))).toContain('[TestAPI.Money]');
    });

    it('resolves both sides of a dictionary, so the key stays a Swift String', () => {
        const swift = output(z.record(z.string(), Money));

        expect(swift).toContain('[String: TestAPI.Money]');
        expect(swift).not.toContain('TestAPI.String');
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

describe('Swift generator: hidden routes and plugin routes', () => {
    it('leaves hidden routes and plugin routes out', () => {
        const output = generateSwiftClient(hiddenFixtureContract(), baseConfig);
        expect(output).toContain('listUsers');
        expect(output).not.toContain('healthCheck');
        expect(output).not.toMatch(/\bping\b/);
        expect(output).not.toContain('internalProbe');
    });
});

describe('Swift generator: brands', () => {
    const CenterId = Kizuna.brand('CenterId', z.string());
    const brandedRoutes = k.routes({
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
    });
    const output = generateSwiftClient(
        defineConfig({
            ...config,
            routes: [brandedRoutes],
        }).api,
        baseConfig
    );

    it('declares the brand once as a struct wrapping its value', () => {
        expect(output.match(/public struct CenterId: RawRepresentable, Codable, Hashable, Sendable/g)).toHaveLength(1);
        expect(output).toContain('public let rawValue: String');
        expect(output).toContain('public init(_ rawValue: String)');
    });

    it('types a branded path param and response field as the brand', () => {
        expect(output).toContain('public let centerId: TestAPI.CenterId');
        expect(output).toContain('public let id: TestAPI.CenterId');
        expect(output).toContain('public let parentId: TestAPI.CenterId?');
    });

    it('rejects one brand name on two types', () => {
        const mismatched = k.routes({
            getCenter: k.route({
                method: 'GET',
                path: '/centers/:centerId',
                pathParams: z.object({
                    centerId: CenterId,
                }),
                responses: {
                    200: z.object({
                        rank: Kizuna.brand('CenterId', z.int()),
                    }),
                },
            }),
        });
        expect(() =>
            generateSwiftClient(
                defineConfig({
                    ...config,
                    routes: [mismatched],
                }).api,
                baseConfig
            )
        ).toThrow('brand "CenterId" wraps both String and Int');
    });
});

describe('Swift generator: a model that holds itself', () => {
    const EventFilterSchema = Kizuna.model({
        title: 'EventFilter',
        schema: z.object({
            city: z.string().optional(),
            get or() {
                return z.array(EventFilterSchema).optional();
            },
        }),
    });

    const output = generateSwiftClient(
        defineConfig({
            ...config,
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

    it('writes a struct that holds a list of itself', () => {
        expect(output).toContain('public struct EventFilter: Codable, Sendable, Equatable');
        expect(output).toContain('public let or: [EventFilter]?');
    });
});

describe('Swift generator: enum values that differ only in punctuation', () => {
    const contractFor = (values: [string, ...string[]]) =>
        defineConfig({
            ...config,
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

    it('puts `_` in front of a value whose name is already taken', () => {
        const output = generateSwiftClient(contractFor(['name', '-name', 'createdAt', '-createdAt']), baseConfig);
        expect(output).toContain('case name = "name"');
        expect(output).toContain('case _name = "-name"');
        expect(output).toContain('case createdAt = "createdAt"');
        expect(output).toContain('case _createdAt = "-createdAt"');
    });

    it('does the same for an enum with an unknown case', () => {
        const output = generateSwiftClient(contractFor(['name', '-name']), {
            ...baseConfig,
            unknownEnumCase: true,
        });
        expect(output).toContain('case "-name": self = ._name');
        expect(output).toContain('case ._name: return "-name"');
    });

    it('keeps the usual name for a value that clashes with nothing', () => {
        const output = generateSwiftClient(contractFor(['-name', 'createdAt']), baseConfig);
        expect(output).toContain('case name = "-name"');
    });
});

describe('Swift generator: an object in a query', () => {
    const output = generateSwiftClient(
        defineConfig({
            ...config,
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
        expect(output).toContain(
            'queryItems += try Kizuna.jsonQueryItems(name: "filter", value: query.filter, failure: TestAPIClient.ListEvents.Failure.self)'
        );
        expect(output).toContain('queryItems += Kizuna.queryItems(name: "limit", value: query.limit)');
    });

    it('encodes it with its keys sorted', () => {
        expect(output).toContain('encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]');
    });
});

describe('Swift generator: a model whose fields are all optional', () => {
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
    const output = generateSwiftClient(
        defineConfig({
            ...config,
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

    it('gets one factory per field so a leading dot reaches it', () => {
        expect(output).toContain('public static func city(_ city: TextFilter) -> Self');
        expect(output).toContain('.init(city: city)');
        expect(output).toContain('public static func or(_ or: [EventWhere]) -> Self');
        expect(output).toContain('public static func contains(_ contains: String) -> Self');
    });

    it('leaves a model with a required field to its init', () => {
        expect(output).not.toContain('public static func id(');
    });
});

describe('Swift generator: the automatic 400 for each validated part', () => {
    const outputFor = (definition: Record<string, unknown>) =>
        generateSwiftClient(
            defineConfig({
                ...config,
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
        expect(output).toContain('case badRequest(TestAPIClient.ValidationError)');
    });

    it('lists it for a route that validates only its headers', () => {
        const output = outputFor({
            headers: z.object({
                'x-request-id': z.string(),
            }),
        });
        expect(output).toContain('case badRequest(TestAPIClient.ValidationError)');
    });
});

describe('Swift generator: a model with an id is Identifiable', () => {
    const UserId = Kizuna.brand('UserId', z.string());
    const outputFor = (fields: Record<string, z.ZodType>) =>
        generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        getTask: k.route({
                            method: 'GET',
                            path: '/task',
                            responses: {
                                200: Kizuna.model({
                                    title: 'Task',
                                    schema: z.object({
                                        title: z.string(),
                                        ...fields,
                                    }),
                                }),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );

    it('conforms when the id is a string', () => {
        const output = outputFor({
            id: z.string(),
        });
        expect(output).toContain('public struct Task: Codable, Sendable, Equatable, Identifiable');
    });

    it('conforms when the id is an integer or a brand', () => {
        expect(
            outputFor({
                id: z.int(),
            })
        ).toContain('public struct Task: Codable, Sendable, Equatable, Identifiable');
        const branded = outputFor({
            id: UserId,
        });
        expect(branded).toContain('public struct Task: Codable, Sendable, Equatable, Identifiable');
        expect(branded).toContain('public let id: UserId');
    });

    it('leaves an optional or nullable id alone, since Identifiable needs one every time', () => {
        expect(
            outputFor({
                id: z.string().optional(),
            })
        ).toContain('public struct Task: Codable, Sendable, Equatable {');
        expect(
            outputFor({
                id: z.string().nullable(),
            })
        ).toContain('public struct Task: Codable, Sendable, Equatable {');
    });

    it('leaves a model without an id unchanged', () => {
        expect(outputFor({})).toContain('public struct Task: Codable, Sendable, Equatable {');
    });

    it('conforms through the computed property of a deprecated id', () => {
        const output = outputFor({
            id: z.string().meta({
                deprecated: true,
            }),
        });
        expect(output).toContain('public struct Task: Codable, Sendable, Equatable, Identifiable');
        expect(output).toContain('public var id: String {');
    });
});

describe('Swift generator: a model with an id and a file', () => {
    it('conforms to Identifiable beside Sendable and Equatable', () => {
        const output = generateSwiftClient(
            defineConfig({
                ...config,
                routes: [
                    k.routes({
                        uploadAttachment: k.route({
                            method: 'POST',
                            path: '/attachments',
                            contentType: 'multipart/form-data',
                            body: Kizuna.model({
                                title: 'Attachment',
                                schema: z.object({
                                    id: z.string(),
                                    file: FileSchema,
                                }),
                            }),
                            responses: {
                                204: z.void(),
                            },
                        }),
                    }),
                ],
            }).api,
            baseConfig
        );
        expect(output).toContain('public struct Attachment: Sendable, Equatable, Identifiable');
    });
});

describe('Swift generator: field types in a model', () => {
    const TaskSchema = Kizuna.model({
        title: 'Task',
        schema: z.object({
            id: z.string(),
            payload: z.unknown(),
            labels: z.record(z.string(), z.unknown()),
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
    const output = generateSwiftClient(
        defineConfig({
            ...config,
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

    it('names an unknown value by the client JSONValue', () => {
        expect(output).toContain('public let payload: TestAPIClient.JSONValue');
        expect(output).toContain('public let labels: [String: TestAPIClient.JSONValue]');
    });

    it('names an enum it owns in a dictionary by its short name', () => {
        expect(output).toContain('public let states: [String: StatesValue]');
        expect(output).toContain('public enum StatesValue: String, Codable, Sendable');
    });

    it('names a file by the client MultipartFile', () => {
        expect(output).toContain(
            ['    public struct Attachment: Sendable, Equatable {', '        public let file: TestAPIClient.MultipartFile'].join('\n')
        );
    });

    it('names the types a union variant owns by their short names', () => {
        expect(output).toContain('public let columns: [String: ColumnsValue]');
        expect(output).toContain('public let tags: [TagsItem]');
    });
});
