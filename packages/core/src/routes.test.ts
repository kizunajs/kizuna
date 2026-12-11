import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ROUTES_GROUP, type Routes } from './types.js';
import { Kizuna } from './kizuna.js';
import { defineConfig } from './define-config.js';
import { BinarySchema, FileSchema } from './binary.js';

interface Config {
    groups: typeof kGroups;
}

const k = new Kizuna<Config>();

const kGroups = k.groups({
    users: {
        title: 'Users',
        description: 'User management endpoints',
    },
    workspaces: {
        title: 'Workspaces',
        groups: {
            members: 'Members',
        },
    },
});

const configOf = (routes: Routes) =>
    defineConfig({
        groups: kGroups,
        routes: [routes],
    });

describe('defineConfig: body schemas', () => {
    it('throws when a route has an empty body schema', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    emptyAction: k.route({
                        method: 'POST',
                        path: '/empty',
                        body: z.object({}),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('Route "emptyAction" has an empty body schema (z.object({})). Use z.void() or omit the body field.');
    });

    it('throws when a nested route has an empty body schema', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    management: {
                        update: k.route({
                            method: 'PUT',
                            path: '/users/:id',
                            body: z.object({}),
                            responses: {
                                200: z.object({
                                    ok: z.boolean(),
                                }),
                            },
                        }),
                    },
                })
            )
        ).toThrowError('has an empty body schema');
    });

    it('accepts a route with a non-empty body schema', () => {
        expect(() =>
            configOf(
                k.routes.users({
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
                })
            )
        ).not.toThrow();
    });

    it('accepts a route with z.void() body', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    deleteUser: k.route({
                        method: 'DELETE',
                        path: '/users/:id',
                        body: z.void(),
                        responses: {
                            204: z.void(),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });

    it('accepts a route with no body', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getUser: k.route({
                        method: 'GET',
                        path: '/users/:id',
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });
});

describe('k.routes', () => {
    it('stamps the group it was declared into', () => {
        const routes = k.routes.users({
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
        expect((routes as Routes)[ROUTES_GROUP]).toBe('users');
    });

    it('stamps a nested group by its dotted path', () => {
        const routes = k.routes.workspaces.members({
            listMembers: k.route({
                method: 'GET',
                path: '/workspaces/:workspaceId/members',
                responses: {
                    200: z.string(),
                },
            }),
        });
        expect((routes as Routes)[ROUTES_GROUP]).toBe('workspaces.members');
    });

    it('marks routes in no group with an empty path', () => {
        const routes = k.routes({
            health: k.route({
                method: 'GET',
                path: '/health',
                responses: {
                    200: z.string(),
                },
            }),
        });
        expect((routes as Routes)[ROUTES_GROUP]).toBe('');
    });

    it('hands back the same accessor for the same group', () => {
        expect(k.routes.workspaces.members).toBe(k.routes.workspaces.members);
    });
});

const EventFilterSchema = Kizuna.model({
    title: 'EventFilter',
    schema: z.object({
        city: z.string().optional(),
        get or() {
            return z.array(EventFilterSchema).optional();
        },
    }),
});

const FolderSchema = Kizuna.model({
    title: 'Folder',
    schema: z.object({
        name: z.string(),
        get folders() {
            return z.record(z.string(), FolderSchema);
        },
    }),
});

const CategorySchema = z.object({
    name: z.string(),
    get subcategories() {
        return z.array(CategorySchema);
    },
});

const TaskSchema = Kizuna.model({
    title: 'Task',
    schema: z.object({
        title: z.string(),
        get parent() {
            return TaskSchema.optional();
        },
    }),
});

const CommentSchema: z.ZodType = z.lazy(() =>
    z.object({
        text: z.string(),
        replies: z.array(CommentSchema),
    })
);

const routeAnswering = (schema: z.ZodType) =>
    k.route({
        method: 'GET',
        path: '/items',
        responses: {
            200: schema,
        },
    });

describe('defineConfig: schemas that hold themselves', () => {
    it('accepts a model that holds itself in a list', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    searchEvents: k.route({
                        method: 'POST',
                        path: '/events/search',
                        body: EventFilterSchema,
                        responses: {
                            200: z.array(EventFilterSchema),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });

    it('accepts a model that holds itself in a record', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getFolder: routeAnswering(FolderSchema),
                })
            )
        ).not.toThrow();
    });

    it('throws on a schema that holds itself without a name', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listCategories: routeAnswering(CategorySchema),
                })
            )
        ).toThrowError(
            'Route "listCategories" holds a schema inside itself at "responses.200.subcategories". A client can only refer to a schema by its name, ' +
                "so wrap it in Kizuna.model({ title: 'Comment', schema: ... })."
        );
    });

    it('throws on a model that holds itself directly in a field', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getTask: routeAnswering(TaskSchema),
                })
            )
        ).toThrowError(
            'Route "getTask" holds a model directly inside itself at "responses.200.parent". A Swift struct cannot contain itself, so hold it in a list, or hold its id.'
        );
    });

    it('throws on z.lazy and shows the getter', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listComments: routeAnswering(CommentSchema),
                })
            )
        ).toThrowError(
            'Route "listComments" uses z.lazy at "responses.200", which has no type a client can name.\nMake the schema a Kizuna.model'
        );
    });
});

describe('defineConfig: z.coerce ban', () => {
    it('throws when a top-level query schema is coerced', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listItems: k.route({
                        method: 'GET',
                        path: '/items',
                        // eslint-disable-next-line @kizunajs/no-unsupported-schema -- intentional, asserts defineConfig throws on z.coerce
                        query: z.coerce.number(),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('Route "listItems" uses z.coerce at "query". z.coerce is not allowed in a kizuna route.');
    });

    it('throws and points at the nested field path that uses z.coerce', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listItems: k.route({
                        method: 'GET',
                        path: '/items',
                        query: z.object({
                            // eslint-disable-next-line @kizunajs/no-unsupported-schema -- intentional, asserts defineConfig throws on z.coerce
                            page: z.coerce.number(),
                        }),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('Route "listItems" uses z.coerce at "query.page". z.coerce is not allowed in a kizuna route.');
    });

    it('finds z.coerce hidden inside arrays, wrappers, and unions', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    createItem: k.route({
                        method: 'POST',
                        path: '/items',
                        body: z.object({
                            // eslint-disable-next-line @kizunajs/no-unsupported-schema -- intentional, asserts defineConfig throws on z.coerce
                            prices: z.array(z.coerce.number()).optional(),
                        }),
                        responses: {
                            201: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('Route "createItem" uses z.coerce at "body.prices". z.coerce is not allowed in a kizuna route.');
    });

    it('rejects z.coerce in a response schema', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getItem: k.route({
                        method: 'GET',
                        path: '/items/:id',
                        responses: {
                            200: z.object({
                                // eslint-disable-next-line @kizunajs/no-unsupported-schema -- intentional, asserts defineConfig throws on z.coerce
                                count: z.coerce.number(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('Route "getItem" uses z.coerce at "responses.200.count". z.coerce is not allowed in a kizuna route.');
    });

    it('accepts plain z.number()/z.date()/z.bigint() and z.any()/z.unknown()', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listItems: k.route({
                        method: 'GET',
                        path: '/items',
                        query: z.object({
                            page: z.number(),
                            from: z.date(),
                            cursor: z.bigint(),
                            anything: z.any(),
                            whatever: z.unknown(),
                        }),
                        responses: {
                            200: z.object({
                                ok: z.boolean(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });
});

describe('defineConfig: pathParams/path agreement', () => {
    it('throws when pathParams declares a key the path does not have', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    // @ts-expect-error intentional, asserts the mismatched key is refused
                    getPlace: k.route({
                        method: 'GET',
                        path: '/places/:plackeId',
                        // @ts-expect-error intentional, asserts the mismatched key is refused
                        pathParams: z.object({
                            placeId: z.uuid(),
                        }),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError(
            'Route "getPlace" has pathParams that do not match its path "/places/:plackeId": declared in pathParams but not in the path: placeId; in the path but not declared in pathParams: plackeId.'
        );
    });

    it('throws when the path has a placeholder pathParams omits', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    // @ts-expect-error intentional, asserts defineConfig throws on a missing key
                    getVisit: k.route({
                        method: 'GET',
                        path: '/places/:placeId/visits/:visitId',
                        // @ts-expect-error intentional, asserts defineConfig throws on a missing key
                        pathParams: z.object({
                            placeId: z.uuid(),
                        }),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).toThrowError('in the path but not declared in pathParams: visitId.');
    });

    it('throws for a mismatch on a nested route', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    management: {
                        // @ts-expect-error intentional, asserts defineConfig throws on a mismatched key
                        getPlace: k.route({
                            method: 'GET',
                            path: '/places/:placeId',
                            // @ts-expect-error intentional, asserts defineConfig throws on a mismatched key
                            pathParams: z.object({
                                place: z.uuid(),
                            }),
                            responses: {
                                200: z.object({
                                    id: z.string(),
                                }),
                            },
                        }),
                    },
                })
            )
        ).toThrowError('Route "management.getPlace" has pathParams that do not match its path "/places/:placeId"');
    });

    it('accepts pathParams whose keys match the path', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getVisit: k.route({
                        method: 'GET',
                        path: '/places/:placeId/visits/:visitId',
                        pathParams: z.object({
                            placeId: z.uuid(),
                            visitId: z.uuid(),
                        }),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });

    it('accepts a path parameter followed by a literal in the same segment', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getReport: k.route({
                        method: 'GET',
                        path: '/reports/:reportId.pdf',
                        pathParams: z.object({
                            reportId: z.uuid(),
                        }),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });

    it('accepts a route that omits pathParams entirely', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getPlace: k.route({
                        method: 'GET',
                        path: '/places/:placeId',
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });

    it('leaves a pathParams schema without a known key set alone', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    getPlace: k.route({
                        method: 'GET',
                        path: '/places/:placeId',
                        pathParams: z.record(z.string(), z.string()),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });
});

describe('defineConfig: fields a request cannot carry', () => {
    const listNotesWith = (field: z.ZodType) => () =>
        configOf(
            k.routes.users({
                listNotes: k.route({
                    method: 'GET',
                    path: '/notes',
                    query: z.object({
                        filter: field,
                    }),
                    responses: {
                        200: z.object({
                            total: z.number(),
                        }),
                    },
                }),
            })
        );

    const getNoteWith = (header: z.ZodType) => () =>
        configOf(
            k.routes.users({
                getNote: k.route({
                    method: 'GET',
                    path: '/note',
                    headers: z.object({
                        'x-workspace': header,
                    }),
                    responses: {
                        200: z.object({
                            id: z.string(),
                        }),
                    },
                }),
            })
        );

    const uploadAvatarWith = (contentType: 'multipart/form-data' | 'application/x-www-form-urlencoded', field: z.ZodType) => () =>
        configOf(
            k.routes.users({
                uploadAvatar: k.route({
                    method: 'POST',
                    path: '/avatar',
                    contentType,
                    body: z.object({
                        userId: z.string(),
                        file: field,
                    }),
                    responses: {
                        200: z.object({
                            size: z.number(),
                        }),
                    },
                }),
            })
        );

    it('throws for a file in a query', () => {
        expect(listNotesWith(FileSchema)).toThrowError(
            'Route "listNotes" declares query field "filter" as file. A query string carries text and JSON. A file needs a multipart form body.'
        );
        expect(listNotesWith(z.array(BinarySchema))).toThrowError('as array of BinarySchema');
    });

    it('accepts anything but a file in a query and sends it as JSON', () => {
        expect(
            listNotesWith(
                z
                    .object({
                        status: z.string(),
                    })
                    .optional()
            )
        ).not.toThrow();
        expect(listNotesWith(z.record(z.string(), z.string()))).not.toThrow();
        expect(
            listNotesWith(
                z.array(
                    z.object({
                        status: z.string(),
                    })
                )
            )
        ).not.toThrow();
        expect(listNotesWith(z.array(z.array(z.string())))).not.toThrow();
        expect(listNotesWith(z.tuple([z.string()]))).not.toThrow();
        expect(
            listNotesWith(
                z.union([
                    z.string(),
                    z.object({
                        status: z.string(),
                    }),
                ])
            )
        ).not.toThrow();
    });

    it('accepts a value, a list of values and a transform in a query', () => {
        expect(listNotesWith(z.string().optional())).not.toThrow();
        expect(listNotesWith(z.array(z.enum(['open', 'closed'])).optional())).not.toThrow();
        expect(listNotesWith(z.date())).not.toThrow();
        expect(listNotesWith(z.string().transform((value) => value.split(',')))).not.toThrow();
    });

    it('throws for a header that is not a single value', () => {
        expect(getNoteWith(z.array(z.string()))).toThrowError(
            'Route "getNote" declares header "x-workspace" as array of string. A header carries one value, so this cannot be sent.'
        );
        expect(
            getNoteWith(
                z.object({
                    id: z.string(),
                })
            )
        ).toThrowError('as object');
        expect(getNoteWith(z.string().optional())).not.toThrow();
    });

    it('throws for a form field that is not a value, a list of values or a file', () => {
        expect(
            uploadAvatarWith(
                'multipart/form-data',
                z.object({
                    name: z.string(),
                })
            )
        ).toThrowError(
            'Route "uploadAvatar" declares form field "file" as object. A form carries values, lists of values and files, so this cannot be sent.'
        );
        expect(uploadAvatarWith('multipart/form-data', BinarySchema)).toThrowError(
            'Route "uploadAvatar" declares form field "file" as BinarySchema, but a form sends a file part as a File. Declare it with FileSchema.'
        );
        expect(uploadAvatarWith('multipart/form-data', z.array(BinarySchema))).toThrowError('as BinarySchema');
        expect(uploadAvatarWith('application/x-www-form-urlencoded', FileSchema)).toThrowError(
            'Route "uploadAvatar" declares form field "file" as a file, which a urlencoded body cannot carry.'
        );
    });

    it('accepts values, lists and files in a multipart form, and values in a urlencoded one', () => {
        expect(uploadAvatarWith('multipart/form-data', FileSchema)).not.toThrow();
        expect(uploadAvatarWith('multipart/form-data', z.array(FileSchema))).not.toThrow();
        expect(uploadAvatarWith('multipart/form-data', z.array(z.string()).optional())).not.toThrow();
        expect(uploadAvatarWith('application/x-www-form-urlencoded', z.number())).not.toThrow();
    });

    it('accepts a query union of values, and of a value or a list of values', () => {
        expect(listNotesWith(z.union([z.string(), z.number()]))).not.toThrow();
        expect(listNotesWith(z.union([z.array(z.string()), z.string()]).optional())).not.toThrow();
    });

    it('throws for a header whose union holds an object', () => {
        expect(
            getNoteWith(
                z.union([
                    z.string(),
                    z.object({
                        id: z.string(),
                    }),
                ])
            )
        ).toThrowError('Route "getNote" declares header "x-workspace" as a union holding object. A header carries one value');
    });

    it('throws for a urlencoded form field whose union holds an object', () => {
        expect(
            uploadAvatarWith(
                'application/x-www-form-urlencoded',
                z.union([
                    z.string(),
                    z.object({
                        size: z.number(),
                    }),
                ])
            )
        ).toThrowError('Route "uploadAvatar" declares form field "file" as a union holding object.');
    });

    it('leaves a JSON body to carry any shape', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    createNote: k.route({
                        method: 'POST',
                        path: '/notes',
                        body: z.object({
                            filter: z.object({
                                status: z.string(),
                            }),
                        }),
                        responses: {
                            201: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });
});

describe('defineConfig: structured path params', () => {
    const routeWith = (schema: z.ZodType) => () =>
        configOf(
            k.routes.users({
                getPlace: k.route({
                    method: 'GET',
                    path: '/places/:value',
                    pathParams: z.object({
                        value: schema,
                    }),
                    responses: {
                        200: z.object({
                            id: z.string(),
                        }),
                    },
                }),
            })
        );

    it('throws for every structured schema kind, naming the parameter and pointing at query', () => {
        expect(routeWith(z.object({ city: z.string() }))).toThrowError(
            'Route "getPlace" declares path parameter "value" as object. A path parameter arrives as a single string, so this is not supported.'
        );
        expect(routeWith(z.object({ city: z.string() }))).toThrowError(/move the value to query/);
        expect(routeWith(z.array(z.string()))).toThrowError('as array');
        expect(routeWith(z.record(z.string(), z.string()))).toThrowError('as record');
        expect(routeWith(z.tuple([z.string()]))).toThrowError('as tuple');
        expect(routeWith(z.map(z.string(), z.string()))).toThrowError('as map');
        expect(routeWith(z.set(z.string()))).toThrowError('as set');
    });

    it('throws for a union that holds an object', () => {
        expect(
            routeWith(
                z.union([
                    z.string(),
                    z.object({
                        city: z.string(),
                    }),
                ])
            )
        ).toThrowError('Route "getPlace" declares path parameter "value" as a union holding object.');
        expect(routeWith(z.union([z.uuid(), z.int()]))).not.toThrow();
    });

    it('accepts scalars, enums, and a string transform that yields an array', () => {
        expect(routeWith(z.uuid())).not.toThrow();
        expect(routeWith(z.int())).not.toThrow();
        expect(routeWith(z.date())).not.toThrow();
        expect(routeWith(z.enum(['city', 'region']))).not.toThrow();
        expect(routeWith(z.string().transform((value) => value.split(',')))).not.toThrow();
    });

    it('resolves a schema reached through a widened annotation', () => {
        const widened: z.ZodType = z.object({
            city: z.string(),
        });
        expect(routeWith(widened)).toThrowError('declares path parameter "value" as object');
    });

    it('leaves an array in query alone', () => {
        expect(() =>
            configOf(
                k.routes.users({
                    listPlaces: k.route({
                        method: 'GET',
                        path: '/places',
                        query: z.object({
                            ids: z.array(z.string()),
                        }),
                        responses: {
                            200: z.object({
                                id: z.string(),
                            }),
                        },
                    }),
                })
            )
        ).not.toThrow();
    });
});

describe('defineConfig: route trees in files that import each other', () => {
    it('checks the routes once every module has loaded', async () => {
        // The users file loads first and pulls in the tasks file, whose schema reaches back for UserSchema.
        const { userRoutes } = await import('./import-cycle-users.fixture.js');
        const { taskRoutes } = await import('./import-cycle-tasks.fixture.js');
        expect(() =>
            defineConfig({
                routes: [taskRoutes, userRoutes],
            })
        ).not.toThrow();
    });
});
