import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from 'kizunajs';
import { pluginExportsOf } from 'kizunajs/adapter';
import { PushDeviceSchema } from './devices.js';
import { pushNotificationsPlugin, type PushNotificationsExports } from './plugin.js';

const apnsKey = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: {
        type: 'spki',
        format: 'pem',
    },
    privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem',
    },
}).privateKey;

const rsaKey = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: {
        type: 'spki',
        format: 'pem',
    },
    privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem',
    },
}).privateKey;

const serviceAccount = JSON.stringify({
    type: 'service_account',
    project_id: 'tasks-app',
    client_email: 'push@tasks-app.iam.gserviceaccount.com',
    private_key: rsaKey,
});

const apns = {
    teamId: 'TEAM',
    keyId: 'KEY',
    privateKey: apnsKey,
    bundleIds: ['com.example.tasks'],
};

const pushOf = (options: Parameters<typeof pushNotificationsPlugin>[0]): PushNotificationsExports =>
    pluginExportsOf(
        defineConfig({
            routes: [],
            plugins: [pushNotificationsPlugin(options)],
        }).api
    ).pushNotifications as PushNotificationsExports;

const notification = {
    body: 'Write the release notes',
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('pushNotificationsPlugin options', () => {
    it('stops the app when the APNs key is not a key', () => {
        expect(() =>
            pushOf({
                apns: {
                    ...apns,
                    privateKey: 'not a key',
                },
            })
        ).toThrow(
            "[kizuna] Plugin 'pushNotifications' has invalid options: apns.privateKey: must be the APNs key from the .p8 file Apple gives you"
        );
    });

    it('stops the app when the APNs key is not the kind Apple gives', () => {
        expect(() =>
            pushOf({
                apns: {
                    ...apns,
                    privateKey: rsaKey,
                },
            })
        ).toThrow('apns.privateKey: must be the APNs key from the .p8 file Apple gives you');
    });

    it('reads an APNs key whose line breaks are written as \\n', () => {
        expect(() =>
            pushOf({
                apns: {
                    ...apns,
                    privateKey: apnsKey.replaceAll('\n', '\\n'),
                },
            })
        ).not.toThrow();
    });

    it('stops the app without a bundle id', () => {
        expect(() =>
            pushOf({
                apns: {
                    ...apns,
                    bundleIds: [],
                },
            })
        ).toThrow('apns.bundleIds');
    });

    it('stops the app when the service account is not JSON', () => {
        expect(() =>
            pushOf({
                fcm: {
                    serviceAccount: 'tasks-app.json',
                },
            })
        ).toThrow("fcm.serviceAccount: must be the service account's JSON key");
    });

    it('stops the app when the service account has no private key, naming the field', () => {
        expect(() =>
            pushOf({
                fcm: {
                    serviceAccount: JSON.stringify({
                        project_id: 'tasks-app',
                        client_email: 'push@tasks-app.iam.gserviceaccount.com',
                    }),
                },
            })
        ).toThrow('fcm.serviceAccount.private_key is required');
    });

    it('reads a service account whose key has line breaks written as \\n', () => {
        expect(() =>
            pushOf({
                fcm: {
                    serviceAccount: serviceAccount.replaceAll('\\n', '\\\\n'),
                },
            })
        ).not.toThrow();
    });

    it('starts with neither APNs nor FCM, for where the keys are not set', () => {
        expect(() => pushOf({})).not.toThrow();
    });
});

describe('plugins.pushNotifications.send', () => {
    it('answers failed for an iPhone when the plugin has no apns options', async () => {
        const push = pushOf({});

        expect(
            await push.send({
                device: {
                    provider: 'apns',
                    token: 'abc123',
                    environment: 'production',
                    bundleId: 'com.example.tasks',
                },
                notification,
            })
        ).toEqual({
            status: 'failed',
            reason: 'The push notifications plugin has no `apns` options, so it sends nothing through APNs',
        });
    });

    it('answers failed for an app that is not in apns.bundleIds', async () => {
        const push = pushOf({
            apns,
        });

        expect(
            await push.send({
                device: {
                    provider: 'apns',
                    token: 'abc123',
                    environment: 'production',
                    bundleId: 'com.example.other',
                },
                notification,
            })
        ).toEqual({
            status: 'failed',
            reason: "The bundle id com.example.other isn't in `apns.bundleIds`",
        });
    });

    it('answers failed for an Android phone when the plugin has no fcm options', async () => {
        const push = pushOf({
            apns,
        });

        expect(
            await push.send({
                device: {
                    provider: 'fcm',
                    token: 'fcm-token',
                },
                notification,
            })
        ).toEqual({
            status: 'failed',
            reason: 'The push notifications plugin has no `fcm` options, so it sends nothing through FCM',
        });
    });

    it('sends to an Android phone through FCM', async () => {
        const requested: string[] = [];
        vi.stubGlobal('fetch', async (url: string) => {
            requested.push(url);
            return new Response(
                JSON.stringify(
                    url === 'https://oauth2.googleapis.com/token'
                        ? {
                              access_token: 'access-1',
                              expires_in: 3600,
                          }
                        : {
                              name: 'projects/tasks-app/messages/1',
                          }
                ),
                {
                    status: 200,
                }
            );
        });
        const push = pushOf({
            fcm: {
                serviceAccount,
            },
        });

        expect(
            await push.send({
                device: {
                    provider: 'fcm',
                    token: 'fcm-token',
                },
                notification,
            })
        ).toEqual({
            status: 'sent',
            id: 'projects/tasks-app/messages/1',
        });
        expect(requested).toEqual([
            'https://oauth2.googleapis.com/token',
            'https://fcm.googleapis.com/v1/projects/tasks-app/messages:send',
        ]);
    });
});

describe('PushDeviceSchema', () => {
    it('takes an iPhone with its token in lowercase hex', () => {
        expect(
            PushDeviceSchema.parse({
                provider: 'apns',
                token: '7f3a9c',
                environment: 'sandbox',
                bundleId: 'com.example.tasks',
            })
        ).toEqual({
            provider: 'apns',
            token: '7f3a9c',
            environment: 'sandbox',
            bundleId: 'com.example.tasks',
        });
    });

    it('refuses an iPhone token in uppercase, so one device never has two spellings', () => {
        const result = PushDeviceSchema.safeParse({
            provider: 'apns',
            token: '7F3A9C',
            environment: 'sandbox',
            bundleId: 'com.example.tasks',
        });

        expect(result.error?.issues[0]?.message).toBe('must be the device token in lowercase hex');
    });

    it('takes an Android phone with its FCM token', () => {
        expect(
            PushDeviceSchema.safeParse({
                provider: 'fcm',
                token: 'fcm-token',
            }).success
        ).toBe(true);
    });
});
