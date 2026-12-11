import { Kizuna } from 'kizunajs';
import { FileSchema } from 'kizunajs/schemas';
import { UserId } from '@kizunajs-demo/shared';
import { z } from 'zod';
import { k } from '../k';

const PhotoVisibilitySchema = Kizuna.model({
    title: 'PhotoVisibility',
    schema: z.enum(['everyone', 'only-me']),
});

export const photos = k.routes.photos({
    addPhotos: k
        .route({
            method: 'POST',
            path: '/photos',
            auth: false,
            contentType: 'multipart/form-data',
            body: z.object({
                ownerId: UserId,
                visibility: PhotoVisibilitySchema,
                tags: z.array(z.string()),
                photos: z.array(FileSchema),
            }),
            responses: {
                201: z.object({
                    ownerId: UserId,
                    visibility: PhotoVisibilitySchema,
                    tags: z.array(z.string()),
                    photos: z.array(
                        z.object({
                            name: z.string(),
                            size: z.int(),
                        })
                    ),
                }),
            },
            summary: 'Add photos, answered with what the server received',
        })
        .handler(({ body }) => ({
            status: 201,
            body: {
                ...body,
                photos: body.photos.map((photo) => ({
                    name: photo.name,
                    size: photo.size,
                })),
            },
        })),
});
