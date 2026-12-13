import { expectTypeOf, test } from 'vitest';
import { Kizuna } from 'kizunajs';
import { pushNotificationsPlugin } from './plugin.js';
import type { PushDevice, PushResult } from './index.js';

interface Config {
    plugins: [ReturnType<typeof pushNotificationsPlugin>];
}

const k = new Kizuna<Config>();

declare const device: PushDevice;

test('handlers reach send at plugins.pushNotifications', () => {
    k.job({}).handler(async ({ plugins }) => {
        const result = await plugins.pushNotifications.send({
            device,
            notification: {
                title: 'Due today',
                body: 'Write the release notes',
                data: {
                    taskId: 'task_1',
                },
            },
        });
        expectTypeOf(result).toEqualTypeOf<PushResult>();
    });
});

test('narrows the result by its status', () => {
    const readReason = (result: PushResult) => {
        if (result.status === 'retry') {
            expectTypeOf(result.retryAfterSeconds).toEqualTypeOf<number | undefined>();
        }
        if (result.status === 'sent') {
            // @ts-expect-error a sent notification has no reason
            void result.reason;
        }
    };
    void readReason;
});

test('narrows a device by its provider', () => {
    if (device.provider === 'apns') {
        expectTypeOf(device.environment).toEqualTypeOf<'sandbox' | 'production'>();
        expectTypeOf(device.bundleId).toEqualTypeOf<string>();
    }
});

test('takes the keys as strings', () => {
    pushNotificationsPlugin({
        apns: {
            teamId: 'TEAM',
            keyId: 'KEY',
            privateKey: '-----BEGIN PRIVATE KEY-----',
            bundleIds: ['com.example.tasks'],
        },
        fcm: {
            serviceAccount: '{}',
        },
    });
});

test('needs a body on every notification', () => {
    k.job({}).handler(async ({ plugins }) => {
        await plugins.pushNotifications.send({
            device,
            // @ts-expect-error body is required
            notification: {
                title: 'Due today',
            },
        });
    });
});
