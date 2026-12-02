import { expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { Kizuna } from './kizuna.js';
import { defineConfig } from './define-config.js';
import type { JobHandlerArgs, JobHandlerReturn, JobHandlers } from './jobs.js';
import { definePlugin } from './plugin.js';

interface Config {
    auth: {
        identities: {
            scheduler: typeof scheduler;
        };
    };
    requestContext: {
        analytics: typeof analytics;
    };
}

const k = new Kizuna<Config>();

const scheduler = k.identity.bearer({
    context: z.object({
        invokedBy: z.string(),
    }),
});

const analytics = k.requestContext(
    z.object({
        sessionId: z.string().nullable(),
    })
);

const config = {
    auth: {
        identities: {
            scheduler,
        },
    },
    requestContext: {
        analytics,
    },
};

const jobs = k.jobs({
    sendDigests: k.job({
        schedule: '0 5 * * *',
        result: z.object({
            sent: z.int(),
        }),
    }),
    reconcile: k.job({
        input: z.object({
            since: z.string(),
        }),
        result: z.object({
            reconciled: z.int(),
        }),
    }),
    cleanup: k.job({
        schedule: '0 3 * * *',
    }),
});

type SendDigests = (typeof jobs)['sendDigests']['definition'];
type Reconcile = (typeof jobs)['reconcile']['definition'];
type Cleanup = (typeof jobs)['cleanup']['definition'];

test('input is undefined when the job declares none', () => {
    expectTypeOf<JobHandlerArgs<SendDigests>['input']>().toEqualTypeOf<undefined>();
});

test('input is the validated payload when the job declares one', () => {
    expectTypeOf<JobHandlerArgs<Reconcile>['input']>().toEqualTypeOf<{ since: string }>();
});

test('a job with a result returns 200 with that body', () => {
    type Return = JobHandlerReturn<SendDigests>;
    expectTypeOf<{ status: 200; body: { sent: number } }>().toExtend<Return>();
});

test('a job with no result returns 204', () => {
    type Return = JobHandlerReturn<Cleanup>;
    expectTypeOf<{ status: 204; body: void }>().toExtend<Return>();
    // 200 is not a status this job declares.
    expectTypeOf<{ status: 200; body: undefined }>().not.toExtend<Return>();
});

test('the retry contract statuses take a problem details detail', () => {
    type Return = JobHandlerReturn<Cleanup>;
    expectTypeOf<{ status: 503; body: { detail: string } }>().toExtend<Return>();
    expectTypeOf<{ status: 422; body: { detail: string } }>().toExtend<Return>();
    expectTypeOf<{ status: 500; body: { detail: string } }>().toExtend<Return>();
});

test('the adapter-filled envelope fields are rejected on an error body', () => {
    type Return = JobHandlerReturn<Cleanup>;
    expectTypeOf<{ status: 503; body: { detail: string; title: string } }>().not.toExtend<Return>();
    expectTypeOf<{ status: 503; body: { detail: string; status: number } }>().not.toExtend<Return>();
});

test('a status the job never declares is rejected', () => {
    type Return = JobHandlerReturn<Cleanup>;
    expectTypeOf<{ status: 418; body: { detail: string } }>().not.toExtend<Return>();
});

const contract = defineConfig({
    ...config,
    routes: [
        k.routes({
            listUsers: k.route({
                method: 'GET',
                path: '/users',
                auth: false,
                responses: {
                    200: z.array(z.string()),
                },
            }),
        }),
    ],
    jobRunner: {
        mode: 'http',
        identity: 'scheduler',
        transport: false,
    },
    jobs,
}).api;

type ContractJobs = NonNullable<(typeof contract)['jobs']>;
type Handlers = JobHandlers<ContractJobs>;

test('every declared job needs a handler', () => {
    expectTypeOf<keyof Handlers>().toEqualTypeOf<'sendDigests' | 'reconcile' | 'cleanup'>();
});

test('a job handler receives nothing but input, throwError, and jobs', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    expectTypeOf<keyof Args>().toEqualTypeOf<'input' | 'throwError' | 'jobs'>();
});

test('a job handler receives no request, response, or auth', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    expectTypeOf<Args>().not.toHaveProperty('req');
    expectTypeOf<Args>().not.toHaveProperty('res');
    expectTypeOf<Args>().not.toHaveProperty('auth');
    expectTypeOf<Args>().not.toHaveProperty('requestContext');
});

test('a job handler receives no route args', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    expectTypeOf<Args>().not.toHaveProperty('params');
    expectTypeOf<Args>().not.toHaveProperty('query');
    expectTypeOf<Args>().not.toHaveProperty('headers');
    expectTypeOf<Args>().not.toHaveProperty('body');
});

test('a job can run its siblings, as a callable tree', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    expectTypeOf<keyof Args['jobs']>().toEqualTypeOf<'sendDigests' | 'reconcile' | 'cleanup'>();
});

test('a job is run with its input, or with nothing', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    const jobs = {} as Args['jobs'];
    expectTypeOf(jobs.reconcile.run).parameters.toEqualTypeOf<[{ since: string }]>();
    expectTypeOf(jobs.cleanup.run).parameters.toEqualTypeOf<[]>();
});

test('queueing takes a message, and the input is required only when the job declares one', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    const jobs = {} as Args['jobs'];
    expectTypeOf(jobs.reconcile.queue).parameter(0).toHaveProperty('input');
    expectTypeOf(jobs.reconcile.queue).parameter(0).toExtend<{ runAt?: Date; dedupeKey?: string }>();
    expectTypeOf(jobs.cleanup.queue).parameter(0).toExtend<{ runAt?: Date; dedupeKey?: string } | undefined>();
    expectTypeOf(jobs.cleanup.queue).returns.toEqualTypeOf<Promise<void>>();
});

test('a job run resolves to what its handler returns', () => {
    type Args = Parameters<Handlers['cleanup']>[0];
    const jobs = {} as Args['jobs'];
    type SendDigestsResult = Awaited<ReturnType<typeof jobs.sendDigests.run>>;
    expectTypeOf<{ status: 200; body: { sent: number } }>().toExtend<SendDigestsResult>();
});

test('a nested job tree keeps its shape', () => {
    const nested = k.jobs({
        billing: {
            reconcileInvoices: {
                input: z.object({
                    since: z.string(),
                }),
            },
        },
    });
    const nestedContract = defineConfig({
        ...config,
        routes: [k.routes({})],
        jobRunner: {
            mode: 'http',
            identity: 'scheduler',
            transport: false,
        },
        jobs: nested,
    }).api;
    type NestedHandlers = JobHandlers<NonNullable<(typeof nestedContract)['jobs']>>;
    expectTypeOf<keyof NestedHandlers>().toEqualTypeOf<'billing'>();
    expectTypeOf<keyof NestedHandlers['billing']>().toEqualTypeOf<'reconcileInvoices'>();
    type Args = Parameters<NestedHandlers['billing']['reconcileInvoices']>[0];
    expectTypeOf<Args['input']>().toEqualTypeOf<{ since: string }>();
    expectTypeOf(({} as Args['jobs']).billing.reconcileInvoices.run).parameters.toEqualTypeOf<[{ since: string }]>();
});

test('jobs on a long-running server still get a runner', () => {
    const bareConfig = {
        auth: {
            identities: {
                scheduler,
            },
        },
    };
    const bare = new Kizuna<{
        auth: {
            identities: {
                scheduler: typeof scheduler;
            };
        };
    }>();
    const publicJobs = bare.jobs({
        cleanup: bare.job({
            schedule: '0 3 * * *',
        }),
    });
    const bareContract = defineConfig({
        ...bareConfig,
        routes: [bare.routes({})],
        jobs: publicJobs,
        jobRunner: {
            mode: 'long-running',
            transport: false,
        },
    }).api;
    type BareHandlers = JobHandlers<NonNullable<(typeof bareContract)['jobs']>>;
    type Args = Parameters<BareHandlers['cleanup']>[0];
    expectTypeOf<Args>().not.toHaveProperty('auth');
    expectTypeOf<Args>().toHaveProperty('jobs');
});

test('jobs on a long-running server take none of the endpoint options', () => {
    defineConfig({
        ...config,
        routes: [k.routes({})],
        jobs: k.jobs({
            cleanup: k.job({
                schedule: '0 3 * * *',
            }),
        }),
        jobRunner: {
            mode: 'long-running',
            transport: false,
            // @ts-expect-error `path` shapes the endpoints, which in process are not served
            path: '/jobs',
        },
    });
});

test('a handler may be async or sync', () => {
    const handlers: Handlers = {
        sendDigests: async () => ({
            status: 200,
            body: {
                sent: 1,
            },
        }),
        reconcile: ({ input }) => ({
            status: 200,
            body: {
                reconciled: input.since.length,
            },
        }),
        cleanup: ({ throwError }) => {
            if (Math.random() > 1) {
                throwError({
                    status: 503,
                    body: {
                        detail: 'Provider is down',
                    },
                });
            }
            return {
                status: 204,
            };
        },
    };
    expectTypeOf(handlers).toExtend<Handlers>();
});

test('a job handler receives the installed plugins, typed', () => {
    const greeter = definePlugin({
        slug: 'greeter',
        setup: () => ({
            exports: {
                greet: (name: string): string => `Hello, ${name}`,
            },
        }),
    });
    const withPlugins = new Kizuna<{
        plugins: [ReturnType<typeof greeter>];
    }>();

    withPlugins.job({}).handler(({ plugins }) => {
        expectTypeOf(plugins.greeter.greet).toEqualTypeOf<(name: string) => string>();
    });
});

test('a job handler has no plugins when the config installs none', () => {
    const withoutPlugins = new Kizuna<Record<string, never>>();

    withoutPlugins.job({}).handler((args) => {
        expectTypeOf(args).not.toHaveProperty('plugins');
    });
});
