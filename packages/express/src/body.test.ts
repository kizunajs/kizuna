import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { expressAdapter, keepRawBody } from './server.js';
import { formInput, responseShapeInput, signedBodyText } from '../../core/src/adapter-testing/fixtures.js';
import { Kizuna, defineConfig } from 'kizunajs';

const createApi = () =>
    defineConfig({
        ...responseShapeInput,
        adapter: expressAdapter(),
    }).api;

const postSigned = (app: express.Express) => request(app).post('/signed').set('content-type', 'application/json').send(signedBodyText);

afterEach(() => {
    vi.restoreAllMocks();
});

describe('request bodies', () => {
    it('parses the body of its own routes', async () => {
        const app = express();
        createApi().mount(app);

        const response = await request(app).post('/validated').send({
            name: 'Ada',
        });

        expect(response.status).toBe(201);
    });

    it('uses the body an app parsed with its own express.json()', async () => {
        const app = express();
        app.use(express.json());
        createApi().mount(app);

        const response = await request(app).post('/validated').send({
            name: 'Ada',
        });

        expect(response.status).toBe(201);
    });

    it('takes the express.json() options', async () => {
        const app = express();
        createApi().mount(app, {
            json: {
                strict: false,
            },
        });

        // Without `strict: false` a JSON string is refused before validation, with no `errors`.
        const response = await request(app).post('/validated').set('content-type', 'application/json').send('"Ada"');

        expect(response.status).toBe(400);
        expect(response.body.errors).toHaveLength(1);
    });
});

describe('multipart bodies', () => {
    it('uses the form an app parsed with its own middleware', async () => {
        const app = express();
        app.use((req, _res, next) => {
            req.body = {
                tags: ['from the middleware'],
            };
            next();
        });
        defineConfig({
            ...formInput,
            adapter: expressAdapter(),
        }).api.mount(app);

        const response = await request(app).post('/tasks/multipart').field('tags', 'from the client');

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            tags: ['from the middleware'],
        });
    });

    it('leaves the form unread on a route that declares no body', async () => {
        const k = new Kizuna<{
            adapter: ReturnType<typeof expressAdapter>;
        }>();
        const routes = k.routes({
            streamAttachment: k
                .route({
                    method: 'POST',
                    path: '/attachments',
                    contentType: 'multipart/form-data',
                    responses: {
                        200: z.object({
                            received: z.string(),
                        }),
                    },
                })
                .handler(async ({ req }) => {
                    let received = '';
                    for await (const chunk of req) received += String(chunk);
                    return {
                        status: 200,
                        body: {
                            received,
                        },
                    };
                }),
        });
        const app = express();
        defineConfig({
            adapter: expressAdapter(),
            routes: [routes],
        }).api.mount(app);

        const response = await request(app).post('/attachments').field('title', 'Plan');

        expect(response.status).toBe(200);
        expect(response.body.received).toContain('name="title"');
    });
});

describe('rawBody', () => {
    it('keeps the body as sent when kizuna parses it', async () => {
        const app = express();
        createApi().mount(app);

        const response = await postSigned(app);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            rawBody: signedBodyText,
            name: 'Ada',
        });
    });

    it('keeps the body as sent when the app parses it with keepRawBody', async () => {
        const app = express();
        app.use(
            express.json({
                verify: keepRawBody,
            })
        );
        createApi().mount(app);

        const response = await postSigned(app);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            rawBody: signedBodyText,
            name: 'Ada',
        });
    });

    it('answers 500 and logs both fixes when the app parsed the body without keeping it', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const app = express();
        app.use(express.json());
        createApi().mount(app);

        const response = await postSigned(app);

        expect(response.status).toBe(500);
        expect(logged).toHaveBeenCalledWith(expect.stringContaining('mount kizuna before express.json(), or pass `verify: keepRawBody`'));
    });
});
