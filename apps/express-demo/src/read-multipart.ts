import express, { type RequestHandler } from 'express';
import { entriesToObject } from 'kizunajs/adapter';

export const readMultipart: RequestHandler[] = [
    express.raw({
        type: 'multipart/form-data',
        limit: '1mb',
    }),
    async (req, _res, next) => {
        const parts = new Response(req.body, {
            headers: {
                'content-type': req.headers['content-type'] ?? '',
            },
        });
        req.body = entriesToObject(await parts.formData());
        next();
    },
];
