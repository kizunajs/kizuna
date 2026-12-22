import { randomUUID } from 'node:crypto';
import { db } from '../db';
import { toCsv } from '../csv';
import { Kizuna } from 'kizunajs';
import { ProblemDetailsSchema, BinarySchema } from 'kizunajs/schemas';
import { z } from 'zod';
import { k } from '../k';
import { PaginationQuery } from '../pagination';
import { UserWhereSchema, matchesUserWhere } from '../user-where';
import type { User } from '../types';
import { UserSessionEvent } from './notifications';
import { UserId } from '../user-id';

export const UserSchema = Kizuna.model({
    title: 'User',
    description: 'A user in the system',
    schema: z.object({
        id: UserId.meta({
            description: 'Unique user identifier',
            example: 'usr_abc123',
        }),
        name: z.string().meta({
            description: 'Display name',
            example: 'Alice Johnson',
        }),
        email: z.email().meta({
            deprecated: 'use `email_address` instead.',
            description: 'Email address',
            example: 'alice@example.com',
        }),
        email_address: z.email().optional().meta({
            description: 'Email address',
            example: 'alice@example.com',
        }),
        last_name: z.string().optional().meta({
            description: 'Family name on the wire as `last_name`, exercises snake_case fidelity through the generators.',
            example: 'Hopper',
        }),
        avatar: z
            .object({
                id: z.string(),
                url: z.string(),
            })
            .nullable()
            .optional()
            .meta({
                description:
                    'Sibling anonymous objects (`avatar` / `avatars`) exercise inline-object naming where one field name is a prefix of another.',
            }),
        avatars: z
            .array(
                z.object({
                    id: z.string(),
                    url: z.string(),
                })
            )
            .optional(),
        metadata: z.record(z.string(), z.string().nullable()).optional().meta({
            description: 'Free-form string map whose values may be null, exercises a record through the generators.',
        }),
        tags: z.array(z.string().nullable()).optional().meta({
            description: 'Entries may be null, exercises a nullable array element, which `optional` cannot express.',
        }),
    }),
});

export const CreateUserSchema = Kizuna.model({
    title: 'CreateUserInput',
    schema: z.object({
        name: z.string().min(1).meta({
            description: 'Display name',
            example: 'Alice Johnson',
        }),
        email: z.email().meta({
            description: 'Email address',
            example: 'alice@example.com',
        }),
        last_name: z.string().optional().meta({
            description: 'Family name. Snake_case wire key, kept verbatim by both clients.',
            example: 'Hopper',
        }),
        /**
         * Optional phone number, validated with a custom-coded issue.
         *
         * On failure it emits `invalid_phone_number` via `k.issue`, which checks
         * the code against the `issueCodes` declared on `new Kizuna()`. The client
         * suggests it in autocomplete when reading `errors[].code` on the `400`
         * response.
         */
        phone: z
            .string()
            .optional()
            .superRefine((value, ctx) => {
                if (value === undefined || /^\+?[0-9]{7,15}$/.test(value)) return;
                k.issue(ctx, {
                    code: 'invalid_phone_number',
                    message: 'Phone number must be 7–15 digits, optionally prefixed with +.',
                    input: value,
                });
            })
            .meta({
                description: 'Phone number in E.164-ish form. Demonstrates a custom-coded validation issue.',
                example: '+15551234567',
            }),
    }),
});

export type CreateUserInput = z.infer<typeof CreateUserSchema>;

/**
 * The `:id` of every route under `/users/:id`.
 */
export const MutedChannelSchema = Kizuna.model({
    title: 'MutedChannel',
    schema: z.object({
        channel: z.string(),
        until: z.string().nullable(),
    }),
});

export const UserPreferencesSchema = Kizuna.model({
    title: 'UserPreferences',
    schema: z.object({
        timezone: z.string().nullable(),
        locale: z.string().optional(),
        signature: z.string().nullish(),
        mutedChannels: z.array(MutedChannelSchema),
    }),
});

const UserPathParams = z.object({
    id: UserId,
});

const UserStatusSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('available'),
        message: z.string(),
    }),
    z.object({
        kind: z.literal('away'),
        message: z.string(),
        until: z.iso.date(),
    }),
]);

export const usersRoutes = k.routes.users({
    listUsers: k
        .route({
            method: 'GET',
            path: '/users',
            auth: false,
            query: PaginationQuery.extend({
                where: UserWhereSchema.optional(),
            }),
            responses: {
                200: {
                    body: z.object({
                        users: z.array(UserSchema),
                        total: z.number(),
                    }),
                    cache: {
                        scope: 'private',
                        maxAge: 60,
                        vary: ['authorization'],
                    },
                },
            },
            summary: 'List users with pagination',
        })
        .handler(async ({ query }) => {
            const skip = (query.page - 1) * query.limit;
            const where = query.where;
            const matching = where === undefined ? undefined : (user: User) => matchesUserWhere(user, where);
            const [users, total] = await Promise.all([
                db.users.findMany({
                    skip,
                    take: query.limit,
                    matching,
                }),
                db.users.count(matching),
            ]);
            return {
                status: 200,
                body: {
                    users,
                    total,
                },
            };
        }),
    exportUsers: k
        .route({
            method: 'GET',
            path: '/users/export',
            auth: false,
            responses: {
                200: {
                    body: z.string(),
                    contentType: 'text/csv',
                },
            },
            summary: 'Export users as CSV, exercises a non-JSON (text/csv) raw response body',
        })
        .handler(async () => {
            const users = await db.users.findMany();
            const rows = users.map((user) => [user.id, user.name, user.email]);
            return {
                status: 200,
                body: toCsv(['id', 'name', 'email'], rows),
            };
        }),
    userBadge: k
        .route({
            method: 'GET',
            path: '/users/:id/badge',
            auth: false,
            pathParams: UserPathParams,
            responses: {
                200: {
                    body: BinarySchema,
                    contentType: 'application/octet-stream',
                    cache: {
                        scope: 'public',
                        noCache: true,
                    },
                    etag: true,
                },
                404: ProblemDetailsSchema,
            },
            summary: 'Download a user badge, exercises a binary (BinarySchema) response body under a cache policy and an ETag',
        })
        .handler(async ({ params }) => {
            const user = await db.users.findById(params.id);
            if (!user) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: Buffer.from(`BADGE:${user.id}:${user.name}`, 'utf-8'),
            };
        }),
    lastSessionEvent: k
        .route({
            method: 'GET',
            path: '/users/:id/last-session-event',
            auth: false,
            pathParams: UserPathParams,
            responses: {
                200: UserSessionEvent,
                404: ProblemDetailsSchema,
            },
            summary: "A user's most recent login or logout, inline union variants nest under the User model in native clients",
        })
        .handler(async ({ params }) => {
            const event = await db.sessions.findLastEventByUserId(params.id);
            if (!event) {
                return {
                    status: 404,
                    body: {
                        detail: 'No session events for this user',
                    },
                };
            }
            return {
                status: 200,
                body: event,
            };
        }),
    searchUsers: k
        .route({
            method: 'GET',
            path: '/users/search',
            auth: false,
            query: z.object({
                q: z.string(),
                limit: z.number().int().min(1).max(100),
                cursor: z.number().int().min(0),
            }),
            responses: {
                200: {
                    body: z.object({
                        users: z.array(UserSchema),
                        nextCursor: z.number().nullable(),
                    }),
                    headers: z.object({
                        'x-total-count': z.int(),
                    }),
                },
            },
            summary: 'Search users, required coerced limit and cursor, and the match count in a number response header',
        })
        .handler(async ({ query }) => {
            const { users, nextCursor, total } = await db.users.search(query.q, {
                cursor: query.cursor,
                limit: query.limit,
            });
            return {
                status: 200,
                body: {
                    users,
                    nextCursor,
                },
                headers: {
                    'x-total-count': String(total),
                },
            };
        }),
    getUser: k
        .route({
            method: 'GET',
            path: '/users/:id',
            auth: false,
            pathParams: UserPathParams,
            headers: z.object({
                'x-request-id': z.string(),
            }),
            responses: {
                200: {
                    body: UserSchema,
                    headers: z.object({
                        'x-request-id': z.string(),
                    }),
                },
                404: ProblemDetailsSchema,
            },
            summary: 'Get a user by id',
        })
        .handler(async ({ params, headers }) => {
            const user = await db.users.findById(params.id);
            if (!user) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: user,
                headers: {
                    'x-request-id': headers['x-request-id'],
                },
            };
        }),
    userActivity: k
        .route({
            method: 'GET',
            path: '/users/:id/activity/:year',
            auth: false,
            pathParams: z.object({
                id: UserId,
                year: z.int().min(2000).max(2100),
            }),
            responses: {
                200: {
                    body: z.object({
                        userId: UserId,
                        year: z.int(),
                        events: z.int(),
                    }),
                    cache: {
                        scope: 'public',
                        maxAge: 300,
                    },
                },
                404: {
                    body: ProblemDetailsSchema,
                    cache: {
                        scope: 'public',
                        maxAge: 10,
                    },
                },
            },
            summary:
                'Get a year of user activity, exercising two typed path params (a branded id and a coerced int year) and a cache policy on both a success and an error response',
        })
        .handler(async ({ params }) => {
            const user = await db.users.findById(params.id);
            if (!user) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: {
                    userId: user.id,
                    year: params.year,
                    events: params.year - 2000,
                },
            };
        }),
    userProfile: k
        .route({
            method: 'GET',
            path: '/users/:id/profile',
            auth: false,
            pathParams: UserPathParams,
            responses: {
                200: {
                    body: UserSchema,
                    cache: {
                        scope: 'private',
                        noCache: true,
                    },
                    etag: true,
                },
                404: ProblemDetailsSchema,
            },
            summary: 'Get a user profile, exercises an ETag and the 304 a matching If-None-Match answers with',
        })
        .handler(async ({ params }) => {
            const user = await db.users.findById(params.id);
            if (!user) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: user,
            };
        }),
    createUser: k
        .route({
            method: 'POST',
            path: '/users',
            auth: false,
            body: CreateUserSchema,
            responses: {
                201: UserSchema,
                400: ProblemDetailsSchema,
            },
            summary: 'Create a user',
        })
        .handler(async ({ body, jobs }) => {
            const user = await db.users.create({
                id: randomUUID(),
                name: body.name,
                email: body.email,
                last_name: body.last_name,
            });
            await jobs.users.indexUser.queue({
                input: {
                    userId: user.id,
                },
            });
            return {
                status: 201,
                body: user,
            };
        }),
    updatePreferences: k
        .route({
            method: 'PUT',
            path: '/users/:id/preferences',
            auth: false,
            pathParams: UserPathParams,
            body: UserPreferencesSchema,
            responses: {
                200: UserPreferencesSchema,
            },
            summary: "Replace a user's preferences, exercises required nullable fields round-tripping through the clients",
        })
        .handler(({ body }) => ({
            status: 200,
            body,
        })),
    deleteUser: k
        .route({
            method: 'DELETE',
            path: '/users/:id',
            auth: false,
            pathParams: UserPathParams,
            deprecated: {
                message: 'use `archiveUser` instead',
                date: '2026-03-01',
                link: 'https://example.com/changelog/delete-user',
            },
            sunset: '2027-01-01',
            responses: {
                200: z.object({
                    success: z.boolean(),
                }),
                404: ProblemDetailsSchema,
            },
            summary: 'Delete a user',
        })
        .handler(async ({ params }) => {
            const existed = await db.users.delete(params.id);
            if (!existed) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: {
                    success: true,
                },
            };
        }),
    setStatus: k
        .route({
            method: 'PUT',
            path: '/users/:id/status',
            auth: false,
            pathParams: UserPathParams,
            body: UserStatusSchema,
            responses: {
                200: UserStatusSchema,
            },
            summary: "Set a user's status, exercises a discriminated union declared on the route",
        })
        .handler(({ body }) => ({
            status: 200,
            body,
        })),
    archiveUser: k
        .route({
            method: 'POST',
            path: '/users/:id/archive',
            auth: false,
            pathParams: UserPathParams,
            responses: {
                200: z.object({
                    alreadyArchived: z.literal(true),
                    userId: UserId,
                }),
                201: z.object({
                    archivedAt: z.iso.datetime(),
                    userId: UserId,
                }),
            },
            summary: 'Archive a user, first call returns 201, subsequent calls 200',
        })
        .handler(async ({ params }) => {
            const { alreadyArchived } = await db.users.archive(params.id);
            if (alreadyArchived) {
                return {
                    status: 200,
                    body: {
                        alreadyArchived: true,
                        userId: params.id,
                    },
                };
            }
            return {
                status: 201,
                body: {
                    archivedAt: new Date().toISOString(),
                    userId: params.id,
                },
            };
        }),
    uploadAvatar: k
        .route({
            method: 'POST',
            path: '/avatar',
            auth: false,
            contentType: 'multipart/form-data',
            body: z.object({
                file: z.instanceof(File),
                userId: z.string(),
            }),
            responses: {
                200: z.object({
                    size: z.number(),
                    userId: z.string(),
                }),
            },
            summary: 'Upload an avatar image',
        })
        .handler(({ body }) => ({
            status: 200,
            body: {
                size: body.file.size,
                userId: body.userId,
            },
        })),
    pingUser: k
        .route({
            method: 'POST',
            path: '/users/:id/ping',
            auth: false,
            pathParams: UserPathParams,
            body: z.void(),
            responses: {
                204: z.void(),
            },
            summary: 'Ping a user, exercises z.void() body and response',
        })
        .handler(() => ({
            status: 204,
        })),
    getMyWork: k
        .route({
            method: 'GET',
            path: '/work',
            auth: false,
            responses: {
                200: z.object({
                    items: z.array(z.string()),
                    contentType: z.enum(['image/jpeg', 'text-plain', 'video.mp4', '3d-model']),
                }),
                204: z.void(),
            },
            summary:
                'List work items, exercises a z.void() arm in a multi-status success union and enum values that are not valid Swift identifiers',
        })
        .handler(() => ({
            status: 200,
            body: {
                items: ['draft report', 'review pull request'],
                contentType: 'image/jpeg',
            },
        })),
    checkUser: k
        .route({
            method: 'HEAD',
            path: '/users/:id/check',
            auth: false,
            pathParams: UserPathParams,
            responses: {
                200: z.object({
                    exists: z.boolean(),
                }),
                404: ProblemDetailsSchema,
            },
            summary: 'Check user existence, exercises HEAD body stripping',
        })
        .handler(async ({ params }) => {
            const user = await db.users.findById(params.id);
            if (!user) {
                return {
                    status: 404,
                    body: {
                        detail: 'User not found',
                    },
                };
            }
            return {
                status: 200,
                body: {
                    exists: true,
                },
            };
        }),
    describeUsers: k
        .route({
            method: 'OPTIONS',
            path: '/users/describe',
            auth: false,
            responses: {
                200: z.object({
                    allow: z.string(),
                }),
            },
            summary: 'Describe allowed operations, exercises OPTIONS routing',
        })
        .handler(() => ({
            status: 200,
            body: {
                allow: 'GET, HEAD, POST, OPTIONS',
            },
        })),
});
