import { definePlugin } from 'kizunajs/plugin';
import { createApnsSender } from './apns.js';
import type { PushDevice } from './devices.js';
import { createFcmSender } from './fcm.js';
import type { PushNotification, PushResult } from './notification.js';
import { PushNotificationsPluginOptionsSchema, type PushNotificationsOptions } from './options.js';

/**
 * What handlers reach at `plugins.pushNotifications`.
 */
export interface PushNotificationsExports {
    /**
     * Sends a notification to one device, and answers whether to keep the
     * device, delete it or send again.
     *
     * @example
     * const result = await plugins.pushNotifications.send({
     *     device,
     *     notification: {
     *         title: 'New task',
     *         body: task.title,
     *         data: {
     *             taskId: task.id,
     *         },
     *     },
     * });
     *
     * if (result.status === 'unregistered') {
     *     await db.devices.delete(device.token);
     * }
     */
    send: (message: { device: PushDevice; notification: PushNotification }) => Promise<PushResult>;
}

const createPushNotificationsExports = (options: PushNotificationsOptions): PushNotificationsExports => {
    const apns = options.apns === undefined ? undefined : createApnsSender(options.apns);
    const fcm = options.fcm === undefined ? undefined : createFcmSender(options.fcm);

    return {
        send: async ({ device, notification }) => {
            if (device.provider === 'apns') {
                if (apns === undefined || options.apns === undefined) {
                    return {
                        status: 'failed',
                        reason: 'The push notifications plugin has no `apns` options, so it sends nothing through APNs',
                    };
                }
                if (!options.apns.bundleIds.includes(device.bundleId)) {
                    return {
                        status: 'failed',
                        reason: `The bundle id ${device.bundleId} isn't in \`apns.bundleIds\``,
                    };
                }
                return apns.send(device, notification);
            }
            if (fcm === undefined) {
                return {
                    status: 'failed',
                    reason: 'The push notifications plugin has no `fcm` options, so it sends nothing through FCM',
                };
            }
            return fcm.send(device, notification);
        },
    };
};

/**
 * Send push notifications to iPhone and Android apps, through APNs and FCM.
 * Handlers reach it at `plugins.pushNotifications`.
 *
 * @example
 * export default defineConfig({
 *     routes,
 *     plugins: [
 *         pushNotificationsPlugin({
 *             apns: {
 *                 teamId: process.env.APNS_TEAM_ID,
 *                 keyId: process.env.APNS_KEY_ID,
 *                 privateKey: process.env.APNS_PRIVATE_KEY,
 *                 bundleIds: ['com.example.tasks'],
 *             },
 *             fcm: {
 *                 serviceAccount: process.env.FCM_SERVICE_ACCOUNT,
 *             },
 *         }),
 *     ],
 * });
 */
export const pushNotificationsPlugin = definePlugin({
    slug: 'pushNotifications',
    options: PushNotificationsPluginOptionsSchema,
    setup: ({ options }) => ({
        exports: createPushNotificationsExports(options),
    }),
});
