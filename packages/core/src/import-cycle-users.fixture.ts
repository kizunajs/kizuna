import { z } from 'zod';
import { Kizuna } from './kizuna.js';
import { TaskSchema } from './import-cycle-tasks.fixture.js';

const k = new Kizuna();

export const UserSchema = z.object({
    id: z.string(),
    name: z.string(),
});

export const userRoutes = k.routes({
    listUserTasks: k.route({
        method: 'GET',
        path: '/users/:id/tasks',
        pathParams: z.object({
            id: z.string(),
        }),
        responses: {
            200: z.array(TaskSchema),
        },
    }),
});
