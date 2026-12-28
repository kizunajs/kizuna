import http2 from 'node:http2';
import type { ApnsDevice } from './devices.js';
import { signJwt } from './jwt.js';
import type { PushNotification, PushResult } from './notification.js';
import type { ApnsOptions } from './options.js';

type Environment = ApnsDevice['environment'];

/**
 * Lets tests replace Apple's hosts, the clock and the answer timeout.
 */
export interface ApnsSenderSettings {
    origins?: Record<Environment, string>;
    now?: () => number;
    timeoutMilliseconds?: number;
}

const APPLE_ORIGINS: Record<Environment, string> = {
    sandbox: 'https://api.sandbox.push.apple.com',
    production: 'https://api.push.apple.com',
};

/**
 * Apple refuses a provider token older than an hour, and a new one sooner than
 * 20 minutes after the last.
 */
const TOKEN_RENEWED_AFTER_MILLISECONDS = 50 * 60 * 1000;
const TOKEN_KEPT_AT_LEAST_MILLISECONDS = 20 * 60 * 1000;

const DEFAULT_TIMEOUT_MILLISECONDS = 10_000;

/**
 * A connection can die without closing while the process sleeps, so one Apple
 * hasn't answered on for a minute is replaced before a send uses it.
 */
const IDLE_BEFORE_NEW_CONNECTION_MILLISECONDS = 60 * 1000;

const PROVIDER_TOKEN_REASONS = new Set(['ExpiredProviderToken', 'InvalidProviderToken']);

interface AppleAnswer {
    status: number;
    id: string | undefined;
    retryAfter: string | undefined;
    reason: string | undefined;
}

const payloadOf = (notification: PushNotification): string =>
    JSON.stringify({
        ...notification.data,
        aps: {
            alert: {
                title: notification.title,
                body: notification.body,
            },
            sound: 'default',
            'thread-id': notification.threadId,
        },
    });

const resultOf = (answer: AppleAnswer): PushResult => {
    if (answer.status === 200) {
        return {
            status: 'sent',
            id: answer.id,
        };
    }
    const reason = answer.reason ?? `APNs answered ${answer.status}`;
    if (answer.status === 410) {
        return {
            status: 'unregistered',
            reason,
        };
    }
    if (answer.status === 429 || answer.status >= 500) {
        const retryAfterSeconds = Number(answer.retryAfter);
        return {
            status: 'retry',
            reason,
            ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
                ? {
                      retryAfterSeconds,
                  }
                : {}),
        };
    }
    return {
        status: 'failed',
        reason,
    };
};

/**
 * Sends through APNs over one HTTP/2 connection per Apple host. An idle
 * connection doesn't keep the process running.
 */
export const createApnsSender = (options: Pick<ApnsOptions, 'teamId' | 'keyId' | 'privateKey'>, settings: ApnsSenderSettings = {}) => {
    const origins = settings.origins ?? APPLE_ORIGINS;
    const now = settings.now ?? Date.now;
    const timeoutMilliseconds = settings.timeoutMilliseconds ?? DEFAULT_TIMEOUT_MILLISECONDS;
    const sessions = new Map<Environment, http2.ClientHttp2Session>();
    const lastAnswers = new WeakMap<http2.ClientHttp2Session, number>();
    let providerToken:
        | {
              value: string;
              madeAt: number;
          }
        | undefined;
    let requestsInFlight = 0;

    const signProviderToken = (): string => {
        const madeAt = now();
        const value = signJwt({
            header: {
                alg: 'ES256',
                kid: options.keyId,
            },
            claims: {
                iss: options.teamId,
                iat: Math.floor(madeAt / 1000),
            },
            key: options.privateKey,
        });
        providerToken = {
            value,
            madeAt,
        };
        return value;
    };

    const readProviderToken = (): string =>
        providerToken !== undefined && now() - providerToken.madeAt < TOKEN_RENEWED_AFTER_MILLISECONDS
            ? providerToken.value
            : signProviderToken();

    /**
     * Returns a token to retry with after Apple refused `refused`, or
     * `undefined` when a new one would come too soon.
     */
    const renewProviderToken = (refused: string): string | undefined => {
        if (providerToken !== undefined && providerToken.value !== refused) return providerToken.value;
        if (providerToken !== undefined && now() - providerToken.madeAt < TOKEN_KEPT_AT_LEAST_MILLISECONDS) return undefined;
        return signProviderToken();
    };

    const openSession = (environment: Environment): http2.ClientHttp2Session => {
        const open = sessions.get(environment);
        if (open !== undefined && !open.closed && !open.destroyed) {
            const lastAnswer = lastAnswers.get(open);
            const isQuiet = lastAnswer !== undefined && now() - lastAnswer >= IDLE_BEFORE_NEW_CONNECTION_MILLISECONDS;
            if (!isQuiet) return open;
            dropSession(environment, open);
        }

        const session = http2.connect(origins[environment]);
        const forgetSession = () => {
            if (sessions.get(environment) === session) sessions.delete(environment);
        };
        session.on('error', forgetSession);
        session.on('goaway', forgetSession);
        session.on('close', forgetSession);
        session.unref();
        sessions.set(environment, session);
        return session;
    };

    /**
     * Stops new sends from using `session`, and closes it once its open streams end.
     */
    const dropSession = (environment: Environment, session: http2.ClientHttp2Session) => {
        if (sessions.get(environment) === session) sessions.delete(environment);
        if (!session.closed && !session.destroyed) session.close();
    };

    const postNotification = (token: string, device: ApnsDevice, payload: string): Promise<AppleAnswer> =>
        new Promise((resolve, reject) => {
            const session = openSession(device.environment);
            const request = session.request({
                ':method': 'POST',
                ':path': `/3/device/${device.token}`,
                authorization: `bearer ${token}`,
                'apns-topic': device.bundleId,
                'apns-push-type': 'alert',
                'apns-priority': '10',
                'content-type': 'application/json',
            });
            requestsInFlight += 1;
            session.ref();

            let finished = false;
            const finish = (): boolean => {
                if (finished) return false;
                finished = true;
                requestsInFlight -= 1;
                if (requestsInFlight === 0) {
                    session.unref();
                    for (const open of sessions.values()) open.unref();
                }
                return true;
            };

            let timedOut = false;
            request.setTimeout(timeoutMilliseconds, () => {
                timedOut = true;
                request.close(http2.constants.NGHTTP2_CANCEL);
                // The connection may be dead, so the next send opens a new one.
                dropSession(device.environment, session);
            });

            let headers: http2.IncomingHttpHeaders = {};
            let body = '';
            request.setEncoding('utf8');
            request.on('response', (responseHeaders) => {
                headers = responseHeaders;
                lastAnswers.set(session, now());
            });
            request.on('data', (chunk: string) => {
                body += chunk;
            });
            request.on('end', () => {
                if (headers[':status'] === undefined || !finish()) return;
                let reason: string | undefined;
                try {
                    reason = (JSON.parse(body) as { reason?: string }).reason;
                } catch {
                    reason = undefined;
                }
                resolve({
                    status: Number(headers[':status']),
                    id: headers['apns-id'] as string | undefined,
                    retryAfter: headers['retry-after'] as string | undefined,
                    reason,
                });
            });
            request.on('error', (error) => {
                if (finish()) reject(error);
            });
            request.on('close', () => {
                if (!finish()) return;
                reject(
                    new Error(timedOut ? `APNs didn't answer within ${timeoutMilliseconds} ms` : 'APNs closed the stream without an answer')
                );
            });
            request.end(payload);
        });

    return {
        send: async (device: ApnsDevice, notification: PushNotification): Promise<PushResult> => {
            const payload = payloadOf(notification);
            try {
                const token = readProviderToken();
                let answer = await postNotification(token, device, payload);
                if (answer.status === 403 && PROVIDER_TOKEN_REASONS.has(answer.reason ?? '')) {
                    const renewed = renewProviderToken(token);
                    if (renewed === undefined) {
                        return {
                            status: 'retry',
                            reason: answer.reason ?? 'ExpiredProviderToken',
                        };
                    }
                    answer = await postNotification(renewed, device, payload);
                }
                return resultOf(answer);
            } catch (error) {
                return {
                    status: 'retry',
                    reason: error instanceof Error ? error.message : String(error),
                };
            }
        },
        close: async (): Promise<void> => {
            const open = [...sessions.values()];
            sessions.clear();
            await Promise.all(
                open.map((session) =>
                    session.closed || session.destroyed
                        ? undefined
                        : new Promise<void>((resolve) => {
                              session.close(() => resolve());
                          })
                )
            );
        },
    };
};
