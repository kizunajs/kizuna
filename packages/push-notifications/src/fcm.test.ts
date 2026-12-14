import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { FcmDevice } from './devices.js';
import { createFcmSender } from './fcm.js';

const device: FcmDevice = {
    provider: 'fcm',
    token: 'fcm-token',
};

const notification = {
    body: 'Write the release notes',
};

const SEND_URL = 'https://fcm.googleapis.com/v1/projects/tasks-app/messages:send';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
});

const jsonResponse = (status: number, body: unknown, headers?: Record<string, string>): Response =>
    new Response(JSON.stringify(body), {
        status,
        headers,
    });

const startGoogle = (answers: Array<() => Response | Promise<Response>>, answerTokenRequest?: () => Response) => {
    let now = 1_000_000;
    let tokensIssued = 0;
    const sendAnswers = [...answers];
    const fetchMock = vi.fn(async (url: string | URL | Request): Promise<Response> => {
        if (String(url) === TOKEN_URL) {
            if (answerTokenRequest !== undefined) return answerTokenRequest();
            tokensIssued += 1;
            return jsonResponse(200, {
                access_token: `access-${tokensIssued}`,
                expires_in: 3600,
            });
        }
        const answer =
            sendAnswers.shift() ??
            (() =>
                jsonResponse(200, {
                    name: 'projects/tasks-app/messages/last',
                }));
        return answer();
    });
    const sender = createFcmSender(
        {
            serviceAccount: {
                project_id: 'tasks-app',
                client_email: 'push@tasks-app.iam.gserviceaccount.com',
                private_key: privateKey,
            },
        },
        {
            fetch: fetchMock as typeof fetch,
            now: () => now,
        }
    );
    return {
        sender,
        fetchMock,
        advance: (milliseconds: number) => {
            now += milliseconds;
        },
    };
};

const callsTo = (fetchMock: ReturnType<typeof startGoogle>['fetchMock'], url: string) =>
    fetchMock.mock.calls.filter(([calledUrl]) => String(calledUrl) === url) as unknown as Array<[string, RequestInit]>;

const decodeSegment = (segment: string): unknown => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

describe('FCM sender', () => {
    it('posts the message with a bearer token', async () => {
        const { sender, fetchMock } = startGoogle([
            () =>
                jsonResponse(200, {
                    name: 'projects/tasks-app/messages/1',
                }),
        ]);

        expect(
            await sender.send(device, {
                title: 'New task',
                body: 'Write the release notes',
                data: {
                    taskId: 'task_1',
                },
            })
        ).toEqual({
            status: 'sent',
            id: 'projects/tasks-app/messages/1',
        });
        const [[url, init]] = callsTo(fetchMock, SEND_URL) as [[string, RequestInit]];
        expect(url).toBe(SEND_URL);
        expect(init.method).toBe('POST');
        expect(init.headers).toMatchObject({
            authorization: 'Bearer access-1',
        });
        expect(JSON.parse(init.body as string)).toEqual({
            message: {
                token: 'fcm-token',
                notification: {
                    title: 'New task',
                    body: 'Write the release notes',
                },
                data: {
                    taskId: 'task_1',
                },
            },
        });
    });

    it('trades a signed assertion with the messaging scope for an access token', async () => {
        const { sender, fetchMock } = startGoogle([]);
        await sender.send(device, notification);

        const [[, init]] = callsTo(fetchMock, TOKEN_URL) as [[string, RequestInit]];
        const parameters = new URLSearchParams(init.body as string);
        expect(parameters.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
        const [header, claims] = parameters.get('assertion')!.split('.') as [string, string];
        expect(decodeSegment(header)).toEqual({
            alg: 'RS256',
            typ: 'JWT',
        });
        expect(decodeSegment(claims)).toMatchObject({
            iss: 'push@tasks-app.iam.gserviceaccount.com',
            scope: 'https://www.googleapis.com/auth/firebase.messaging',
            aud: TOKEN_URL,
        });
    });

    it('keeps the access token until five minutes before it expires', async () => {
        const { sender, fetchMock, advance } = startGoogle([]);
        await sender.send(device, notification);
        advance((3600 - 301) * 1000);
        await sender.send(device, notification);
        expect(callsTo(fetchMock, TOKEN_URL)).toHaveLength(1);

        advance(2 * 1000);
        await sender.send(device, notification);
        expect(callsTo(fetchMock, TOKEN_URL)).toHaveLength(2);
    });

    it('asks for one access token for sends that start together', async () => {
        const { sender, fetchMock } = startGoogle([]);
        await Promise.all(
            Array.from(
                {
                    length: 5,
                },
                () => sender.send(device, notification)
            )
        );

        expect(callsTo(fetchMock, TOKEN_URL)).toHaveLength(1);
    });

    it('answers unregistered on 404 UNREGISTERED', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(404, {
                    error: {
                        status: 'NOT_FOUND',
                        message: 'Requested entity was not found.',
                        details: [
                            {
                                '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                                errorCode: 'UNREGISTERED',
                            },
                        ],
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'unregistered',
            reason: 'Requested entity was not found.',
        });
    });

    it('answers failed on a 404 without UNREGISTERED, like a project that does not exist', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(404, {
                    error: {
                        status: 'NOT_FOUND',
                        message: 'Project not found.',
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'failed',
            reason: 'Project not found.',
        });
    });

    it('answers unregistered on 400 with a violation on message.token', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(400, {
                    error: {
                        status: 'INVALID_ARGUMENT',
                        message: 'The registration token is not a valid FCM registration token',
                        details: [
                            {
                                '@type': 'type.googleapis.com/google.rpc.BadRequest',
                                fieldViolations: [
                                    {
                                        field: 'message.token',
                                    },
                                ],
                            },
                        ],
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toMatchObject({
            status: 'unregistered',
        });
    });

    it('answers failed on any other 400', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(400, {
                    error: {
                        status: 'INVALID_ARGUMENT',
                        message: 'Invalid data payload key: from',
                        details: [
                            {
                                '@type': 'type.googleapis.com/google.rpc.BadRequest',
                                fieldViolations: [
                                    {
                                        field: 'message.data',
                                    },
                                ],
                            },
                        ],
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'failed',
            reason: 'Invalid data payload key: from',
        });
    });

    it('gets a new access token once on 401 and sends again', async () => {
        const { sender, fetchMock } = startGoogle([
            () =>
                jsonResponse(401, {
                    error: {
                        message: 'Request had invalid authentication credentials.',
                    },
                }),
            () =>
                jsonResponse(200, {
                    name: 'projects/tasks-app/messages/2',
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'sent',
            id: 'projects/tasks-app/messages/2',
        });
        expect(callsTo(fetchMock, TOKEN_URL)).toHaveLength(2);
        expect(callsTo(fetchMock, SEND_URL)[1]![1].headers).toMatchObject({
            authorization: 'Bearer access-2',
        });
    });

    it('keeps the access token on 401 THIRD_PARTY_AUTH_ERROR, and answers failed', async () => {
        const { sender, fetchMock } = startGoogle([
            () =>
                jsonResponse(401, {
                    error: {
                        status: 'UNAUTHENTICATED',
                        message: 'Auth error from APNS or Web Push Service',
                        details: [
                            {
                                '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                                errorCode: 'THIRD_PARTY_AUTH_ERROR',
                            },
                        ],
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'failed',
            reason: 'Auth error from APNS or Web Push Service',
        });
        expect(callsTo(fetchMock, TOKEN_URL)).toHaveLength(1);
        expect(callsTo(fetchMock, SEND_URL)).toHaveLength(1);
    });

    it('answers failed after a second 401', async () => {
        const { sender, fetchMock } = startGoogle([
            () =>
                jsonResponse(401, {
                    error: {
                        message: 'Request had invalid authentication credentials.',
                    },
                }),
            () =>
                jsonResponse(401, {
                    error: {
                        message: 'Request had invalid authentication credentials.',
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'failed',
            reason: 'Request had invalid authentication credentials.',
        });
        expect(callsTo(fetchMock, SEND_URL)).toHaveLength(2);
    });

    it('answers retry on 429, with how long FCM asked to wait', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(
                    429,
                    {
                        error: {
                            message: 'Quota exceeded.',
                        },
                    },
                    {
                        'retry-after': '30',
                    }
                ),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'retry',
            reason: 'Quota exceeded.',
            retryAfterSeconds: 30,
        });
    });

    it('answers retry on 503', async () => {
        const { sender } = startGoogle([
            () =>
                jsonResponse(503, {
                    error: {
                        message: 'The service is currently unavailable.',
                    },
                }),
        ]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'retry',
            reason: 'The service is currently unavailable.',
        });
    });

    it.each([429, 500])('answers retry when Google answers the token request with %i', async (status) => {
        const { sender } = startGoogle([], () =>
            jsonResponse(status, {
                error: 'busy',
            })
        );

        expect(await sender.send(device, notification)).toEqual({
            status: 'retry',
            reason: `The service account got no access token: Google answered ${status}`,
        });
    });

    it('answers failed when Google refuses the service account', async () => {
        const { sender } = startGoogle([], () =>
            jsonResponse(400, {
                error: 'invalid_grant',
            })
        );

        expect(await sender.send(device, notification)).toEqual({
            status: 'failed',
            reason: 'The service account got no access token: Google answered 400',
        });
    });

    it('answers retry when the request fails to reach FCM', async () => {
        const { sender } = startGoogle([() => Promise.reject(new Error('socket hang up'))]);

        expect(await sender.send(device, notification)).toEqual({
            status: 'retry',
            reason: 'socket hang up',
        });
    });
});
