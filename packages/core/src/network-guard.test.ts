import { describe, expect, test } from 'vitest';
import { hostname, networkInterfaces } from 'node:os';
import { addressOf, isThisMachine } from './network-guard.js';

describe('addressOf', () => {
    const options = {
        host: 'api.example.com',
        port: 443,
    };

    test.each([
        ['options', [options]],
        ['the arguments net.connect normalizes', [[options, null]]],
        ['the null path of an HTTP agent', [{ ...options, path: null }]],
        ['a port and a host', [443, 'api.example.com']],
    ])('reads %s', (_name, args) => {
        expect(addressOf(args)).toEqual(options);
    });

    test.each([
        ['options', [{ port: 5432 }]],
        ['a port', [5432]],
        ['a port and a callback', [5432, () => {}]],
    ])('reads %s without a host as localhost', (_name, args) => {
        expect(addressOf(args)).toEqual({
            host: 'localhost',
            port: 5432,
        });
    });

    test.each([
        ['options', [{ path: '/tmp/.s.PGSQL.5432' }]],
        ['a path', ['/tmp/.s.PGSQL.5432']],
    ])('answers undefined for a Unix socket in %s', (_name, args) => {
        expect(addressOf(args)).toBeUndefined();
    });
});

describe('isThisMachine', () => {
    const ownAddresses = Object.values(networkInterfaces()).flatMap((addresses) => addresses?.map(({ address }) => address) ?? []);

    test.each([
        'localhost',
        'LOCALHOST',
        'api.localhost',
        '127.0.0.1',
        '127.1.2.3',
        '0.0.0.0',
        '::1',
        '[::1]',
        '::ffff:127.0.0.1',
        hostname(),
    ])('%s is', (host) => {
        expect(isThisMachine(host)).toBe(true);
    });

    test('every address of its own network cards is', () => {
        expect(ownAddresses.filter((address) => !isThisMachine(address))).toEqual([]);
    });

    test.each(['api.example.com', 'localhost.example.com', 'notlocalhost', '192.0.2.1', '2001:db8::1', '::ffff:192.0.2.1'])(
        '%s is not',
        (host) => {
            expect(isThisMachine(host)).toBe(false);
        }
    );
});
