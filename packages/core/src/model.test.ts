import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readMetaDescription, readMetaExtensible, readMetaId } from './generator.js';
import { Kizuna } from './kizuna.js';
import { defineConfig } from './define-config.js';
import { definePlugin, route } from './plugin.js';

const k = new Kizuna();

describe('Kizuna.model', () => {
    it('marks an enum or a discriminated union extensible', () => {
        const OrderStatus = Kizuna.model({
            title: 'OrderStatus',
            schema: z.enum(['open', 'shipped']),
            extensible: true,
        });
        const Activity = Kizuna.model({
            title: 'Activity',
            schema: z.discriminatedUnion('kind', [
                z.object({
                    kind: z.literal('taskCreated'),
                }),
            ]),
            extensible: true,
        });
        expect(readMetaExtensible(OrderStatus)).toBe(true);
        expect(readMetaExtensible(Activity)).toBe(true);
        expect(
            readMetaExtensible(
                Kizuna.model({
                    title: 'Priority',
                    schema: z.enum(['low', 'high']),
                })
            )
        ).toBe(false);
    });

    it("reads extensible from a schema's own metadata too", () => {
        expect(
            readMetaExtensible(
                z.enum(['open', 'shipped']).meta({
                    extensible: true,
                })
            )
        ).toBe(true);
    });

    it('refuses extensible on anything but an enum or a discriminated union', () => {
        expect(() =>
            Kizuna.model({
                title: 'User',
                schema: z.object({
                    id: z.string(),
                }),
                extensible: true,
            })
        ).toThrow("Model 'User' is `extensible`, which only an enum or a discriminated union can be.");
    });

    it('sets the meta id from title', () => {
        const User = Kizuna.model({
            title: 'User',
            schema: z.object({
                id: z.string(),
                name: z.string(),
            }),
        });
        expect(readMetaId(User)).toBe('User');
    });

    it('sets the meta description', () => {
        const User = Kizuna.model({
            title: 'User',
            description: 'A user in the system',
            schema: z.object({
                id: z.string(),
            }),
        });
        expect(readMetaDescription(User)).toBe('A user in the system');
    });

    it('works without description', () => {
        const EventKind = Kizuna.model({
            title: 'EventKind',
            schema: z.enum(['login', 'logout', 'signup']),
        });
        expect(readMetaId(EventKind)).toBe('EventKind');
        expect(readMetaDescription(EventKind)).toBeUndefined();
    });

    it('works with enum schemas', () => {
        const Status = Kizuna.model({
            title: 'Status',
            schema: z.enum(['active', 'inactive']),
        });
        expect(readMetaId(Status)).toBe('Status');
        expect(Status.safeParse('active').success).toBe(true);
        expect(Status.safeParse('invalid').success).toBe(false);
    });

    it('works with discriminated union schemas', () => {
        const Email = z.object({
            channel: z.literal('email'),
            to: z.string(),
        });
        const Sms = z.object({
            channel: z.literal('sms'),
            phone: z.string(),
        });
        const Notification = Kizuna.model({
            title: 'Notification',
            schema: z.discriminatedUnion('channel', [Email, Sms]),
        });
        expect(readMetaId(Notification)).toBe('Notification');
        expect(
            Notification.safeParse({
                channel: 'email',
                to: 'test@example.com',
            }).success
        ).toBe(true);
    });

    it('returns a schema usable in routes', () => {
        const User = Kizuna.model({
            title: 'User',
            schema: z.object({
                id: z.string(),
            }),
        });
        const result = User.safeParse({
            id: '123',
        });
        expect(result.success).toBe(true);
    });

    it('keeps the id through describe and meta', () => {
        const ArticleStatus = Kizuna.model({
            title: 'ArticleStatus',
            schema: z.enum(['draft', 'published']),
        });
        expect(readMetaId(ArticleStatus.describe('Set by the editor'))).toBe('ArticleStatus');
        expect(
            readMetaId(
                ArticleStatus.meta({
                    deprecated: true,
                })
            )
        ).toBe('ArticleStatus');
    });

    it('drops the id when a copy changes validation', () => {
        const Article = Kizuna.model({
            title: 'Article',
            schema: z.object({
                title: z.string(),
            }),
        });
        expect(readMetaId(Article.refine((article) => article.title.length > 0))).toBeUndefined();
    });
});

describe('defineConfig: model titles', () => {
    const TaskSchema = Kizuna.model({
        title: 'Task',
        schema: z.object({
            id: z.string(),
            title: z.string(),
        }),
    });

    const ArchivedTaskSchema = Kizuna.model({
        title: 'Task',
        schema: z.object({
            id: z.string(),
            done: z.boolean(),
        }),
    });

    const taskRoute = (path: `/${string}`, schema: z.ZodType) =>
        k.route({
            method: 'GET',
            path,
            responses: {
                200: schema,
            },
        });

    it('throws when two models share a title', () => {
        expect(() =>
            defineConfig({
                routes: [
                    {
                        tasks: k.routes({
                            getTask: taskRoute('/tasks/:id', TaskSchema),
                            getArchivedTask: taskRoute('/archive/:id', ArchivedTaskSchema),
                        }),
                    },
                ],
            })
        ).toThrowError(
            'Two models are titled "Task", one used by "tasks.getTask" and another by "tasks.getArchivedTask". Give each its own title.'
        );
    });

    it('throws when one route uses both', () => {
        expect(() =>
            defineConfig({
                routes: [
                    {
                        listTasks: taskRoute(
                            '/tasks',
                            z.object({
                                open: z.array(TaskSchema),
                                archived: z.array(ArchivedTaskSchema),
                            })
                        ),
                    },
                ],
            })
        ).toThrowError('Two models are titled "Task", both used by "listTasks". Give each its own title.');
    });

    it('accepts one model used by many routes, copies included', () => {
        expect(() =>
            defineConfig({
                routes: [
                    {
                        getTask: taskRoute('/tasks/:id', TaskSchema),
                        listTasks: taskRoute('/tasks', z.array(TaskSchema.describe('A task on the board'))),
                    },
                ],
            })
        ).not.toThrow();
    });

    it("throws when a plugin's model shares a title with the app's", () => {
        const archivePlugin = definePlugin({
            slug: 'archive',
            setup: () => ({
                routes: {
                    receiveTask: route({
                        method: 'POST',
                        path: '/archive/tasks',
                        auth: false,
                        body: ArchivedTaskSchema,
                        responses: {
                            204: z.void(),
                        },
                    }).handler(() => ({
                        status: 204,
                        body: undefined,
                    })),
                },
            }),
        });

        expect(() =>
            defineConfig({
                routes: [
                    {
                        getTask: taskRoute('/tasks/:id', TaskSchema),
                    },
                ],
                plugins: [archivePlugin()],
            })
        ).toThrowError(
            'Two models are titled "Task", one used by "getTask" and another by "archive.receiveTask". Give each its own title.'
        );
    });
});
