import { expressAdapter } from '@kizunajs/express';
import { z } from 'zod';
import { Kizuna, defineConfig } from 'kizunajs';

interface Config {
    auth: {
        identities: {
            member: typeof memberIdentity;
        };
    };
}

const k = new Kizuna<Config>();

export const accessPermissions = Kizuna.permissions({
    workspace: ['read', 'delete'],
    invite: ['send', 'cancel'],
});

export const accessRoles = Kizuna.roles(accessPermissions, {
    member: {
        workspace: ['read'],
    },
    admin: {
        workspace: ['read'],
        invite: ['send', 'cancel'],
    },
    owner: 'all',
});

/**
 * The bearer token each role signs in with.
 */
export const tokenOf = {
    member: 'tok_member',
    admin: 'tok_admin',
    owner: 'tok_owner',
};

const memberIdentity = k.identity
    .bearer({
        context: z.object({
            userId: z.string(),
        }),
        roles: accessRoles,
    })
    .guard(({ bearer, deny }) => {
        const role = accessRoles.names.find((candidate) => tokenOf[candidate] === bearer?.token);
        if (role === undefined) {
            return deny({
                status: 401,
                body: {
                    detail: 'Unauthorized',
                },
            });
        }
        return {
            userId: '1',
            role,
        };
    });

const Done = z.object({
    done: z.boolean(),
});

export const accessContract = defineConfig({
    adapter: expressAdapter(),
    auth: {
        identities: {
            member: memberIdentity,
        },
    },
    routes: [
        k.routes({
            health: {
                check: k
                    .route({
                        method: 'GET',
                        path: '/health',
                        auth: false,
                        responses: {
                            200: Done,
                        },
                    })
                    .handler(() => ({
                        status: 200,
                        body: {
                            done: true,
                        },
                    })),
            },
            workspace: {
                getWorkspace: k
                    .route({
                        method: 'GET',
                        path: '/workspace',
                        auth: 'member',
                        responses: {
                            200: Done,
                        },
                    })
                    .handler(() => ({
                        status: 200,
                        body: {
                            done: true,
                        },
                    })),
                deleteWorkspace: k
                    .route({
                        method: 'DELETE',
                        path: '/workspace',
                        auth: {
                            identity: 'member',
                            requires: {
                                workspace: ['delete'],
                            },
                        },
                        responses: {
                            200: Done,
                        },
                    })
                    .handler(() => ({
                        status: 200,
                        body: {
                            done: true,
                        },
                    })),
                transfer: k
                    .route({
                        method: 'POST',
                        path: '/workspace/transfer',
                        auth: {
                            identity: 'member',
                            roles: 'owner',
                        },
                        responses: {
                            200: Done,
                        },
                    })
                    .handler(() => ({
                        status: 200,
                        body: {
                            done: true,
                        },
                    })),
                invites: {
                    sendInvite: k
                        .route({
                            method: 'POST',
                            path: '/workspace/invites',
                            auth: {
                                identity: 'member',
                                requires: {
                                    invite: ['send'],
                                },
                            },
                            responses: {
                                200: Done,
                            },
                        })
                        .handler(() => ({
                            status: 200,
                            body: {
                                done: true,
                            },
                        })),
                    cancelInvite: k
                        .route({
                            method: 'DELETE',
                            path: '/workspace/invites',
                            auth: {
                                identity: 'member',
                                roles: ['admin', 'owner'],
                                requires: {
                                    invite: ['cancel'],
                                },
                            },
                            responses: {
                                200: Done,
                            },
                        })
                        .handler(() => ({
                            status: 200,
                            body: {
                                done: true,
                            },
                        })),
                },
            },
        }),
    ],
}).api;
