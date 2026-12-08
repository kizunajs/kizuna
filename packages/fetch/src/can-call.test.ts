import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { z } from 'zod';
import { Kizuna, defineConfig } from 'kizunajs';
import type { Server, AddressInfo } from 'node:net';
import { accessContract, accessRoles, tokenOf } from './access.fixture.js';
import { canCall, createClient, type API, type Caller, type Client, type RouteKey } from './generated/access.js';
import { generateFetchClient } from './generator.js';
import { apiContract } from './api.fixture.js';

const callerOf = (role: API.Role): Caller => ({
    roles: [role],
    permissions: accessRoles.of(role),
});

describe('canCall', () => {
    it('lets anyone call a public route or one any member may call', () => {
        expect(canCall({}, 'health.check')).toBe(true);
        expect(canCall(callerOf('member'), 'workspace.getWorkspace')).toBe(true);
    });

    it('needs every permission a route requires', () => {
        expect(canCall(callerOf('member'), 'workspace.invites.sendInvite')).toBe(false);
        expect(canCall(callerOf('admin'), 'workspace.invites.sendInvite')).toBe(true);
    });

    it('needs one of the roles a route accepts', () => {
        expect(canCall(callerOf('admin'), 'workspace.transfer')).toBe(false);
        expect(canCall(callerOf('owner'), 'workspace.transfer')).toBe(true);
    });

    it('needs both the role and the permissions when a route names both', () => {
        expect(
            canCall(
                {
                    roles: ['member'],
                    permissions: ['invite:cancel'],
                },
                'workspace.invites.cancelInvite'
            )
        ).toBe(false);
        expect(canCall(callerOf('admin'), 'workspace.invites.cancelInvite')).toBe(true);
    });

    it('says no to a caller that holds nothing', () => {
        expect(canCall({}, 'workspace.deleteWorkspace')).toBe(false);
        expect(canCall({}, 'workspace.transfer')).toBe(false);
    });
});

describe('canCall agrees with the server', () => {
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        accessContract.mount(app);
        await new Promise<void>((resolve) => {
            server = app.listen(0, () => resolve());
        });
        baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    });

    afterAll(() => {
        server?.close();
    });

    const callOf: Record<RouteKey, (client: Client) => Promise<{ status: number }>> = {
        'health.check': (client) => client.health.check(),
        'workspace.getWorkspace': (client) => client.workspace.getWorkspace(),
        'workspace.deleteWorkspace': (client) => client.workspace.deleteWorkspace(),
        'workspace.transfer': (client) => client.workspace.transfer(),
        'workspace.invites.sendInvite': (client) => client.workspace.invites.sendInvite(),
        'workspace.invites.cancelInvite': (client) => client.workspace.invites.cancelInvite(),
    };

    for (const role of accessRoles.names) {
        for (const [route, call] of Object.entries(callOf)) {
            it(`${role} on ${route}`, async () => {
                const client = createClient({
                    baseUrl,
                    baseHeaders: {
                        authorization: `Bearer ${tokenOf[role]}`,
                    },
                });
                const result = await call(client);
                expect(result.status === 200).toBe(canCall(callerOf(role), route as RouteKey));
            });
        }
    }
});

describe('an API without roles', () => {
    it('gets no canCall', () => {
        const source = generateFetchClient(apiContract);
        expect(source).not.toContain('canCall');
        expect(source).not.toContain('export type RouteKey');
    });
});

describe('a model named like the access types', () => {
    it('throws, naming the model', () => {
        const k = new Kizuna();
        const RoleSchema = Kizuna.model({
            title: 'Role',
            schema: z.object({
                name: z.string(),
            }),
        });
        const member = k.identity
            .bearer({
                context: z.object({
                    userId: z.string(),
                }),
                roles: accessRoles,
            })
            .guard(() => ({
                userId: '1',
                role: 'member',
            }));
        const contract = defineConfig({
            auth: {
                identities: {
                    member,
                },
            },
            routes: [
                k.routes({
                    listRoles: k.route({
                        method: 'GET',
                        path: '/roles',
                        auth: false,
                        responses: {
                            200: z.array(RoleSchema),
                        },
                    }),
                }),
            ],
        }).api;
        expect(() => generateFetchClient(contract)).toThrow("a model is named 'Role'");
    });
});
