import { createPrivateKey, type KeyObject } from 'node:crypto';
import { z } from 'zod';

/**
 * Reads a PEM key, taking a literal `\n` as a line break.
 */
const readPrivateKey = (pem: string): KeyObject | undefined => {
    try {
        return createPrivateKey(pem.replaceAll('\\n', '\n'));
    } catch {
        return undefined;
    }
};

const ApnsPrivateKeySchema = z.string().transform((pem, context) => {
    const key = readPrivateKey(pem);
    if (key === undefined || key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        context.addIssue({
            code: 'custom',
            message: 'must be the APNs key from the .p8 file Apple gives you',
        });
        return z.NEVER;
    }
    return key;
});

const ServiceAccountFieldsSchema = z.object({
    project_id: z.string().min(1),
    client_email: z.string().min(1),
    private_key: z.string().transform((pem, context) => {
        const key = readPrivateKey(pem);
        if (key === undefined || key.asymmetricKeyType !== 'rsa') {
            context.addIssue({
                code: 'custom',
                message: 'must be the RSA key in the service account',
            });
            return z.NEVER;
        }
        return key;
    }),
});

const ServiceAccountSchema = z
    .string()
    .transform((json, context): unknown => {
        try {
            return JSON.parse(json);
        } catch {
            context.addIssue({
                code: 'custom',
                message: "must be the service account's JSON key",
            });
            return z.NEVER;
        }
    })
    .pipe(ServiceAccountFieldsSchema);

export const PushNotificationsPluginOptionsSchema = z.object({
    /**
     * The key that sends to iPhone apps through Apple Push Notification service.
     * Leave it out where the key isn't set, and sends to APNs devices answer
     * `failed`.
     *
     * @example
     * apns: {
     *     teamId: process.env.APNS_TEAM_ID,
     *     keyId: process.env.APNS_KEY_ID,
     *     privateKey: process.env.APNS_PRIVATE_KEY,
     *     bundleIds: ['com.example.tasks'],
     * },
     */
    apns: z
        .object({
            /**
             * The Team ID of the Apple developer account that made the key.
             */
            teamId: z.string().min(1),
            /**
             * The Key ID Apple shows beside the key.
             */
            keyId: z.string().min(1),
            /**
             * The key from the `.p8` file Apple gives you. A literal `\n` reads as
             * a line break, so the key fits in one environment variable.
             */
            privateKey: ApnsPrivateKeySchema,
            /**
             * The bundle ids of the apps the plugin sends to. A device from any
             * other app answers `failed`.
             *
             * @example
             * bundleIds: ['com.example.tasks', 'com.example.tasks.dev'],
             */
            bundleIds: z.array(z.string().min(1)).min(1),
        })
        .optional(),
    /**
     * The service account that sends to Android apps through Firebase Cloud
     * Messaging. Leave it out where the key isn't set, and sends to FCM devices
     * answer `failed`.
     *
     * @example
     * fcm: {
     *     serviceAccount: process.env.FCM_SERVICE_ACCOUNT,
     * },
     */
    fcm: z
        .object({
            /**
             * The service account's JSON key, as Firebase downloads it. The
             * account needs permission to send with Firebase Cloud Messaging.
             */
            serviceAccount: ServiceAccountSchema,
        })
        .optional(),
});

/**
 * The options after parsing, with each key read into a `KeyObject`.
 */
export type PushNotificationsOptions = z.output<typeof PushNotificationsPluginOptionsSchema>;

/**
 * What the plugin needs to send through APNs.
 */
export type ApnsOptions = NonNullable<PushNotificationsOptions['apns']>;

/**
 * What the plugin needs to send through FCM.
 */
export type FcmOptions = NonNullable<PushNotificationsOptions['fcm']>;
