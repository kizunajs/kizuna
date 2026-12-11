import { describe, expect, it } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Kizuna } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import type { AddressInfo } from 'node:net';
import { fastifyAdapter, type FastifyApi } from './server.js';
import { fetchTestRequest, fetchStream, parseMultipart, readTestBody, testAdapterFeatures } from '../../core/src/adapter-testing/index.js';

interface Config {
    adapter: ReturnType<typeof fastifyAdapter>;
    groups: typeof kGroups;
}

const k = new Kizuna<Config>();

const kGroups = k.groups({
    api: 'API',
});
const config = {
    groups: kGroups,
};

describe('Fastify: handler context', () => {
    it('provides the Fastify request and reply objects', async () => {
        const contextApp = Fastify();
        const contextRoutes = k.routes({
            echo: k
                .route({
                    method: 'GET',
                    path: '/echo',
                    responses: {
                        200: z.object({
                            url: z.string(),
                        }),
                    },
                })
                .handler(({ request }) => ({
                    status: 200,
                    body: {
                        url: request.url,
                    },
                })),
        });
        const contextContract = defineConfig({
            adapter: fastifyAdapter(),
            ...config,
            routes: [contextRoutes],
        }).api;
        const contextApi = contextContract;
        await contextApi.mount(contextApp);
        await contextApp.ready();

        const response = await contextApp.inject({
            method: 'GET',
            url: '/echo',
        });
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expect(body.url).toContain('/echo');
    });
});

testAdapterFeatures({
    name: 'fastify',
    createApi: (input) => defineConfig({ ...(input as { routes: never }), adapter: fastifyAdapter() }).api as unknown as FastifyApi,
    mount: async (api, { responseValidation }) => {
        const app = Fastify();
        // Fastify reads no multipart, so an app adds its own parser before kizuna.
        app.addContentTypeParser(
            'multipart/form-data',
            {
                parseAs: 'buffer',
            },
            (request: FastifyRequest, body: Buffer) => parseMultipart(new Uint8Array(body), request.headers['content-type'] ?? '')
        );
        await api.mount(app, {
            responseValidation,
        });
        await app.ready();
        let listening = false;
        const baseUrl = async (): Promise<string> => {
            if (!listening) {
                await app.listen({
                    port: 0,
                    host: '127.0.0.1',
                });
                listening = true;
            }
            return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
        };
        return {
            close: () => app.close(),
            stream: async (mountRequest) => fetchStream(await baseUrl(), mountRequest),
            request: async (mountRequest) => {
                // inject can't send a chunked body, so that request goes over the socket.
                if (mountRequest.chunked) return fetchTestRequest(await baseUrl(), mountRequest);
                const { method, path, body, headers } = mountRequest;
                const response = await app.inject({
                    method,
                    url: path,
                    payload: body,
                    headers,
                });
                return {
                    status: response.statusCode,
                    headers: new Headers(response.headers as Record<string, string>),
                    body: readTestBody(response.body),
                    text: response.body,
                };
            },
        };
    },
});
