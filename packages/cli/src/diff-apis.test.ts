import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Kizuna, type AuthoredRoutes } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import { diffApis, diffSnapshots, formatChange, hasBreakingChange, type Change } from './diff-apis.js';
import { toSnapshot } from './snapshot.js';

const k = new Kizuna();

const ok = { 200: z.object({ id: z.string() }) };

const contractOf = (routes: AuthoredRoutes<never>) =>
    defineConfig({
        routes: [
            k.routes({
                users: routes,
            }),
        ],
    }).api;

const base = contractOf({
    getUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
    listUsers: { method: 'GET', path: '/users', responses: ok },
});

const summaries = (changes: Change[]) => changes.map((change) => change.summary);

describe('routes that come and go', () => {
    it('reports a removed route as breaking', () => {
        const after = contractOf({ listUsers: { method: 'GET', path: '/users', responses: ok } });
        const changes = diffApis(base, after);

        expect(changes[0]).toMatchObject({ level: 'breaking', key: 'users.getUser' });
        expect(summaries(changes)).toContain('GET /users/:id is gone');
    });

    it('reports a new route as added, not breaking', () => {
        const after = contractOf({
            getUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', responses: ok },
            archiveUser: { method: 'POST', path: '/users/:id/archive', responses: ok },
        });
        const changes = diffApis(base, after);

        expect(changes).toHaveLength(1);
        expect(changes[0]?.level).toBe('added');
        expect(hasBreakingChange(changes)).toBe(false);
    });
});

describe('a rename, which OpenAPI cannot see', () => {
    const renamed = () =>
        contractOf({
            fetchUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', responses: ok },
        });

    it('reads as a rename rather than a removal and an addition', () => {
        const changes = diffApis(base, renamed());

        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({
            level: 'changed',
            summary: 'users.getUser renamed to users.fetchUser',
        });
        expect(changes[0]?.detail).toContain('the HTTP surface does not');
    });

    it('breaks when clients are shipped as an SDK', () => {
        const changes = diffApis(base, renamed(), { dottedKeys: true });

        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ level: 'breaking', summary: 'users.getUser renamed to users.fetchUser' });
    });
});

describe('the shape of a route', () => {
    it('reports a moved path as breaking', () => {
        const after = contractOf({
            getUser: { method: 'GET', path: '/people/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', responses: ok },
        });

        expect(summaries(diffApis(base, after))).toContain('GET /users/:id moved to /people/:id');
    });

    it('reports a changed method as breaking', () => {
        const after = contractOf({
            getUser: { method: 'POST', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', responses: ok },
        });

        expect(summaries(diffApis(base, after))).toContain('/users/:id answers POST instead of GET');
    });

    it('reports a dropped status as breaking and a new one as changed', () => {
        const after = contractOf({
            getUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 410: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', responses: ok },
        });
        const changes = diffApis(base, after);

        expect(summaries(changes)).toContain('GET /users/:id no longer answers 404');
        expect(summaries(changes)).toContain('GET /users/:id can now answer 410');
        expect(changes.find((change) => change.summary.includes('no longer'))?.level).toBe('breaking');
        expect(changes.find((change) => change.summary.includes('can now'))?.level).toBe('changed');
    });

    it('reports a new deprecation and sunset as changed', () => {
        const after = contractOf({
            getUser: {
                method: 'GET',
                path: '/users/:id',
                deprecated: 'Use fetchUser.',
                sunset: '2027-01-01',
                responses: { ...ok, 404: z.object({ detail: z.string() }) },
            },
            listUsers: { method: 'GET', path: '/users', responses: ok },
        });
        const changes = diffApis(base, after);

        expect(summaries(changes)).toContain('GET /users/:id is now deprecated');
        expect(summaries(changes)).toContain('GET /users/:id sunsets on 2027-01-01');
        expect(hasBreakingChange(changes)).toBe(false);
    });
});

describe('content types', () => {
    const avatarRoutesOf = (contentType?: 'multipart/form-data') =>
        contractOf({
            uploadAvatar: {
                method: 'POST',
                path: '/avatar',
                ...(contentType === undefined
                    ? {}
                    : {
                          contentType,
                      }),
                body: z.object({
                    userId: z.string(),
                }),
                responses: ok,
            },
        });

    it('reports a changed content type as breaking', () => {
        const changes = diffApis(avatarRoutesOf(), avatarRoutesOf('multipart/form-data'));

        expect(changes).toEqual([
            {
                level: 'breaking',
                key: 'users.uploadAvatar',
                summary: 'POST /avatar takes multipart/form-data instead of application/json',
                detail: 'a caller still sending application/json gets a 415',
            },
        ]);
    });

    it('records no content type on a route without a body', () => {
        expect(toSnapshot(base).routes['users.getUser']).not.toHaveProperty('contentType');
    });

    it('says nothing when the older snapshot records no content type', () => {
        const before = toSnapshot(avatarRoutesOf());
        delete before.routes['users.uploadAvatar']!.contentType;

        expect(diffSnapshots(before, toSnapshot(avatarRoutesOf('multipart/form-data')))).toEqual([]);
    });

    const exportRoutesOf = (contentType: string) =>
        contractOf({
            exportUsers: {
                method: 'GET',
                path: '/users/export',
                responses: {
                    200: {
                        body: z.string(),
                        contentType,
                    },
                },
            },
        });

    it.each([
        ['application/json', 'text/csv'],
        ['text/csv', 'text/plain'],
        ['application/json', 'application/problem+json'],
        ['application/problem+json', 'application/json'],
        ['text/csv; charset=utf-8', 'text/csv'],
        ['text/csv; charset=utf-8', 'text/csv; charset=iso-8859-1'],
        ['text/csv; charset=utf-8', 'text/csv; header=present'],
    ])('reports a response that went from %s to %s as breaking', (was, now) => {
        expect(diffApis(exportRoutesOf(was), exportRoutesOf(now))).toEqual([
            {
                level: 'breaking',
                key: 'users.exportUsers',
                summary: `GET /users/export 200 is ${now} instead of ${was}`,
                detail: `a client that expects ${was} no longer gets it`,
            },
        ]);
    });

    it.each([
        ['text/csv', 'text/csv; charset=utf-8'],
        ['text/csv; header=present', 'text/csv; charset=utf-8; header=present'],
    ])('reports a response that went from %s to %s as changed', (was, now) => {
        expect(diffApis(exportRoutesOf(was), exportRoutesOf(now))).toEqual([
            {
                level: 'changed',
                key: 'users.exportUsers',
                summary: `GET /users/export 200 is ${now} instead of ${was}`,
            },
        ]);
    });

    it.each([
        ['text/csv;charset=utf-8', 'Text/CSV; charset="UTF-8"'],
        ['text/csv; charset=utf-8; header=present', 'text/csv; header=present; charset=utf-8'],
        ['application/json', 'application/json; charset=utf-8'],
        ['application/json; charset=utf-8', 'application/json'],
    ])('says nothing when a response went from %s to %s', (was, now) => {
        expect(diffApis(exportRoutesOf(was), exportRoutesOf(now))).toEqual([]);
    });

    it.each<[string, number, z.ZodType, string]>([
        ['a response', 200, z.string(), 'application/json'],
        ['a binary response', 200, z.instanceof(Uint8Array), 'application/octet-stream'],
    ])('records what %s is sent as when it declares no content type', (_, status, body, contentType) => {
        const routesOf = (response: z.ZodType | { body: z.ZodType; contentType: string }) =>
            contractOf({
                exportUsers: {
                    method: 'GET',
                    path: '/users/export',
                    responses: {
                        [status]: response,
                    },
                },
            });
        const undeclared = routesOf(body);
        const declared = routesOf({
            body,
            contentType,
        });

        expect(toSnapshot(undeclared).routes['users.exportUsers']!.responseContentTypes).toEqual({
            [status]: contentType,
        });
        expect(diffApis(undeclared, declared)).toEqual([]);
    });

    it('records no content type on an error response, which the error formatter decides', () => {
        const routesOf = (notFound: z.ZodType | { body: z.ZodType; contentType: string }) =>
            contractOf({
                exportUsers: {
                    method: 'GET',
                    path: '/users/export',
                    responses: {
                        200: z.string(),
                        404: notFound,
                    },
                },
            });
        const body = z.object({
            detail: z.string(),
        });
        const undeclared = routesOf(body);
        const declared = routesOf({
            body,
            contentType: 'application/json',
        });

        expect(toSnapshot(undeclared).routes['users.exportUsers']!.responseContentTypes).toEqual({
            200: 'application/json',
        });
        expect(diffApis(undeclared, declared)).toEqual([]);
    });
});

describe('schemas, compared field by field', () => {
    const withBody = contractOf({
        createUser: {
            method: 'POST',
            path: '/users',
            body: z.object({ name: z.string() }),
            responses: { 201: z.object({ id: z.string(), nickname: z.string() }) },
        },
    });

    it('reports a newly required request field as breaking', () => {
        const after = contractOf({
            createUser: {
                method: 'POST',
                path: '/users',
                body: z.object({ name: z.string(), organisationId: z.string() }),
                responses: { 201: z.object({ id: z.string(), nickname: z.string() }) },
            },
        });

        expect(summaries(diffApis(withBody, after))).toContain('POST /users body.organisationId is now required');
        expect(hasBreakingChange(diffApis(withBody, after))).toBe(true);
    });

    it('does not report an optional request field', () => {
        const after = contractOf({
            createUser: {
                method: 'POST',
                path: '/users',
                body: z.object({ name: z.string(), nickname: z.string().optional() }),
                responses: { 201: z.object({ id: z.string(), nickname: z.string() }) },
            },
        });

        expect(diffApis(withBody, after)).toEqual([]);
    });

    it('reports a removed response field as breaking', () => {
        const after = contractOf({
            createUser: {
                method: 'POST',
                path: '/users',
                body: z.object({ name: z.string() }),
                responses: { 201: z.object({ id: z.string() }) },
            },
        });

        expect(summaries(diffApis(withBody, after))).toContain('POST /users 201.nickname is gone');
    });

    it('reports a narrowed query param as breaking', () => {
        const before = contractOf({
            listUsers: { method: 'GET', path: '/users', query: z.object({ sort: z.string() }), responses: ok },
        });
        const after = contractOf({
            listUsers: {
                method: 'GET',
                path: '/users',
                query: z.object({ sort: z.enum(['name', 'createdAt']) }),
                responses: ok,
            },
        });

        expect(summaries(diffApis(before, after))).toContain('GET /users query.sort is enum instead of string');
    });

    it('reports a response field that can now be null as breaking', () => {
        const after = contractOf({
            createUser: {
                method: 'POST',
                path: '/users',
                body: z.object({
                    name: z.string(),
                }),
                responses: {
                    201: z.object({
                        id: z.string(),
                        nickname: z.string().nullable(),
                    }),
                },
            },
        });

        expect(summaries(diffApis(withBody, after))).toContain('POST /users 201.nickname can now be null');
        expect(hasBreakingChange(diffApis(withBody, after))).toBe(true);
    });
});

describe('what a document cannot carry', () => {
    const withJob = defineConfig({
        routes: [k.routes({ listUsers: k.route({ method: 'GET', path: '/users', responses: ok }) })],
        jobs: k.jobs({
            reconcile: {
                description: 'Reconciles invoices',
                input: z.object({ month: z.string() }),
            },
        }),
        jobRunner: {
            mode: 'long-running',
            transport: false,
        },
    }).api;

    const withoutJob = defineConfig({
        routes: [k.routes({ listUsers: k.route({ method: 'GET', path: '/users', responses: ok }) })],
    }).api;

    it('says nothing about jobs until they are tracked', () => {
        expect(diffApis(withJob, withoutJob)).toEqual([]);
    });

    it('reports a removed job key as breaking once they are', () => {
        const changes = diffApis(withJob, withoutJob, { jobs: true });

        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ level: 'breaking', key: 'reconcile' });
        expect(changes[0]?.detail).toContain('POST /jobs/run');
    });
});

describe('reporting', () => {
    it('puts breaking changes first', () => {
        const after = contractOf({
            listUsers: { method: 'GET', path: '/users', responses: ok },
            archiveUser: { method: 'POST', path: '/users/:id/archive', responses: ok },
        });

        expect(diffApis(base, after).map((change) => change.level)).toEqual(['breaking', 'added']);
    });

    it('reads as a block with the cost underneath', () => {
        const after = contractOf({ listUsers: { method: 'GET', path: '/users', responses: ok } });

        expect(formatChange(diffApis(base, after)[0]!)).toBe('BREAKING GET /users/:id is gone\n         GET /users/:id no longer exists');
    });

    it('says nothing when nothing changed', () => {
        expect(diffApis(base, base)).toEqual([]);
        expect(hasBreakingChange([])).toBe(false);
    });
});

describe('hidden routes', () => {
    it('reports a route becoming hidden as breaking', () => {
        const after = contractOf({
            getUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', hidden: true, responses: ok },
        });
        const changes = diffApis(base, after);

        expect(changes).toContainEqual(
            expect.objectContaining({
                level: 'breaking',
                key: 'users.listUsers',
                summary: 'GET /users is now hidden',
            })
        );
    });

    it('reports a route no longer hidden as added', () => {
        const hidden = contractOf({
            getUser: { method: 'GET', path: '/users/:id', responses: { ...ok, 404: z.object({ detail: z.string() }) } },
            listUsers: { method: 'GET', path: '/users', hidden: true, responses: ok },
        });
        const changes = diffApis(hidden, base);

        expect(changes).toContainEqual(
            expect.objectContaining({
                level: 'added',
                key: 'users.listUsers',
            })
        );
    });
});
