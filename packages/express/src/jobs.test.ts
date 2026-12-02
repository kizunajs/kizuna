import express from 'express';
import { expressAdapter } from '@kizunajs/express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Kizuna } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import { definePlugin, job } from 'kizunajs/plugin';

const sendDigestsRan = vi.fn();
const reconcileRan = vi.fn();
let failing = false;

interface Config {
    jobs: typeof jobs;
    adapter: ReturnType<typeof expressAdapter>;
    auth: {
        identities: {
            scheduler: typeof scheduler;
        };
    };
}

const k = new Kizuna<Config>();

const scheduler = k.identity
    .bearer({
        context: z.object({
            invokedBy: z.string(),
        }),
    })
    .guard(({ bearer, deny }) =>
        bearer?.token === 'cron-secret'
            ? { invokedBy: 'platform' }
            : deny({
                  status: 401,
                  body: {
                      detail: 'Unauthorized',
                  },
              })
    );

const config = {
    auth: {
        identities: {
            scheduler,
        },
    },
};

const routes = k.routes({
    listUsers: k
        .route({
            method: 'GET',
            path: '/users',
            auth: false,
            responses: {
                200: z.array(z.string()),
            },
        })
        .handler(() => ({
            status: 200,
            body: ['ada'],
        })),
    createUser: k
        .route({
            method: 'POST',
            path: '/users',
            auth: false,
            body: z.object({
                name: z.string(),
            }),
            responses: {
                201: z.object({
                    id: z.string(),
                }),
            },
        })
        .handler(async ({ body, jobs }) => {
            await jobs.reconcile.queue({
                input: {
                    since: body.name,
                },
            });
            return {
                status: 201,
                body: {
                    id: 'user-1',
                },
            };
        }),
});

const jobs = k.jobs({
    sendDigests: k
        .job({
            schedule: '* * * * *',
            result: z.object({
                sent: z.int(),
            }),
        })
        .handler(() => {
            sendDigestsRan();
            if (failing) throw new Error('the mailer is down');
            return {
                status: 200,
                body: {
                    sent: 3,
                },
            };
        }),
    reconcile: k
        .job({
            input: z.object({
                since: z.string(),
            }),
            result: z.object({
                reconciled: z.int(),
            }),
        })
        .handler(({ input }) => {
            reconcileRan(input.since.length);
            return {
                status: 200,
                body: {
                    reconciled: input.since.length,
                },
            };
        }),
    cleanup: k
        .job({
            schedule: '0 3 * * *',
        })
        .handler(() => {}),
});

const contract = defineConfig({
    ...config,
    adapter: expressAdapter(),
    routes: [routes],
    jobRunner: {
        mode: 'http',
        identity: 'scheduler',
        transport: false,
    },
    jobs,
}).api;

const buildApp = (options?: { failing?: boolean }) => {
    failing = options?.failing ?? false;
    const api = contract;

    const app = express();
    app.use(express.json());
    api.mount(app);
    return app;
};

const tick = (app: express.Express) => request(app).post('/jobs/dispatch').set('authorization', 'Bearer cron-secret');

beforeEach(() => {
    sendDigestsRan.mockClear();
    reconcileRan.mockClear();
});

describe('the dispatch endpoint', () => {
    it('runs the jobs due this minute', async () => {
        const response = await tick(buildApp());
        expect(response.status).toBe(200);
        expect(response.body.due).toEqual(['sendDigests']);
        expect(sendDigestsRan).toHaveBeenCalledTimes(1);
    });

    it('reports what it ran', async () => {
        const response = await tick(buildApp());
        expect(response.body.ran).toEqual([
            {
                job: 'sendDigests',
                status: 'ok',
            },
        ]);
    });

    it('leaves a job that is not due alone', async () => {
        const response = await tick(buildApp());
        expect(response.body.due).not.toContain('cleanup');
    });

    it('rejects a tick without the scheduler credential', async () => {
        const response = await request(buildApp()).post('/jobs/dispatch');
        expect(response.status).toBe(401);
        expect(response.headers['content-type']).toContain('application/problem+json');
        expect(response.body).toMatchObject({
            status: 401,
            title: 'Unauthorized',
            detail: 'Unauthorized',
        });
    });

    it('does not run anything when the guard denies', async () => {
        await request(buildApp()).post('/jobs/dispatch');
        expect(sendDigestsRan).not.toHaveBeenCalled();
    });

    it('answers 503 with the failed names, so the scheduler retries', async () => {
        const response = await tick(buildApp({ failing: true }));
        expect(response.status).toBe(503);
        expect(response.body).toMatchObject({
            status: 503,
            failed: ['sendDigests'],
        });
    });
});

describe('the run endpoint', () => {
    const run = (body: { job: string; input?: unknown }) =>
        request(buildApp()).post('/jobs/run').set('authorization', 'Bearer cron-secret').send(body);

    it('runs the job the body names, answering with its result', async () => {
        const response = await run({
            job: 'reconcile',
            input: {
                since: 'yesterday',
            },
        });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            reconciled: 9,
        });
        expect(reconcileRan).toHaveBeenCalledWith(9);
    });

    it('reaches a job by its dotted key', async () => {
        const response = await run({
            job: 'sendDigests',
        });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            sent: 3,
        });
    });

    it('answers 204 for a job with no result', async () => {
        const response = await run({
            job: 'cleanup',
        });
        expect(response.status).toBe(204);
    });

    it('validates the input against the schema it lands on', async () => {
        const response = await run({
            job: 'reconcile',
            input: {
                since: 42,
            },
        });
        expect(response.status).toBe(422);
        expect(response.body).toMatchObject({
            status: 422,
        });
        expect(reconcileRan).not.toHaveBeenCalled();
    });

    it('answers 404 for a job the api does not declare', async () => {
        const response = await run({
            job: 'nope',
        });
        expect(response.status).toBe(404);
        expect(response.body).toMatchObject({
            status: 404,
            detail: 'No job named "nope" on this api.',
        });
    });

    it('rejects a delivery without the scheduler credential', async () => {
        const response = await request(buildApp()).post('/jobs/run').send({ job: 'sendDigests' });
        expect(response.status).toBe(401);
        expect(sendDigestsRan).not.toHaveBeenCalled();
    });
});

describe('a job outside a tick', () => {
    it('has no endpoint of its own', async () => {
        const response = await request(buildApp()).post('/jobs/send-digests').set('authorization', 'Bearer cron-secret');
        expect(response.status).toBe(404);
    });

    it('is reachable from a route handler through the job runner', async () => {
        const response = await request(buildApp()).post('/users').send({ name: 'yesterday' });
        expect(response.status).toBe(201);
        await vi.waitFor(() => expect(reconcileRan).toHaveBeenCalledWith(9));
    });

    it('leaves the API routes working alongside the dispatch endpoint', async () => {
        const response = await request(buildApp()).get('/users');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(['ada']);
    });

    it('never appears under the routes tree', () => {
        expect(Object.keys(contract.routes)).toEqual(['listUsers', 'createUser']);
    });

    it('reports a job with no handler as failed rather than 500ing the tick', async () => {
        const { api } = defineConfig({
            ...config,
            adapter: expressAdapter(),
            routes: [routes],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            jobs: k.jobs({
                sendDigests: k.job({
                    schedule: '* * * * *',
                    result: z.object({
                        sent: z.int(),
                    }),
                }),
            }),
        });
        const app = express();
        app.use(express.json());
        api.mount(app);
        const response = await request(app).post('/jobs/dispatch').set('authorization', 'Bearer cron-secret');
        expect(response.status).toBe(503);
        expect(response.body.failed).toEqual(['sendDigests']);
    });
});

describe('onJobError', () => {
    const buildAppWithout = (onJobError?: (job: string, error: unknown) => void) => {
        const { api } = defineConfig({
            ...config,
            adapter: expressAdapter(),
            routes: [routes],
            jobs: k.jobs({
                sendDigests: k
                    .job({
                        schedule: '* * * * *',
                        result: z.object({
                            sent: z.int(),
                        }),
                    })
                    .handler(() => ({
                        status: 503,
                        body: {
                            detail: 'The mailer is down',
                        },
                    })),
                reconcile: k
                    .job({
                        input: z.object({
                            since: z.string(),
                        }),
                        result: z.object({
                            reconciled: z.int(),
                        }),
                    })
                    .handler(() => {
                        throw new Error('the index is offline');
                    }),
                cleanup: k
                    .job({
                        schedule: '0 3 * * *',
                    })
                    .handler(() => {}),
            }),
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
                onError: onJobError,
            },
        });
        const app = express();
        app.use(express.json());
        api.mount(app);
        return app;
    };

    it('reaches a job that failed after the response was sent', async () => {
        const onJobError = vi.fn();
        const response = await request(buildAppWithout(onJobError)).post('/users').send({ name: 'ada' });
        expect(response.status).toBe(201);
        await vi.waitFor(() => expect(onJobError).toHaveBeenCalled());
        expect(onJobError.mock.calls[0]?.[0]).toBe('reconcile');
        expect((onJobError.mock.calls[0]?.[1] as Error).message).toBe('the index is offline');
    });

    it('counts a scheduled job that answers 503 as failed, and reports it', async () => {
        const onJobError = vi.fn();
        const response = await tick(buildAppWithout(onJobError));
        expect(response.status).toBe(503);
        expect(response.body).toMatchObject({
            failed: ['sendDigests'],
        });
        expect(onJobError).toHaveBeenCalledWith(
            'sendDigests',
            expect.objectContaining({
                status: 503,
            })
        );
    });

    it('reaches a job the run endpoint ran', async () => {
        const onJobError = vi.fn();
        const response = await request(buildAppWithout(onJobError))
            .post('/jobs/run')
            .set('authorization', 'Bearer cron-secret')
            .send({
                job: 'reconcile',
                input: {
                    since: '2026-11-01',
                },
            });
        expect(response.status).toBe(500);
        expect(onJobError).toHaveBeenCalledWith(
            'reconcile',
            expect.objectContaining({
                message: 'the index is offline',
            })
        );
    });

    it('logs the failure when none is configured', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        await request(buildAppWithout()).post('/users').send({ name: 'ada' });
        await vi.waitFor(() => expect(error).toHaveBeenCalled());
        expect(error.mock.calls[0]?.[0]).toContain('reconcile');
        error.mockRestore();
    });
});

describe('jobs on a long-running server', () => {
    const buildClosedApp = () => {
        const { api } = defineConfig({
            ...config,
            adapter: expressAdapter(),
            routes: [routes],
            jobs: k.jobs({
                reconcile: k
                    .job({
                        input: z.object({
                            since: z.string(),
                        }),
                    })
                    .handler(({ input }) => {
                        reconcileRan(input.since.length);
                    }),
            }),
            jobRunner: {
                mode: 'long-running',
                transport: false,
            },
        });
        const app = express();
        app.use(express.json());
        api.mount(app);
        return app;
    };

    it.each([['/jobs/dispatch'], ['/jobs/run']])('mounts nothing at %s', async (path) => {
        const response = await request(buildClosedApp()).post(path).send({ job: 'reconcile' });
        expect(response.status).toBe(404);
        expect(reconcileRan).not.toHaveBeenCalled();
    });

    it('still runs a job a route handler queues', async () => {
        const response = await request(buildClosedApp()).post('/users').send({ name: 'yesterday' });
        expect(response.status).toBe(201);
        await vi.waitFor(() => expect(reconcileRan).toHaveBeenCalledWith(9));
    });
});

describe('plugin jobs', () => {
    const sendDueRan = vi.fn();
    const reminders = definePlugin({
        slug: 'reminders',
        setup: () => ({
            jobs: {
                sendDue: job({
                    schedule: '* * * * *',
                }).handler(() => {
                    sendDueRan();
                }),
            },
        }),
    });

    const buildPluginApp = () => {
        const { api } = defineConfig({
            ...config,
            adapter: expressAdapter(),
            routes: [],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            plugins: [reminders()],
        });
        const app = express();
        app.use(express.json());
        api.mount(app);
        return app;
    };

    beforeEach(() => {
        sendDueRan.mockClear();
    });

    it('runs a due plugin job on a tick', async () => {
        const response = await tick(buildPluginApp());
        expect(response.status).toBe(200);
        expect(response.body.due).toEqual(['reminders.sendDue']);
        expect(sendDueRan).toHaveBeenCalledTimes(1);
    });

    it('runs a plugin job by its slug', async () => {
        const response = await request(buildPluginApp()).post('/jobs/run').set('authorization', 'Bearer cron-secret').send({
            job: 'reminders.sendDue',
        });
        expect(response.status).toBe(204);
        expect(sendDueRan).toHaveBeenCalledTimes(1);
    });

    it('guards a plugin job with the runner identity', async () => {
        const response = await request(buildPluginApp()).post('/jobs/run').send({
            job: 'reminders.sendDue',
        });
        expect(response.status).toBe(401);
        expect(sendDueRan).not.toHaveBeenCalled();
    });
});
