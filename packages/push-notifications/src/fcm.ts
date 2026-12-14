import type { FcmDevice } from './devices.js';
import { signJwt } from './jwt.js';
import type { PushNotification, PushResult } from './notification.js';
import type { FcmOptions } from './options.js';

/**
 * Lets tests replace `fetch` and the clock.
 */
export interface FcmSenderSettings {
    fetch?: typeof fetch;
    now?: () => number;
}

const MESSAGING_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const RENEWED_BEFORE_EXPIRY_MILLISECONDS = 5 * 60 * 1000;

interface FcmErrorBody {
    error?: {
        message?: string;
        details?: Array<{
            errorCode?: string;
            fieldViolations?: Array<{
                field?: string;
            }>;
        }>;
    };
}

/**
 * Thrown when Google gives the service account no access token.
 */
class AccessTokenRefusedError extends Error {
    constructor(
        message: string,
        readonly retryable: boolean
    ) {
        super(message);
    }
}

const hasErrorCode = (body: FcmErrorBody, errorCode: string): boolean =>
    body.error?.details?.some((detail) => detail.errorCode === errorCode) ?? false;

const readErrorBody = async (response: Response): Promise<FcmErrorBody> => (await response.json().catch(() => ({}))) as FcmErrorBody;

/**
 * FCM says a token is gone with a 404 `UNREGISTERED`, or a 400 that names
 * `message.token`.
 */
const isUnregistered = (status: number, body: FcmErrorBody): boolean => {
    if (status === 404) return hasErrorCode(body, 'UNREGISTERED');
    if (status === 400) {
        const details = body.error?.details ?? [];
        return details.some((detail) => detail.fieldViolations?.some((violation) => violation.field === 'message.token') ?? false);
    }
    return false;
};

const retryAfterOf = (response: Response): { retryAfterSeconds?: number } => {
    const retryAfterSeconds = Number(response.headers.get('retry-after'));
    return Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? {
              retryAfterSeconds,
          }
        : {};
};

/**
 * Sends through FCM's HTTP v1 API. The access token is reused until five
 * minutes before it expires.
 */
export const createFcmSender = (options: FcmOptions, settings: FcmSenderSettings = {}) => {
    const fetchResponse = settings.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
    const now = settings.now ?? Date.now;
    const serviceAccount = options.serviceAccount;
    const sendUrl = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;
    let accessToken:
        | {
              value: string;
              renewAt: number;
          }
        | undefined;
    let exchanging: Promise<string> | undefined;

    const exchangeAccessToken = async (): Promise<string> => {
        const issuedAt = Math.floor(now() / 1000);
        const assertion = signJwt({
            header: {
                alg: 'RS256',
                typ: 'JWT',
            },
            claims: {
                iss: serviceAccount.client_email,
                scope: MESSAGING_SCOPE,
                aud: TOKEN_URL,
                iat: issuedAt,
                exp: issuedAt + 3600,
            },
            key: serviceAccount.private_key,
        });
        const response = await fetchResponse(TOKEN_URL, {
            method: 'POST',
            headers: {
                'content-type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({
                grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                assertion,
            }).toString(),
        });
        if (!response.ok) {
            throw new AccessTokenRefusedError(
                `The service account got no access token: Google answered ${response.status}`,
                response.status === 429 || response.status >= 500
            );
        }
        const body = (await response.json()) as {
            access_token: string;
            expires_in: number;
        };
        accessToken = {
            value: body.access_token,
            renewAt: now() + body.expires_in * 1000 - RENEWED_BEFORE_EXPIRY_MILLISECONDS,
        };
        return body.access_token;
    };

    const readAccessToken = (renew: boolean): Promise<string> => {
        if (!renew && accessToken !== undefined && now() < accessToken.renewAt) return Promise.resolve(accessToken.value);
        exchanging ??= exchangeAccessToken().finally(() => {
            exchanging = undefined;
        });
        return exchanging;
    };

    const postNotification = (token: string, device: FcmDevice, notification: PushNotification): Promise<Response> =>
        fetchResponse(sendUrl, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                message: {
                    token: device.token,
                    notification: {
                        title: notification.title,
                        body: notification.body,
                    },
                    data: notification.data,
                },
            }),
        });

    return {
        send: async (device: FcmDevice, notification: PushNotification): Promise<PushResult> => {
            try {
                let response = await postNotification(await readAccessToken(false), device, notification);
                // THIRD_PARTY_AUTH_ERROR is Firebase's APNs key failing, not our access token.
                if (response.status === 401 && !hasErrorCode(await readErrorBody(response.clone()), 'THIRD_PARTY_AUTH_ERROR')) {
                    response = await postNotification(await readAccessToken(true), device, notification);
                }

                if (response.ok) {
                    const body = (await response.json()) as {
                        name?: string;
                    };
                    return {
                        status: 'sent',
                        id: body.name,
                    };
                }

                const body = await readErrorBody(response);
                const reason = body.error?.message ?? `FCM answered ${response.status}`;
                if (isUnregistered(response.status, body)) {
                    return {
                        status: 'unregistered',
                        reason,
                    };
                }
                if (response.status === 429 || response.status >= 500) {
                    return {
                        status: 'retry',
                        reason,
                        ...retryAfterOf(response),
                    };
                }
                return {
                    status: 'failed',
                    reason,
                };
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                if (error instanceof AccessTokenRefusedError && !error.retryable) {
                    return {
                        status: 'failed',
                        reason,
                    };
                }
                return {
                    status: 'retry',
                    reason,
                };
            }
        },
    };
};
