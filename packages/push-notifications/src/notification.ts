/**
 * What a push notification shows, and what the app reads when it is opened.
 */
export interface PushNotification {
    /**
     * The first line, in bold.
     */
    title?: string;
    /**
     * The text under the title.
     */
    body: string;
    /**
     * Values the app reads when the notification is opened.
     *
     * @example
     * data: {
     *     taskId: task.id,
     * },
     */
    data?: Record<string, string>;
    /**
     * The stack an iPhone puts the notification in, together with the others that
     * have the same id. Android ignores it.
     *
     * @example
     * threadId: `task-${task.id}`,
     */
    threadId?: string;
}

/**
 * What came of sending a push notification to one device.
 */
export type PushResult =
    | {
          /**
           * APNs or FCM took the notification. Neither says whether it was shown.
           */
          status: 'sent';
          /**
           * The id APNs or FCM gave the notification.
           */
          id?: string;
      }
    | {
          /**
           * The token no longer reaches the app, because it was uninstalled or
           * the token changed. Delete the device.
           */
          status: 'unregistered';
          /**
           * Why, as APNs or FCM put it.
           */
          reason: string;
      }
    | {
          /**
           * APNs or FCM could not take it now. Send it again later.
           */
          status: 'retry';
          /**
           * Why, as APNs or FCM put it.
           */
          reason: string;
          /**
           * How long APNs or FCM asked you to wait, when it said.
           */
          retryAfterSeconds?: number;
      }
    | {
          /**
           * It was refused, and sending again won't help. Keep the device.
           */
          status: 'failed';
          /**
           * Why, as APNs or FCM put it, or which option the plugin is missing.
           */
          reason: string;
      };
