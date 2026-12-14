# @kizunajs/push-notifications

`@kizunajs/push-notifications` sends push notifications from your API to iPhone and Android apps, through APNs and FCM. Each send says whether the device is gone or the notification should be sent again.

## Installation

```sh
pnpm add @kizunajs/push-notifications
```

## Usage

```ts
// kizuna.config.ts
import { pushNotificationsPlugin } from '@kizunajs/push-notifications';

export default defineConfig({
    adapter: expressAdapter(),
    routes,
    plugins: [
        pushNotificationsPlugin({
            apns: {
                teamId: process.env.APNS_TEAM_ID,
                keyId: process.env.APNS_KEY_ID,
                privateKey: process.env.APNS_PRIVATE_KEY,
                bundleIds: ['com.example.tasks'],
            },
            fcm: {
                serviceAccount: process.env.FCM_SERVICE_ACCOUNT,
            },
        }),
    ],
});
```

Every route and job handler reaches it at `plugins.pushNotifications`:

```ts
const result = await plugins.pushNotifications.send({
    device,
    notification: {
        title: 'New task',
        body: task.title,
    },
});
```

## Documentation

[Push Notifications](https://kizunajs.com/docs/push-notifications)
