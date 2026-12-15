import { z } from 'zod';
import { Kizuna } from './kizuna.js';
import { defineConfig } from './define-config.js';
import { definePlugin } from './plugin.js';

/**
 * One api with every part the test fetch replaces: two identities with roles,
 * a plugin and a job.
 */
interface Config {
    auth: {
        identities: {
            user: typeof user;
            member: typeof member;
        };
    };
}

const k = new Kizuna<Config>();

const user = k.identity
    .bearer({
        context: z.object({
            userId: z.string(),
        }),
    })
    .guard(() => ({
        userId: '1',
    }));

const permissions = Kizuna.permissions({
    workspace: ['read', 'delete'],
});

const member = k.identity
    .apiKey({
        name: 'x-workspace-token',
        in: 'header',
        context: z.object({
            workspaceUserId: z.string(),
        }),
        roles: Kizuna.roles(permissions, {
            admin: {
                workspace: ['read'],
            },
            owner: 'all',
        }),
    })
    .guard(() => ({
        workspaceUserId: '1',
        role: 'owner',
    }));

const emailPlugin = definePlugin({
    slug: 'email',
    setup: () => ({
        exports: {
            send: (to: string): string => `sent to ${to}`,
            from: (): string => 'hello@example.com',
        },
    }),
});

const jobs = k.jobs({
    users: {
        indexUser: k
            .job({
                input: z.object({
                    userId: z.string(),
                }),
            })
            .handler(() => {}),
    },
});

const routes = k.routes({
    getUser: k
        .route({
            method: 'GET',
            path: '/users/:id',
            auth: 'user',
            responses: {
                200: z.object({
                    id: z.string(),
                }),
            },
        })
        .handler(({ params }) => ({
            status: 200,
            body: {
                id: params.id,
            },
        })),
});

export const config = defineConfig({
    auth: {
        identities: {
            user,
            member,
        },
    },
    routes: [routes],
    plugins: [emailPlugin()],
    jobRunner: {
        mode: 'long-running',
        transport: false,
    },
    jobs,
});
