import { Kizuna } from 'kizunajs';
import { FileSchema } from 'kizunajs/schemas';
import { UserId } from '@kizunajs-demo/shared';
import { z } from 'zod';
import { k } from '../k';

const PhotoVisibilitySchema = Kizuna.model({
    title: 'PhotoVisibility',
    schema: z.enum(['everyone', 'only-me']),
});

const CoverPhotoSchema = Kizuna.model({
    title: 'CoverPhoto',
    schema: z.object({
        photo: FileSchema,
        caption: z.string(),
    }),
});

const PhotoSchema = Kizuna.model({
    title: 'Photo',
    schema: z.object({
        name: z.string(),
        caption: z.string(),
        sizes: z.record(
            z.string(),
            z.object({
                width: z.number(),
                url: z.string(),
            })
        ),
        details: z.record(z.string(), z.unknown()),
    }),
});

const CommentFormSchema = z.object({
    authorId: UserId,
    text: z.string(),
    visibility: PhotoVisibilitySchema,
    tags: z.array(z.string()),
    rating: z.int().optional(),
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
    setCoverPhoto: k
        .route({
            method: 'PUT',
            path: '/photos/cover',
            auth: false,
            contentType: 'multipart/form-data',
            body: CoverPhotoSchema,
            responses: {
                200: PhotoSchema,
            },
            summary: 'Set the cover photo, answered with its sizes and file details',
        })
        .handler(({ body }) => ({
            status: 200,
            body: {
                name: body.photo.name,
                caption: body.caption,
                sizes: {
                    small: {
                        width: 320,
                        url: '/photos/cover-320.png',
                    },
                    large: {
                        width: 1280,
                        url: '/photos/cover-1280.png',
                    },
                },
                details: {
                    size: body.photo.size,
                    type: body.photo.type,
                },
            },
        })),
    addComment: k
        .route({
            method: 'POST',
            path: '/photos/comments',
            auth: false,
            contentType: 'application/x-www-form-urlencoded',
            body: CommentFormSchema,
            responses: {
                201: CommentFormSchema,
            },
            summary: 'Add a comment from a web form, answered with what the server received',
        })
        .handler(({ body }) => ({
            status: 201,
            body,
        })),
});
