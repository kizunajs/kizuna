import { z } from 'zod';
import { Kizuna } from './kizuna.js';
import { UserSchema } from './import-cycle-users.fixture.js';

const k = new Kizuna();

export const TaskSchema = z.object({
    id: z.string(),
    title: z.string(),
    get assignee() {
        return UserSchema.optional();
    },
});

export const taskRoutes = k.routes({
    getTask: k.route({
        method: 'GET',
        path: '/tasks/:id',
        pathParams: z.object({
            id: z.string(),
        }),
        responses: {
            200: TaskSchema,
        },
    }),
});
