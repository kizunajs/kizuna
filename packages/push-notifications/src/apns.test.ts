import { generateKeyPairSync, verify } from 'node:crypto';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApnsSender, type ApnsSenderSettings } from './apns.js';
import type { ApnsDevice } from './devices.js';

type ServerAnswer =
    | {
          status: number;
          headers?: Record<string, string>;
          body?: unknown;
      }
    | {
          hang: true;
      }
    | {
          reset: number;
      };

interface ReceivedRequest {
    headers: http2.IncomingHttpHeaders;
    body: string;
}

const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
});

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const startAppleServer = async () => {
    const answers: ServerAnswer[] = [];
    const received: ReceivedRequest[] = [];
    const sessions = new Set<http2.ServerHttp2Session>();
    let connections = 0;
    const server = http2.createServer();
    server.on('session', (session) => {
        connections += 1;
        sessions.add(session);
        session.on('close', () => sessions.delete(session));
    });
    server.on('stream', (stream, headers) => {
        let body = '';
        stream.on('error', () => undefined);
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string) => {
            body += chunk;
        });
        stream.on('end', () => {
            received.push({
                headers,
                body,
            });
            const answer = answers.shift() ?? {
                status: 200,
                headers: {
                    'apns-id': 'default-id',
                },
            };
            if ('hang' in answer) return;
            if ('reset' in answer) {
                stream.close(answer.reset);
                return;
            }
            stream.respond({
                ':status': answer.status,
                ...answer.headers,
            });
            stream.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const close = async () => {
        for (const session of sessions) session.destroy();
        await new Promise((resolve) => server.close(resolve));
    };
    cleanups.push(close);
    return {
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        answers,
        received,
        sessions,
        connections: () => connections,
        close,
    };
};

const startApple = async (settings: Pick<ApnsSenderSettings, 'timeoutMilliseconds'> = {}) => {
    const sandbox = await startAppleServer();
    const production = await startAppleServer();
    let now = 1_700_000_000_000;
    const sender = createApnsSender(
        {
            teamId: 'TEAM',
            keyId: 'KEY',
            privateKey,
        },
        {
            origins: {
                sandbox: sandbox.origin,
                production: production.origin,
            },
            now: () => now,
            ...settings,
        }
    );
    cleanups.push(() => sender.close());
    return {
        sender,
        sandbox,
        production,
        advance: (milliseconds: number) => {
            now += milliseconds;
        },
        now: () => now,
    };
};

const deviceIn = (environment: ApnsDevice['environment'] = 'sandbox', bundleId = 'com.example.tasks'): ApnsDevice => ({
    provider: 'apns',
    token: 'abc123',
    environment,
    bundleId,
});

const notification = {
    body: 'Write the release notes',
};

const tokenOf = (request: ReceivedRequest): string => String(request.headers.authorization).replace(/^bearer /, '');

const decodeSegment = (segment: string): unknown => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

const minutes = (count: number): number => count * 60 * 1000;

describe('APNs sender', () => {
    it('posts to /3/device/<token> with the APNs headers and a bearer token', async () => {
        const { sender, sandbox } = await startApple();
        await sender.send(deviceIn('sandbox', 'com.example.tasks.dev'), notification);

        const { headers } = sandbox.received[0]!;
        expect(headers).toMatchObject({
            ':method': 'POST',
            ':path': '/3/device/abc123',
            'apns-topic': 'com.example.tasks.dev',
            'apns-push-type': 'alert',
            'apns-priority': '10',
        });
        expect(headers.authorization).toMatch(/^bearer \S+$/);
    });

    it('sends the alert, the sound and the data as the body', async () => {
        const { sender, sandbox } = await startApple();
        await sender.send(deviceIn(), {
            title: 'New task',
            body: 'Write the release notes',
            data: {
                taskId: 'task_1',
            },
        });

        expect(JSON.parse(sandbox.received[0]!.body)).toEqual({
            aps: {
                alert: {
                    title: 'New task',
                    body: 'Write the release notes',
                },
                sound: 'default',
            },
            taskId: 'task_1',
        });
    });

    it('sends the thread id inside aps', async () => {
        const { sender, sandbox } = await startApple();
        await sender.send(deviceIn(), {
            title: 'New comment',
            body: 'Looks good to me',
            threadId: 'task-1',
        });

        expect(JSON.parse(sandbox.received[0]!.body)).toEqual({
            aps: {
                alert: {
                    title: 'New comment',
                    body: 'Looks good to me',
                },
                sound: 'default',
                'thread-id': 'task-1',
            },
        });
    });

    it('keeps aps when the data has a key of that name', async () => {
        const { sender, sandbox } = await startApple();
        await sender.send(deviceIn(), {
            body: 'Write the release notes',
            data: {
                aps: 'overwritten',
            },
        });

        expect(JSON.parse(sandbox.received[0]!.body).aps).toEqual({
            alert: {
                body: 'Write the release notes',
            },
            sound: 'default',
        });
    });

    it('signs an ES256 token with the key id, the team id and the time it was made', async () => {
        const { sender, sandbox, now } = await startApple();
        await sender.send(deviceIn(), notification);

        const [header, claims, signature] = tokenOf(sandbox.received[0]!).split('.') as [string, string, string];
        expect(decodeSegment(header)).toEqual({
            alg: 'ES256',
            kid: 'KEY',
        });
        expect(decodeSegment(claims)).toEqual({
            iss: 'TEAM',
            iat: Math.floor(now() / 1000),
        });
        expect(
            verify(
                'sha256',
                Buffer.from(`${header}.${claims}`),
                {
                    key: publicKey,
                    dsaEncoding: 'ieee-p1363',
                },
                Buffer.from(signature, 'base64url')
            )
        ).toBe(true);
    });

    it('sends sandbox and production devices to their own host with the same token', async () => {
        const { sender, sandbox, production } = await startApple();
        await sender.send(deviceIn('sandbox'), notification);
        await sender.send(deviceIn('production'), notification);

        expect(sandbox.received).toHaveLength(1);
        expect(production.received).toHaveLength(1);
        expect(tokenOf(production.received[0]!)).toBe(tokenOf(sandbox.received[0]!));
    });

    it('keeps the token for 50 minutes, then makes a new one', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(50) - 1);
        await sender.send(deviceIn(), notification);
        advance(1);
        await sender.send(deviceIn(), notification);

        const [first, second, third] = sandbox.received.map(tokenOf);
        expect(second).toBe(first);
        expect(third).not.toBe(first);
    });

    it('answers sent with the apns-id on 200', async () => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            status: 200,
            headers: {
                'apns-id': 'id-1',
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'sent',
            id: 'id-1',
        });
    });

    it.each([
        [410, 'Unregistered'],
        [410, 'ExpiredToken'],
    ])('answers unregistered on %i %s', async (status, reason) => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            status,
            body: {
                reason,
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'unregistered',
            reason,
        });
    });

    it.each([
        [400, 'BadDeviceToken'],
        [400, 'DeviceTokenNotForTopic'],
        [400, 'BadTopic'],
        [400, 'PayloadTooLarge'],
        [403, 'TopicDisallowed'],
        [404, 'BadPath'],
    ])('answers failed on %i %s, which sending again would not change', async (status, reason) => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            status,
            body: {
                reason,
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'failed',
            reason,
        });
    });

    it.each(['ExpiredProviderToken', 'InvalidProviderToken'])(
        'makes a new token older than 20 minutes on 403 %s and sends again',
        async (reason) => {
            const { sender, sandbox, advance } = await startApple();
            await sender.send(deviceIn(), notification);
            advance(minutes(20));
            sandbox.answers.push(
                {
                    status: 403,
                    body: {
                        reason,
                    },
                },
                {
                    status: 200,
                    headers: {
                        'apns-id': 'id-2',
                    },
                }
            );

            expect(await sender.send(deviceIn(), notification)).toEqual({
                status: 'sent',
                id: 'id-2',
            });
            const [first, refused, resent] = sandbox.received.map(tokenOf);
            expect(refused).toBe(first);
            expect(resent).not.toBe(first);
        }
    );

    it('keeps a token younger than 20 minutes on 403 ExpiredProviderToken, and answers retry', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(20) - 1);
        sandbox.answers.push({
            status: 403,
            body: {
                reason: 'ExpiredProviderToken',
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'retry',
            reason: 'ExpiredProviderToken',
        });
        expect(sandbox.received).toHaveLength(2);
    });

    it('answers failed when Apple refuses the new token too', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(21));
        sandbox.answers.push(
            {
                status: 403,
                body: {
                    reason: 'ExpiredProviderToken',
                },
            },
            {
                status: 403,
                body: {
                    reason: 'InvalidProviderToken',
                },
            }
        );

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'failed',
            reason: 'InvalidProviderToken',
        });
        expect(sandbox.received).toHaveLength(3);
    });

    it('makes one token for sends that start together', async () => {
        const { sender, sandbox } = await startApple();
        await Promise.all(
            Array.from(
                {
                    length: 5,
                },
                () => sender.send(deviceIn(), notification)
            )
        );

        expect(new Set(sandbox.received.map(tokenOf)).size).toBe(1);
    });

    it('makes one new token when sends that started together are all refused', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(21));
        for (let count = 0; count < 5; count += 1) {
            sandbox.answers.push({
                status: 403,
                body: {
                    reason: 'ExpiredProviderToken',
                },
            });
        }

        const results = await Promise.all(
            Array.from(
                {
                    length: 5,
                },
                () => sender.send(deviceIn(), notification)
            )
        );
        expect(results.every((result) => result.status === 'sent')).toBe(true);
        const [first, ...rest] = sandbox.received.map(tokenOf);
        expect(rest.slice(0, 5).every((token) => token === first)).toBe(true);
        const resent = new Set(rest.slice(5));
        expect(resent.size).toBe(1);
        expect(resent.has(first!)).toBe(false);
    });

    it('answers retry when Apple never answers, and the next send opens a new connection', async () => {
        const { sender, sandbox } = await startApple({
            timeoutMilliseconds: 50,
        });
        sandbox.answers.push({
            hang: true,
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'retry',
            reason: "APNs didn't answer within 50 ms",
        });
        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'sent',
            id: 'default-id',
        });
        expect(sandbox.connections()).toBe(2);
    });

    it.each([
        ['NO_ERROR', http2.constants.NGHTTP2_NO_ERROR],
        ['INTERNAL_ERROR', http2.constants.NGHTTP2_INTERNAL_ERROR],
    ])('answers retry when Apple resets the stream with %s and no answer', async (_, code) => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            reset: code,
        });

        expect(await sender.send(deviceIn(), notification)).toMatchObject({
            status: 'retry',
        });
    });

    it('answers retry on 429, with how long Apple asked to wait', async () => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            status: 429,
            headers: {
                'retry-after': '30',
            },
            body: {
                reason: 'TooManyRequests',
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'retry',
            reason: 'TooManyRequests',
            retryAfterSeconds: 30,
        });
    });

    it.each([500, 503])('answers retry on %i', async (status) => {
        const { sender, sandbox } = await startApple();
        sandbox.answers.push({
            status,
            body: {
                reason: 'InternalServerError',
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'retry',
            reason: 'InternalServerError',
        });
    });

    it('answers retry when Apple cannot be reached', async () => {
        const { sender, sandbox } = await startApple();
        await sandbox.close();

        expect(await sender.send(deviceIn(), notification)).toMatchObject({
            status: 'retry',
        });
    });

    it('connects again after Apple closes the connection', async () => {
        const { sender, sandbox } = await startApple();
        await sender.send(deviceIn(), notification);
        const [session] = sandbox.sessions;
        const closed = new Promise((resolve) => session!.once('close', resolve));
        session!.close();
        await closed;
        await new Promise((resolve) => setTimeout(resolve, 20));
        sandbox.answers.push({
            status: 200,
            headers: {
                'apns-id': 'after',
            },
        });

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'sent',
            id: 'after',
        });
    });

    it('closes its connections on close', async () => {
        const { sender, sandbox, production } = await startApple();
        await sender.send(deviceIn('sandbox'), notification);
        await sender.send(deviceIn('production'), notification);
        const serverSessions = [...sandbox.sessions, ...production.sessions];
        expect(serverSessions).toHaveLength(2);
        const closed = serverSessions.map((session) => new Promise((resolve) => session.once('close', resolve)));

        await sender.close();
        await Promise.all(closed);
        expect(sandbox.sessions.size + production.sessions.size).toBe(0);
    });
});

describe('APNs sender after a quiet minute', () => {
    it('keeps a connection Apple answered on within the last minute', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(1) - 1);
        await sender.send(deviceIn(), notification);

        expect(sandbox.connections()).toBe(1);
    });

    it('sends on a new connection once Apple has not answered on the old one for a minute', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(1));

        expect(await sender.send(deviceIn(), notification)).toEqual({
            status: 'sent',
            id: 'default-id',
        });
        expect(sandbox.received).toHaveLength(2);
        expect(sandbox.connections()).toBe(2);
    });

    it('opens one new connection for sends that start together', async () => {
        const { sender, sandbox, advance } = await startApple();
        await sender.send(deviceIn(), notification);
        advance(minutes(10));
        await Promise.all(
            Array.from(
                {
                    length: 5,
                },
                () => sender.send(deviceIn(), notification)
            )
        );

        expect(sandbox.received).toHaveLength(6);
        expect(sandbox.connections()).toBe(2);
    });
});
