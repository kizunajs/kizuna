import express from 'express';
import { expressAdapter } from '@kizunajs/express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Kizuna } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import type { ApiDefinition } from 'kizunajs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startJobsDevRunner, type JobsDevRunner } from 'kizunajs/jobs';

interface Config {
    adapter: ReturnType<typeof expressAdapter>;
    auth: {
        identities: {
            scheduler: typeof scheduler;
        };
    };
}

const k = new Kizuna<Config>();

const scheduler = k.identity.bearer({}).guard(({ bearer, deny }) => {
    if (bearer?.token !== 'cron-secret')
        return deny({
            status: 401,
            body: {
                detail: 'Unauthorized',
            },
        });
});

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
});

const jobs = k.jobs({
    everyMinute: k
        .job({
            schedule: '* * * * *',
            result: z.object({
                ran: z.boolean(),
            }),
        })
        .handler(() => {
            ran();
            return {
                status: 200,
                body: {
                    ran: true,
                },
            };
        }),
    never: k
        .job({
            schedule: '0 0 30 2 *',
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

const ran = vi.fn();

const startServer = async (): Promise<{ httpServer: Server; baseUrl: string }> => {
    const api = contract;
    const app = express();
    app.use(express.json());
    api.mount(app);
    const httpServer = createHttpServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    const { port } = httpServer.address() as AddressInfo;
    return {
        httpServer,
        baseUrl: `http://localhost:${port}`,
    };
};

let runner: JobsDevRunner | undefined;
let httpServer: Server | undefined;

afterEach(async () => {
    runner?.stop();
    runner = undefined;
    if (httpServer) {
        await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
        httpServer = undefined;
    }
    ran.mockClear();
});

const silentLogger = {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
};

describe('startJobsDevRunner', () => {
    it('ticks the dispatch endpoint against the running server', async () => {
        const started = await startServer();
        httpServer = started.httpServer;
        runner = startJobsDevRunner(contract as unknown as ApiDefinition, {
            baseUrl: started.baseUrl,
            secret: 'cron-secret',
            logger: silentLogger,
        });
        expect(await runner.trigger()).toEqual({
            status: 200,
        });
        expect(ran).toHaveBeenCalledTimes(1);
    });

    it('surfaces the guard rejection when the secret is wrong', async () => {
        const started = await startServer();
        httpServer = started.httpServer;
        runner = startJobsDevRunner(contract as unknown as ApiDefinition, {
            baseUrl: started.baseUrl,
            secret: 'wrong',
            logger: silentLogger,
        });
        expect(await runner.trigger()).toEqual({
            status: 401,
        });
        expect(ran).not.toHaveBeenCalled();
    });

    it('warns that ticks are not durable', async () => {
        const started = await startServer();
        httpServer = started.httpServer;
        const logger = {
            log: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        };
        runner = startJobsDevRunner(contract as unknown as ApiDefinition, {
            baseUrl: started.baseUrl,
            logger,
        });
        expect(logger.warn.mock.calls.flat().join(' ')).toContain('missed while the process is down');
    });

    it('warns when started with NODE_ENV=production', async () => {
        const started = await startServer();
        httpServer = started.httpServer;
        const previous = process.env.NODE_ENV;
        vi.stubEnv('NODE_ENV', 'production');
        const logger = {
            log: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        };
        try {
            runner = startJobsDevRunner(contract as unknown as ApiDefinition, {
                baseUrl: started.baseUrl,
                logger,
            });
        } finally {
            vi.stubEnv('NODE_ENV', previous ?? 'test');
        }
        expect(logger.warn.mock.calls.flat().join(' ')).toContain('Use your platform scheduler in production');
    });

    it('refuses an api that mounts no job endpoints', () => {
        const { api } = defineConfig({
            ...config,
            adapter: expressAdapter(),
            jobRunner: {
                mode: 'long-running',
                transport: false,
            },
            routes: [routes],
            jobs,
        });
        expect(() =>
            startJobsDevRunner(api as unknown as ApiDefinition, {
                baseUrl: 'http://localhost:8000',
                logger: silentLogger,
            })
        ).toThrow('Run the schedules in this process with `startJobs` instead.');
    });

    it('ticks on the interval', async () => {
        const started = await startServer();
        httpServer = started.httpServer;
        const onTick = vi.fn();
        runner = startJobsDevRunner(contract as unknown as ApiDefinition, {
            baseUrl: started.baseUrl,
            secret: 'cron-secret',
            intervalMs: 20,
            logger: silentLogger,
            onTick,
        });
        await vi.waitFor(() => expect(onTick).toHaveBeenCalled());
        expect(onTick.mock.calls[0]?.[0]).toEqual({
            status: 200,
        });
    });
});
