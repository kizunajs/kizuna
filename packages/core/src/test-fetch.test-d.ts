import { expectTypeOf, test } from 'vitest';
import { createTestFetch } from './test-fetch.js';
import { config } from './test-fetch.fixture.js';

test('a client takes it as its fetch', () => {
    expectTypeOf(createTestFetch(config.api)).toExtend<typeof fetch>();
});

test('as takes a declared identity and what its guard returns', () => {
    createTestFetch(config.api, {
        as: {
            user: {
                userId: '1',
            },
            member: {
                workspaceUserId: '1',
                role: 'admin',
            },
        },
    });
    createTestFetch(config.api, {
        as: {
            // @ts-expect-error no identity named admin
            admin: {},
        },
    });
    createTestFetch(config.api, {
        as: {
            member: {
                workspaceUserId: '1',
                // @ts-expect-error guest is not a declared role
                role: 'guest',
            },
        },
    });
    createTestFetch(config.api, {
        as: {
            user: {
                // @ts-expect-error userId is a string
                userId: 1,
            },
        },
    });
});

test('plugins and jobs take the shape of what they replace', () => {
    createTestFetch(config.api, {
        plugins: {
            email: {
                send: (to) => to,
            },
        },
        jobs: {
            users: {
                indexUser: {
                    queue: async () => {},
                },
            },
        },
    });
    createTestFetch(config.api, {
        plugins: {
            email: {
                // @ts-expect-error send is a function
                send: 1,
            },
        },
    });
    createTestFetch(config.api, {
        jobs: {
            users: {
                // @ts-expect-error no job named sendGoodbye
                sendGoodbye: {},
            },
        },
    });
});
