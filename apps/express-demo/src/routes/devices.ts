import { z } from 'zod';
import { PushDeviceSchema, type PushDevice } from '@kizunajs/push-notifications';
import { k } from '../k';

/**
 * The devices each user registered, by user id. The demo keeps them in memory.
 */
const devicesByUser = new Map<string, PushDevice[]>();

export const devices = k.routes.devices({
    registerDevice: k
        .route({
            method: 'POST',
            path: '/me/devices',
            auth: 'user',
            body: PushDeviceSchema,
            responses: {
                204: z.void(),
            },
            summary: 'Register this device for push notifications',
        })
        .handler(({ auth, body }) => {
            // A phone belongs to whoever signed in on it last.
            for (const [userId, devices] of devicesByUser) {
                devicesByUser.set(
                    userId,
                    devices.filter((device) => device.token !== body.token)
                );
            }
            devicesByUser.set(auth.user.userId, [...(devicesByUser.get(auth.user.userId) ?? []), body]);

            return {
                status: 204,
            };
        }),
    sendTestNotification: k
        .route({
            method: 'POST',
            path: '/me/devices/test-notification',
            auth: 'user',
            responses: {
                204: z.void(),
            },
            summary: 'Send a test notification to every device you registered',
        })
        .handler(async ({ auth, plugins }) => {
            const kept: PushDevice[] = [];
            for (const device of devicesByUser.get(auth.user.userId) ?? []) {
                const result = await plugins.pushNotifications.send({
                    device,
                    notification: {
                        title: 'Kizuna demo',
                        body: 'Push notifications reach this device.',
                    },
                });
                if (result.status !== 'unregistered') kept.push(device);
            }
            devicesByUser.set(auth.user.userId, kept);

            return {
                status: 204,
            };
        }),
});
