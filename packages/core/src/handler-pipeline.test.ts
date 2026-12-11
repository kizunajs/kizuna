import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FileSchema } from './binary.js';
import { validateRequest } from './handler-pipeline.js';
import type { RouteDefinition } from './types.js';

const makeRoute = (overrides: Partial<RouteDefinition>): RouteDefinition => ({
    method: 'GET',
    path: '/test',
    responses: {
        200: z.object({
            ok: z.boolean(),
        }),
    },
    ...overrides,
});

describe('query coercion', () => {
    it('coerces string to number', () => {
        const route = makeRoute({
            query: z.object({
                page: z.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: '3',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                page: 3,
            });
        }
    });

    it('coerces string to int', () => {
        const route = makeRoute({
            query: z.object({
                limit: z.int(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                limit: '10',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                limit: 10,
            });
        }
    });

    it('coerces string to boolean', () => {
        const route = makeRoute({
            query: z.object({
                active: z.boolean(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                active: 'true',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                active: true,
            });
        }
    });

    it('coerces "false" string to boolean false', () => {
        const route = makeRoute({
            query: z.object({
                verbose: z.boolean(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                verbose: 'false',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                verbose: false,
            });
        }
    });

    it('coerces array of number strings', () => {
        const route = makeRoute({
            query: z.object({
                ids: z.array(z.number()),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                ids: ['3', '5', '7'],
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                ids: [3, 5, 7],
            });
        }
    });

    it('coerces array of boolean strings', () => {
        const route = makeRoute({
            query: z.object({
                flags: z.array(z.boolean()),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                flags: ['true', 'false'],
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                flags: [true, false],
            });
        }
    });

    it('coerces through optional wrapper', () => {
        const route = makeRoute({
            query: z.object({
                page: z.number().optional(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: '5',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                page: 5,
            });
        }
    });

    it('coerces through default wrapper', () => {
        const route = makeRoute({
            query: z.object({
                page: z.number().default(1),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: '2',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                page: 2,
            });
        }
    });

    it('coerces through nullable wrapper', () => {
        const route = makeRoute({
            query: z.object({
                count: z.number().nullable(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                count: '42',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                count: 42,
            });
        }
    });

    it('does not coerce NaN-producing strings to number', () => {
        const route = makeRoute({
            query: z.object({
                page: z.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: 'notanumber',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(false);
    });

    it('leaves string fields unchanged', () => {
        const route = makeRoute({
            query: z.object({
                search: z.string(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                search: 'hello',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                search: 'hello',
            });
        }
    });

    it('leaves enum fields unchanged', () => {
        const route = makeRoute({
            query: z.object({
                status: z.enum(['active', 'inactive']),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                status: 'active',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                status: 'active',
            });
        }
    });

    it('passes through unknown fields', () => {
        const route = makeRoute({
            query: z.object({
                page: z.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: '1',
                extra: 'stuff',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
    });

    it('coerces ISO string to date', () => {
        const route = makeRoute({
            query: z.object({
                from: z.date(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                from: '2026-01-02T03:04:05.000Z',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                from: new Date('2026-01-02T03:04:05.000Z'),
            });
        }
    });

    it('does not coerce invalid date strings', () => {
        const route = makeRoute({
            query: z.object({
                from: z.date(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                from: 'not-a-date',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(false);
    });

    it('coerces string to bigint', () => {
        const route = makeRoute({
            query: z.object({
                cursor: z.bigint(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                cursor: '90071992547409929',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                cursor: 90071992547409929n,
            });
        }
    });

    it('does not coerce invalid bigint strings', () => {
        const route = makeRoute({
            query: z.object({
                cursor: z.bigint(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                cursor: '1.5',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(false);
    });

    it('coerces array of date and bigint strings', () => {
        const route = makeRoute({
            query: z.object({
                dates: z.array(z.date()),
                ids: z.array(z.bigint()),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                dates: ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'],
                ids: ['1', '2'],
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                dates: [new Date('2026-01-01T00:00:00.000Z'), new Date('2026-02-01T00:00:00.000Z')],
                ids: [1n, 2n],
            });
        }
    });

    it('is backward-compatible with z.coerce.number()', () => {
        const route = makeRoute({
            query: z.object({
                page: z.coerce.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {
                page: '3',
            },
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.query).toEqual({
                page: 3,
            });
        }
    });
});

describe('params coercion', () => {
    it('coerces path param string to number', () => {
        const route = makeRoute({
            path: '/items/:id',
            pathParams: z.object({
                id: z.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {
                id: '42',
            },
            query: {},
            body: undefined,
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.params).toEqual({
                id: 42,
            });
        }
    });
});

describe('headers coercion', () => {
    it('coerces header value to number', () => {
        const route = makeRoute({
            headers: z.object({
                'x-page-size': z.number(),
            }),
        });
        const result = validateRequest(route, {
            params: {},
            query: {},
            body: undefined,
            headers: {
                'x-page-size': '25',
            },
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.headers).toEqual({
                'x-page-size': 25,
            });
        }
    });
});

describe('form body coercion', () => {
    const contentTypes = ['multipart/form-data', 'application/x-www-form-urlencoded'] as const;

    const validateBody = (contentType: RouteDefinition['contentType'], schema: z.ZodType, body: unknown) =>
        validateRequest(
            makeRoute({
                method: 'POST',
                contentType,
                body: schema,
            }),
            {
                params: {},
                query: {},
                headers: {},
                body,
            }
        );

    it.each(contentTypes)('reads a lone value as a one-item list in %s', (contentType) => {
        const result = validateBody(
            contentType,
            z.object({
                tags: z.array(z.string()),
            }),
            {
                tags: 'work',
            }
        );
        expect(result).toMatchObject({
            ok: true,
            parsed: {
                body: {
                    tags: ['work'],
                },
            },
        });
    });

    it('reads a lone file as a one-item list and leaves a missing list out', () => {
        const schema = z.object({
            photos: z.array(FileSchema).optional(),
        });
        const photo = new File(['photo'], 'photo.png');
        const one = validateBody('multipart/form-data', schema, {
            photos: photo,
        });
        expect(one.ok && one.parsed.body).toEqual({
            photos: [photo],
        });
        const none = validateBody('multipart/form-data', schema, {});
        expect(none.ok && none.parsed.body).toEqual({});
    });

    it.each(contentTypes)('coerces text to the declared type in %s', (contentType) => {
        const result = validateBody(
            contentType,
            z.object({
                priority: z.number(),
                urgent: z.boolean(),
            }),
            {
                priority: '2',
                urgent: 'false',
            }
        );
        expect(result).toMatchObject({
            ok: true,
            parsed: {
                body: {
                    priority: 2,
                    urgent: false,
                },
            },
        });
    });

    it('refuses a lone value for a list in a JSON body', () => {
        const result = validateBody(
            undefined,
            z.object({
                tags: z.array(z.string()),
            }),
            {
                tags: 'work',
            }
        );
        expect(result.ok).toBe(false);
    });
});

describe('a JSON body is not coerced', () => {
    it('does not coerce body values', () => {
        const route = makeRoute({
            method: 'POST',
            body: z.object({
                count: z.number(),
            }),
            responses: {
                200: z.object({
                    ok: z.boolean(),
                }),
            },
        });
        const result = validateRequest(route, {
            params: {},
            query: {},
            body: {
                count: 5,
            },
            headers: {},
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.parsed.body).toEqual({
                count: 5,
            });
        }
    });

    it('fails when body has string where number is expected', () => {
        const route = makeRoute({
            method: 'POST',
            body: z.object({
                count: z.number(),
            }),
            responses: {
                200: z.object({
                    ok: z.boolean(),
                }),
            },
        });
        const result = validateRequest(route, {
            params: {},
            query: {},
            body: {
                count: '5',
            },
            headers: {},
        });
        expect(result.ok).toBe(false);
    });
});
