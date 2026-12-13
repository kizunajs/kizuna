import { z } from 'zod';
import { Kizuna } from 'kizunajs';

/**
 * The device an app sends to register for push notifications. Use it as the
 * body of the route apps register with.
 *
 * @example
 * registerDevice: k
 *     .route({
 *         method: 'POST',
 *         path: '/me/devices',
 *         auth: 'user',
 *         body: PushDeviceSchema,
 *         responses: {
 *             204: z.void(),
 *         },
 *     })
 *     .handler(async ({ auth, body }) => {
 *         await db.devices.save({
 *             ...body,
 *             userId: auth.user.userId,
 *             registeredAt: new Date(),
 *         });
 *
 *         return {
 *             status: 204,
 *         };
 *     }),
 */
export const PushDeviceSchema = Kizuna.model({
    title: 'PushDevice',
    description: 'A phone or tablet that gets push notifications.',
    schema: z.discriminatedUnion('provider', [
        z.object({
            provider: z.literal('apns'),
            token: z.string().regex(/^[0-9a-f]+$/, {
                error: 'must be the device token in lowercase hex',
            }),
            environment: z.enum(['sandbox', 'production']),
            bundleId: z.string().min(1),
        }),
        z.object({
            provider: z.literal('fcm'),
            token: z.string().min(1),
        }),
    ]),
});

/**
 * A phone or tablet that gets push notifications. An iPhone app registers
 * through APNs, and an Android app through FCM.
 */
export type PushDevice = z.infer<typeof PushDeviceSchema>;

/**
 * A device APNs delivers to. `environment` is `sandbox` for a build from Xcode,
 * and `production` for TestFlight and the App Store.
 */
export type ApnsDevice = Extract<PushDevice, { provider: 'apns' }>;

/**
 * A device FCM delivers to.
 */
export type FcmDevice = Extract<PushDevice, { provider: 'fcm' }>;
