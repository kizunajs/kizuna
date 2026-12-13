import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isStringHeader, mergeHeaderFields, uniqueNames } from './generator-utils.js';

describe('uniqueNames', () => {
    it('puts `_` in front of a name an earlier one took, as often as it takes', () => {
        expect(uniqueNames(['name', 'name', 'name', 'createdAt'])).toEqual(['name', '_name', '__name', 'createdAt']);
    });

    it('returns a list with no clash as it was', () => {
        expect(uniqueNames(['name', 'createdAt'])).toEqual(['name', 'createdAt']);
    });
});

describe('mergeHeaderFields', () => {
    it('keeps a header required when every status declares it required', () => {
        const requestId = {
            name: 'xRequestId',
            optional: false,
        };
        expect(mergeHeaderFields([[requestId], [requestId]])).toEqual([requestId]);
    });

    it('makes a header optional when one status leaves it out', () => {
        const requestId = {
            name: 'xRequestId',
            optional: false,
        };
        const location = {
            name: 'location',
            optional: false,
        };
        expect(mergeHeaderFields([[requestId], [location], []])).toEqual([
            {
                name: 'xRequestId',
                optional: true,
            },
            {
                name: 'location',
                optional: true,
            },
        ]);
    });

    it('makes a header optional when one status declares it optional', () => {
        expect(
            mergeHeaderFields([
                [
                    {
                        name: 'xRequestId',
                        optional: false,
                    },
                ],
                [
                    {
                        name: 'xRequestId',
                        optional: true,
                    },
                ],
            ])
        ).toEqual([
            {
                name: 'xRequestId',
                optional: true,
            },
        ]);
    });
});

describe('isStringHeader', () => {
    it('reads text, dates and enum values as strings', () => {
        expect(isStringHeader(z.string())).toBe(true);
        expect(isStringHeader(z.iso.datetime().optional())).toBe(true);
        expect(isStringHeader(z.enum(['open', 'done']))).toBe(true);
    });

    it('parses numbers and booleans from the text', () => {
        expect(isStringHeader(z.int())).toBe(false);
        expect(isStringHeader(z.number().optional())).toBe(false);
        expect(isStringHeader(z.boolean())).toBe(false);
    });
});
