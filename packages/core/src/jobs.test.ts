import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Kizuna } from './kizuna.js';
import { defineConfig } from './define-config.js';
import { flattenJobs, isCompiledJob, isJobDefinition } from './jobs.js';
import { cron } from './schedule.js';
import { definePlugin, job } from './plugin.js';
import { JOBS_META, jobRoutes, jobRunnerFrom, jobFnAt, type JobsMeta } from './adapter.js';

interface Config {
    auth: {
        identities: {
            scheduler: typeof scheduler;
        };
    };
}

const k = new Kizuna<Config>();

const scheduler = k.identity.bearer({
    description: 'The platform scheduler',
});

const config = {
    auth: {
        identities: {
            scheduler,
        },
    },
};

describe('k.jobs', () => {
    it('compiles a job, carrying its schedule', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        expect(jobs.sendDigests.schedule).toBe('0 5 * * *');
    });

    it('answers 204 when the job declares no result', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        expect(Object.keys(jobs.sendDigests.responses).sort()).toEqual(['204', '422', '500', '503']);
    });

    it('answers 200 with the result schema when declared', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
                result: z.object({
                    sent: z.int(),
                }),
            }),
        });
        expect(Object.keys(jobs.sendDigests.responses).sort()).toEqual(['200', '422', '500', '503']);
    });

    it('always synthesizes the retry contract statuses', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        const responses = jobs.sendDigests.responses as Record<number, unknown>;
        for (const status of [422, 500, 503]) {
            expect(responses[status]).toBeDefined();
        }
    });

    it('keeps the input schema for validation', () => {
        const input = z.object({
            since: z.iso.datetime(),
        });
        const jobs = k.jobs({
            sendDigests: {
                input,
            },
        });
        expect(jobs.sendDigests.input).toBe(input);
    });

    it('merges extra responses over the synthesized ones', () => {
        const conflict = z.object({
            type: z.string(),
            title: z.string(),
            status: z.number(),
            detail: z.string(),
            lockedBy: z.string(),
        });
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
                responses: {
                    409: conflict,
                },
            }),
        });
        expect((jobs.sendDigests.responses as Record<number, unknown>)[409]).toBe(conflict);
        expect((jobs.sendDigests.responses as Record<number, unknown>)[503]).toBeDefined();
    });

    it('accepts a schedule built by a helper', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: cron.daily('05:00'),
            }),
        });
        expect(jobs.sendDigests.schedule).toBe('0 5 * * *');
    });

    it('accepts the object schedule form', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: {
                    cron: '0 5 * * *',
                    timezone: 'Europe/Oslo',
                },
            }),
        });
        expect(jobs.sendDigests.schedule).toEqual({
            cron: '0 5 * * *',
            timezone: 'Europe/Oslo',
        });
    });

    it('nests groups of jobs', () => {
        const jobs = k.jobs({
            billing: {
                reconcileInvoices: k.job({
                    schedule: '0 5 * * *',
                }),
            },
        });
        expect(isCompiledJob(jobs.billing)).toBe(false);
        expect(jobs.billing.reconcileInvoices.schedule).toBe('0 5 * * *');
    });

    it('compiles a job declaring nothing at all', () => {
        const jobs = k.jobs({
            ping: {},
        });
        expect(jobs.ping.schedule).toBeUndefined();
        expect(Object.keys(jobs.ping.responses).sort()).toEqual(['204', '422', '500', '503']);
    });

    it('rejects an invalid schedule, naming the job', () => {
        expect(() =>
            k.jobs({
                sendDigests: k.job({
                    schedule: 'every morning',
                }),
            })
        ).toThrow('Job "sendDigests" has an invalid schedule');
    });

    it('names the nested job whose schedule is invalid', () => {
        expect(() =>
            k.jobs({
                billing: {
                    reconcileInvoices: k.job({
                        schedule: 'every morning',
                    }),
                },
            })
        ).toThrow('Job "billing.reconcileInvoices" has an invalid schedule');
    });

    it('rejects a scheduled job whose input will not accept an empty payload', () => {
        expect(() =>
            k.jobs({
                indexUser: k.job({
                    schedule: '0 5 * * *',
                    input: z.object({
                        userId: z.string(),
                    }),
                }),
            })
        ).toThrow('will not accept an empty payload');
    });

    it('rejects a retry that is not a whole number of attempts', () => {
        expect(() =>
            k.jobs({
                sendDigests: {
                    retry: 0,
                },
            })
        ).toThrow('at least 1');
    });

    it('rejects a node that is neither a job nor a group', () => {
        expect(() =>
            k.jobs({
                billing: {
                    reconcileInvoices: 'nightly' as unknown as Record<string, never>,
                },
            })
        ).toThrow('Job "billing.reconcileInvoices" is not an object');
    });
});

describe('isJobDefinition', () => {
    it('reads a node declaring only job fields as a job', () => {
        expect(
            isJobDefinition({
                schedule: '0 5 * * *',
                retry: 3,
            })
        ).toBe(true);
    });

    it('reads an empty node as a job', () => {
        expect(isJobDefinition({})).toBe(true);
    });

    it('reads a node holding other jobs as a group', () => {
        expect(
            isJobDefinition({
                reconcileInvoices: {
                    schedule: '0 5 * * *',
                },
            })
        ).toBe(false);
    });

    // A group is free to take a name a job field also uses, so the value's type
    // decides, not the key alone.
    it('reads a group named after a job field as a group', () => {
        expect(
            isJobDefinition({
                summary: {
                    schedule: '0 5 * * *',
                },
            })
        ).toBe(false);
    });
});

describe('isCompiledJob', () => {
    it('recognises a compiled job', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        expect(isCompiledJob(jobs.sendDigests)).toBe(true);
    });

    it.each([[null], [undefined], [{}], [{ responses: {} }]])('rejects %j', (value) => {
        expect(isCompiledJob(value)).toBe(false);
    });
});

describe('k.contract with jobs', () => {
    const routes = k.routes({
        listUsers: k.route({
            method: 'GET',
            path: '/users',
            auth: false,
            responses: {
                200: z.array(z.string()),
            },
        }),
    });

    it('carries jobs alongside routes, not inside them', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        const contract = defineConfig({
            ...config,
            routes: [routes],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            jobs,
        }).api;
        expect(Object.keys(contract.jobs ?? {})).toEqual(['sendDigests']);
        expect(Object.keys(contract.routes)).toEqual(['listUsers']);
    });

    it('leaves jobs undefined when none are declared', () => {
        const contract = defineConfig({
            ...config,
            routes: [routes],
        }).api;
        expect(contract.jobs).toBeUndefined();
    });

    it('does not require jobs in the auth map', () => {
        const jobs = k.jobs({
            sendDigests: k.job({
                schedule: '0 5 * * *',
            }),
        });
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [routes],
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                        transport: false,
                    },
                    jobs,
                }).api
        ).not.toThrow();
    });
});

describe('a job endpoint colliding with a route', () => {
    const routesAt = (path: `/${string}`) =>
        k.routes({
            listJobs: k.route({
                method: 'POST',
                auth: false,
                path,
                responses: {
                    200: z.array(z.string()),
                },
            }),
        });

    const scheduled = k.jobs({
        sendDigests: k.job({
            schedule: '0 5 * * *',
        }),
    });

    it.each([['/jobs/dispatch'], ['/jobs/run']] as const)('rejects a contract whose route already serves %s', (path) => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [routesAt(path)],
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                        transport: false,
                    },
                    jobs: scheduled,
                }).api
        ).toThrow('which already serves it');
    });

    it('leaves the namespace itself free', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [routesAt('/jobs')],
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                        transport: false,
                    },
                    jobs: scheduled,
                }).api
        ).not.toThrow();
    });

    it('accepts the same route once the endpoints are moved', () => {
        const movedConfig = {
            auth: {
                identities: {
                    scheduler,
                },
            },
        };
        const moved = new Kizuna<{
            auth: {
                identities: {
                    scheduler: typeof scheduler;
                };
            };
        }>();
        expect(
            () =>
                defineConfig({
                    ...movedConfig,
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                        transport: false,
                        path: '/internal/tick',
                    },
                    routes: [
                        moved.routes({
                            listJobs: moved.route({
                                method: 'POST',
                                path: '/jobs/dispatch',
                                auth: false,
                                responses: {
                                    200: z.array(z.string()),
                                },
                            }),
                        }),
                    ],
                    jobs: moved.jobs({
                        sendDigests: moved.job({
                            schedule: '0 5 * * *',
                        }),
                    }),
                }).api
        ).not.toThrow();
    });

    it('claims nothing for jobs on a long-running server', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    jobRunner: {
                        mode: 'long-running',
                        transport: false,
                    },
                    routes: [routesAt('/jobs/dispatch')],
                    jobs: scheduled,
                }).api
        ).not.toThrow();
    });
});

describe('how jobs run', () => {
    const scheduled = k.jobs({
        sendDigests: k.job({
            schedule: '0 5 * * *',
        }),
    });

    const unguarded = k.jobs({
        sendDigests: k.job({
            schedule: '0 5 * * *',
        }),
    });

    it('must be said once jobs are declared', () => {
        expect(
            () =>
                // @ts-expect-error `jobRunner` is required once `jobs` declares one
                defineConfig({
                    ...config,
                    routes: [],
                    jobs: scheduled,
                }).api
        ).toThrow('The jobs do not say how they run.');
    });

    it('must say where queued work goes', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    jobs: scheduled,
                    // @ts-expect-error `transport` is required, a transport or `false`
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                    },
                }).api
        ).toThrow('The jobs do not say where queued work goes.');
    });

    it('rejects jobs served over HTTP with no identity', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    jobs: unguarded,
                    // @ts-expect-error `identity` is required when the endpoints are served
                    jobRunner: {
                        mode: 'http',
                        transport: false,
                    },
                }).api
        ).toThrow('would let anyone trigger the jobs');
    });

    it('rejects an identity the config does not declare', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    jobs: unguarded,
                    jobRunner: {
                        mode: 'http',
                        // @ts-expect-error `auth.identities` declares no `cron`
                        identity: 'cron',
                        transport: false,
                    },
                }).api
        ).toThrow("`jobRunner.identity` names 'cron', which `auth.identities` does not declare.");
    });

    it('accepts jobs with no identity on a long-running server', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    jobs: unguarded,
                    jobRunner: {
                        mode: 'long-running',
                        transport: false,
                    },
                }).api
        ).not.toThrow();
    });

    it('needs no jobRunner when no jobs are declared', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                }).api
        ).not.toThrow();
    });
});

describe('the job endpoints', () => {
    const scheduled = k.jobs({
        sendDigests: k.job({
            schedule: '0 5 * * *',
        }),
    });

    it('serve dispatch and run under the namespace', () => {
        const served = jobRoutes({
            jobs: scheduled,
            handlers: {},
        });
        expect(Object.values(served).map((route) => route.path)).toEqual(['/jobs/dispatch', '/jobs/run']);
    });

    it('are not built for jobs on a long-running server', () => {
        const served = jobRoutes({
            jobs: scheduled,
            handlers: {},
            config: {
                mode: 'long-running',
            },
        });
        expect(served).toEqual({});
    });
});

describe('job handlers and plugins', () => {
    const greeter = definePlugin({
        slug: 'greeter',
        options: z.object({
            greeting: z.string(),
        }),
        setup: ({ options }) => ({
            exports: {
                greet: (name: string) => `${options.greeting}, ${name}`,
            },
        }),
    });

    it('hands every job handler the installed plugins', async () => {
        const received: string[] = [];
        const jobs = k.jobs({
            welcome: k
                .job({
                    input: z.object({
                        name: z.string(),
                    }),
                })
                .handler((args) => {
                    const { plugins } = args as unknown as {
                        plugins: {
                            greeter: {
                                greet: (name: string) => string;
                            };
                        };
                    };
                    received.push(plugins.greeter.greet(args.input.name));
                }),
        });
        const { api } = defineConfig({
            ...config,
            routes: [],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            jobs,
            plugins: [
                greeter({
                    greeting: 'Hello',
                }),
            ],
        });

        const runner = jobRunnerFrom((api as unknown as Record<typeof JOBS_META, JobsMeta>)[JOBS_META]);
        await jobFnAt(runner, 'welcome')?.run({
            name: 'Alice',
        });

        expect(received).toEqual(['Hello, Alice']);
    });
});

describe('plugin jobs', () => {
    let runs = 0;
    const sessions = definePlugin({
        slug: 'sessions',
        setup: () => ({
            jobs: {
                deleteExpired: job({
                    schedule: '0 3 * * *',
                }).handler(() => {
                    runs += 1;
                }),
            },
        }),
    });

    const metaOf = (api: unknown): JobsMeta => (api as Record<typeof JOBS_META, JobsMeta>)[JOBS_META];

    it('run under the plugin slug', async () => {
        const { api } = defineConfig({
            ...config,
            routes: [],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            plugins: [sessions()],
        });

        await jobFnAt(jobRunnerFrom(metaOf(api)), 'sessions.deleteExpired')?.run();

        expect(runs).toBe(1);
    });

    it('run beside the app jobs and stay out of them', () => {
        const { api } = defineConfig({
            ...config,
            routes: [],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            jobs: k.jobs({
                sendDigests: k.job({
                    schedule: '0 5 * * *',
                }),
            }),
            plugins: [sessions()],
        });

        expect(Object.keys(api.jobs ?? {})).toEqual(['sendDigests']);
        expect(flattenJobs(metaOf(api).jobs).map(({ jobKey, job: compiled }) => [jobKey, compiled.schedule])).toEqual([
            ['sendDigests', '0 5 * * *'],
            ['sessions.deleteExpired', '0 3 * * *'],
        ]);
    });

    it('move with the slug the app installs the plugin under', () => {
        const { api } = defineConfig({
            ...config,
            routes: [],
            jobRunner: {
                mode: 'http',
                identity: 'scheduler',
                transport: false,
            },
            plugins: [
                sessions({
                    slug: 'logins',
                }),
            ],
        });

        expect(flattenJobs(metaOf(api).jobs).map(({ jobKey }) => jobKey)).toEqual(['logins.deleteExpired']);
    });

    it('need a job runner', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    plugins: [sessions()],
                }).api
        ).toThrow('The jobs do not say how they run.');
    });

    it('need the job runner to name an identity', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    // @ts-expect-error `identity` is required when the endpoints are served
                    jobRunner: {
                        mode: 'http',
                        transport: false,
                    },
                    plugins: [sessions()],
                }).api
        ).toThrow('would let anyone trigger the jobs');
    });

    it('refuse an app job named like the plugin slug', () => {
        expect(
            () =>
                defineConfig({
                    ...config,
                    routes: [],
                    jobRunner: {
                        mode: 'http',
                        identity: 'scheduler',
                        transport: false,
                    },
                    jobs: k.jobs({
                        sessions: {
                            cleanup: k.job({
                                schedule: '0 4 * * *',
                            }),
                        },
                    }),
                    plugins: [sessions()],
                }).api
        ).toThrow("The job 'sessions' shares its name with the plugin installed under the slug 'sessions'");
    });
});
