import type { Request, Response, NextFunction, RequestHandler, Router as ExpressRouter } from 'express';
import express, { Router as createExpressRouter, json, raw, text, urlencoded } from 'express';
import { inject } from 'light-my-request';
import { Readable, pipeline } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';
import {
    type AdapterRequest,
    type RouteDefinition,
    type Routes,
    type Router as CoreRouter,
    type ApiWithRouter,
    type ErrorFormatter,
    type GuardMap,
    type RequestContextMap,
    ROUTER_META,
    GUARDS_META,
    SCHEMES_META,
    REQUEST_CONTEXT_META,
    JOBS_META,
    BODY_LIMIT_META,
    NESTING_LIMIT_META,
    METHOD_OVERRIDE_META,
    type JobsMeta,
    pluginRoutesOf,
    pluginExportsOf,
    pluginRouterOf,
    defineAdapter,
    renderJsonResult,
    type RenderedResult,
    jobRoutes,
    jobRouter,
    jobRunnerFrom,
    sharedSegmentRoute,
    type PathParamsResult,
    type Adapter,
    entriesToObject,
    parseMultipartBody,
    isMethodOverride,
    METHOD_OVERRIDE_HEADER,
    injectedRequestOf,
    responseOfInjected,
    bodyLimitOf,
    checkBodyHeaders,
    ContentTooLargeError,
} from 'kizunajs/adapter';
import type { SecurityScheme } from 'kizunajs';

export type ExpressApi<R extends Routes = Routes> = ApiWithRouter<R> & {
    readonly [GUARDS_META]?: unknown;
    readonly [SCHEMES_META]?: unknown;
    readonly [REQUEST_CONTEXT_META]?: unknown;
    readonly [JOBS_META]?: unknown;
    readonly [BODY_LIMIT_META]?: unknown;
    readonly [NESTING_LIMIT_META]?: unknown;
    readonly [METHOD_OVERRIDE_META]?: unknown;
    /**
     * Register every route on an Express app or router.
     */
    mount: (app: AppLike, options?: ExpressOptions) => ExpressRouter;
};

/**
 * The Express request and response passed to each handler.
 */
export interface ExpressHandlerContext {
    req: Request;
    res: Response;
}

declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Express {
        interface Request {
            kizunaRoute?: RouteDefinition;
            /**
             * The params of a route with several params in one segment, read by kizuna's matcher.
             */
            kizunaParams?: PathParamsResult;
            /**
             * The body as it was sent, kept by {@link keepRawBody}.
             */
            rawBody?: Buffer;
            /**
             * Set when kizuna parsed this request's body itself.
             */
            kizunaParsedBody?: true;
            /**
             * Why kizuna's parser refused this request's body, which the route answers.
             */
            kizunaBodyError?: unknown;
        }
    }
}

/**
 * Keep the body as it was sent, for routes with `rawBody: true`. Pass it as the
 * `verify` option of an `express.json()` your app runs before kizuna.
 *
 * @example
 * app.use(
 *     express.json({
 *         verify: keepRawBody,
 *     })
 * );
 */
export const keepRawBody = (req: IncomingMessage, _res: ServerResponse, buffer: Buffer): void => {
    (req as Request).rawBody = buffer;
};

type JsonOptions = Omit<NonNullable<Parameters<typeof json>[0]>, 'limit' | 'inflate' | 'verify'>;

/**
 * Parse a kizuna route's body, unless the app already parsed it. The parser
 * keeps the text as well, for routes with `rawBody: true`.
 */
const bodyParserFor = (route: RouteDefinition, jsonOptions: JsonOptions | undefined, limit: number): RequestHandler | undefined => {
    // A multipart route with no `body` is left unread, so its handler can stream `req` itself.
    if (route.contentType === 'multipart/form-data' && route.body === undefined) return undefined;
    const parse: RequestHandler =
        route.contentType === 'multipart/form-data'
            ? raw({
                  type: 'multipart/form-data',
                  limit,
                  inflate: false,
              })
            : route.contentType === 'application/x-www-form-urlencoded'
              ? urlencoded({
                    extended: false,
                    limit,
                    inflate: false,
                    verify: keepRawBody,
                })
              : json({
                    ...jsonOptions,
                    limit,
                    inflate: false,
                    verify: keepRawBody,
                });
    return (req, res, next) => {
        // A body refused from its headers is never read, and the route answers the refusal.
        if (req.body !== undefined || checkBodyHeaders(route, req.headers, limit) !== undefined) {
            next();
            return;
        }
        req.kizunaParsedBody = true;
        parse(req, res, (error?: unknown) => {
            if (error !== undefined) {
                req.kizunaBodyError = (error as { type?: string }).type === 'entity.too.large' ? new ContentTooLargeError(limit) : error;
            }
            next();
        });
    };
};

/**
 * Reads a method-override POST's form body as text, up to the GET route's body limit. A body
 * another middleware already parsed is left as it is.
 */
const overrideBodyParserFor = (limit: number): RequestHandler => {
    const parse = text({
        type: 'application/x-www-form-urlencoded',
        limit,
        inflate: false,
    });
    return (req, res, next) => {
        parse(req, res, (error?: unknown) => {
            if (error !== undefined) {
                req.kizunaBodyError = (error as { type?: string }).type === 'entity.too.large' ? new ContentTooLargeError(limit) : error;
            }
            next();
        });
    };
};

/**
 * The body text for a `rawBody` route: what the parser kept, an empty body when
 * kizuna parsed and there was none, or `undefined` when the app's own parser
 * consumed it without keeping it.
 */

const rawBodyOf = (req: Request): string | undefined => {
    if (req.rawBody !== undefined) return req.rawBody.toString('utf8');
    return req.kizunaParsedBody === true ? '' : undefined;
};

export interface ExpressOptions {
    /**
     * Validate handler return values against the route's response schemas.
     * Mismatches surface as 500 errors. Enable in development.
     *
     * @default false
     */
    responseValidation?: boolean;
    /**
     * Reshape error (status >= 400) response bytes before they are sent. See
     * {@link ErrorFormatter}.
     */
    formatError?: ErrorFormatter<Request>;
    /**
     * The options for `express.json()`, like `strict`, used to parse the
     * bodies of kizuna's own routes. The size limit is each route's
     * `bodyLimit`. An `express.json()` your app runs first takes precedence,
     * and kizuna uses the body it parsed.
     *
     * @example
     * json: {
     *     strict: false,
     * }
     */
    json?: JsonOptions;
    /**
     * Keeps work a handler passed to `waitUntil` running after the response,
     * on a serverless host that stops the function once it answers. Leave it
     * out on a server whose process keeps running.
     *
     * @example
     * import { waitUntil } from '@vercel/functions';
     *
     * api.mount(app, {
     *     waitUntil,
     * });
     */
    waitUntil?: (promise: Promise<unknown>) => void;
}

export interface AppLike {
    use: (router: ExpressRouter) => unknown;
}

interface ExpressResponseContext {
    res: Response;
    next: NextFunction;
    formatError?: ErrorFormatter<Request>;
    responseValidation?: boolean;
    waitUntil?: (promise: Promise<unknown>) => void;
}

const writeStream = (open: NonNullable<RenderedResult['stream']>, res: ServerResponse, validate: boolean | undefined): void => {
    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableFinished) controller.abort();
    });
    res.flushHeaders();
    const stream = open({
        signal: controller.signal,
        validate,
    });
    pipeline(Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]), res, () => undefined);
};

/**
 * Write a web `Response` to a node response. Plugins answer in web terms to stay
 * adapter-agnostic, so the translation belongs here.
 */
const writeWebResponse = async (response: unknown, res: Response): Promise<void> => {
    if (!(response instanceof globalThis.Response)) return;
    res.status(response.status);
    response.headers.forEach((value, name) => res.setHeader(name, value));
    if (!response.body) {
        res.end();
        return;
    }
    pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res, () => undefined);
};

const adapter = defineAdapter<Request, void, ExpressHandlerContext, ExpressResponseContext>({
    buildHandlerContext: (adapterRequest, { res }) => ({
        req: adapterRequest.request,
        res,
    }),
    waitUntil: (promise, { waitUntil }) => waitUntil?.(promise),
    respond: (result, { res, next, formatError, responseValidation }) => {
        if (result.kind === 'handler-error') {
            next(result.error);
            return;
        }
        if (result.kind === 'raw-response') {
            void writeWebResponse(result.response, res);
            return;
        }
        if (res.headersSent) return;
        if (result.kind === 'not-found' || result.kind === 'method-not-allowed') {
            next();
            return;
        }
        // Express strips HEAD content in res.send itself, so requestMethod stays unset.
        const rendered = renderJsonResult(result, formatError as ErrorFormatter, res.req);
        for (const [key, value] of Object.entries(rendered.headers)) {
            res.setHeader(key, value);
        }
        if (rendered.stream) {
            res.status(rendered.status);
            if (res.req.method === 'HEAD') {
                res.end();
                return;
            }
            writeStream(rendered.stream, res, responseValidation);
            return;
        }
        if (rendered.body === undefined) {
            res.status(rendered.status).end();
        } else if (rendered.raw) {
            const body = rendered.body;
            // Strings go out as-is; binary (Uint8Array/Buffer) is sent as bytes, never JSON-serialized.
            res.status(rendered.status).send(typeof body === 'string' || Buffer.isBuffer(body) ? body : Buffer.from(body as Uint8Array));
        } else {
            res.status(rendered.status).json(rendered.body);
        }
    },
});

/**
 * Mount a Kizuna API onto an Express app.
 *
 * @example
 * api.mount(app);
 */
export function mountExpress(api: ExpressApi, app: AppLike, options?: ExpressOptions): ExpressRouter {
    const guards = api[GUARDS_META] as GuardMap<ExpressHandlerContext> | undefined;
    const schemes = api[SCHEMES_META] as Record<string, SecurityScheme> | undefined;
    const requestContext = api[REQUEST_CONTEXT_META] as RequestContextMap<ExpressHandlerContext> | undefined;

    const pluginExports = pluginExportsOf(api);
    const jobsMeta = api[JOBS_META] as JobsMeta | undefined;
    const configBodyLimit = api[BODY_LIMIT_META] as number | undefined;
    const configNestingLimit = api[NESTING_LIMIT_META] as number | undefined;
    const jobRunner = jobRunnerFrom(jobsMeta);
    const expressRouter = createExpressRouter();

    const mountRoute = (
        routeKey: string,
        route: RouteDefinition,
        routes: Routes,
        router: CoreRouter<Routes, ExpressHandlerContext>,
        override = false
    ): void => {
        const method = override ? 'post' : (route.method.toLowerCase() as 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete' | 'options');
        const parseBody = override
            ? overrideBodyParserFor(bodyLimitOf(route, configBodyLimit))
            : bodyParserFor(route, options?.json, bodyLimitOf(route, configBodyLimit));
        const shared = sharedSegmentRoute(route.path);
        expressRouter[method](
            route.path,
            (req: Request, _res: Response, next: NextFunction) => {
                if (override && !isMethodOverride(req.method, req.headers[METHOD_OVERRIDE_HEADER], req.headers['content-type'])) {
                    next('route');
                    return;
                }
                if (shared) {
                    const params = shared.readParams(req.path);
                    if (params.kind === 'not-found') {
                        next('route');
                        return;
                    }
                    req.kizunaParams = params;
                }
                req.kizunaRoute = route;
                next();
            },
            ...(parseBody === undefined ? [] : [parseBody]),
            async (req: Request, res: Response, next: NextFunction) => {
                const adapterRequest: AdapterRequest<Request> = {
                    request: req,
                    method: override ? 'GET' : req.method,
                    resolution:
                        req.kizunaParams?.kind === 'malformed-path'
                            ? req.kizunaParams
                            : {
                                  kind: 'pre-resolved',
                                  routeKey,
                                  route,
                                  params:
                                      req.kizunaParams?.kind === 'matched'
                                          ? req.kizunaParams.params
                                          : (req.params as Record<string, string>),
                              },
                    query: req.query,
                    headers: req.headers,
                    readBody: () => {
                        if (override) return undefined;
                        if (req.kizunaBodyError !== undefined) throw req.kizunaBodyError;
                        if (route.contentType === 'multipart/form-data' && Buffer.isBuffer(req.body)) {
                            return parseMultipartBody(req.body, req.headers['content-type'] ?? '');
                        }
                        return req.body;
                    },
                    configBodyLimit,
                    configNestingLimit,
                    readRawBody: () => {
                        if (override) return '';
                        if (req.kizunaBodyError !== undefined) throw req.kizunaBodyError;
                        return rawBodyOf(req);
                    },
                    readQuery: override
                        ? () => {
                              if (req.kizunaBodyError !== undefined) throw req.kizunaBodyError;
                              return typeof req.body === 'string' ? entriesToObject(new URLSearchParams(req.body)) : (req.body ?? {});
                          }
                        : undefined,
                };
                await adapter.handle({
                    routes,
                    router,
                    request: adapterRequest,
                    responseContext: {
                        res,
                        next,
                        formatError: options?.formatError,
                        responseValidation: options?.responseValidation,
                        waitUntil: options?.waitUntil,
                    },
                    guards,
                    schemes,
                    requestContext,
                    pluginExports,
                    jobs: jobRunner,
                    responseValidation: options?.responseValidation,
                });
            }
        );
    };

    // A POST standing in for a GET registers ahead of every route, so it is seen before a POST on the same path.
    const mountOverrides = (routes: Routes, router: CoreRouter<Routes, ExpressHandlerContext>): void => {
        for (const { routeKey, route } of adapter.eachRoute(routes, router)) {
            if (route.method === 'GET') mountRoute(routeKey, route, routes, router, true);
        }
    };

    const mountLane = (routes: Routes, router: CoreRouter<Routes, ExpressHandlerContext>): void => {
        // A GET layer answers HEAD too, so a declared HEAD route registers first or is never reached.
        const declaredRoutes = [...adapter.eachRoute(routes, router)].sort(
            (left, right) => Number(right.route.method === 'HEAD') - Number(left.route.method === 'HEAD')
        );
        for (const { routeKey, route } of declaredRoutes) {
            mountRoute(routeKey, route, routes, router);
        }
    };

    if (api[METHOD_OVERRIDE_META] === true) {
        mountOverrides(api.routes, api[ROUTER_META] as CoreRouter<Routes, ExpressHandlerContext>);
        mountOverrides(pluginRoutesOf(api), pluginRouterOf(api) as CoreRouter<Routes, ExpressHandlerContext>);
    }
    mountLane(api.routes, api[ROUTER_META] as CoreRouter<Routes, ExpressHandlerContext>);
    mountLane(pluginRoutesOf(api), pluginRouterOf(api) as CoreRouter<Routes, ExpressHandlerContext>);

    if (jobsMeta) {
        const routes = jobRoutes(jobsMeta);
        const router = jobRouter<ExpressHandlerContext>(jobsMeta);
        for (const [routeKey, route] of Object.entries(routes)) {
            mountRoute(routeKey, route as RouteDefinition, routes, router);
        }
    }

    app.use(expressRouter);

    return expressRouter;
}

/**
 * An Express app for injected requests. light-my-request rewrites the prototypes behind an app's request and response,
 * and Express shares those between every app in the process, so this app gets copies of its own and the app serving
 * real requests is never touched.
 */
const injectableExpress = (): ReturnType<typeof express> => {
    const app = express();
    const ownedBy = {
        app: {
            configurable: true,
            enumerable: true,
            writable: true,
            value: app,
        },
    };
    const request = Object.create(IncomingMessage.prototype, Object.getOwnPropertyDescriptors(express.request)) as object;
    const response = Object.create(ServerResponse.prototype, Object.getOwnPropertyDescriptors(express.response)) as object;
    app.request = Object.create(request, ownedBy) as typeof app.request;
    app.response = Object.create(response, ownedBy) as typeof app.response;
    return app;
};

/**
 * Serve an API on Express. What it takes is what every route is served with.
 *
 * @example
 * // kizuna.config.ts
 * export default defineConfig({
 *     adapter: expressAdapter(),
 *     routes,
 * });
 *
 * // src/index.ts
 * kizuna.api.mount(app);
 */
export const expressAdapter = (
    defaults?: ExpressOptions
): Adapter<ExpressHandlerContext, [app: AppLike, options?: ExpressOptions], ExpressRouter> => {
    const inProcess = new WeakMap<object, ReturnType<typeof express>>();
    return {
        name: 'express',
        mount: (api, app, options) => mountExpress(api as ExpressApi, app, { ...defaults, ...options }),
        // Express answers only on a socket, so the request is injected the way Fastify's own `inject` does.
        fetch: async (api, request) => {
            let app = inProcess.get(api);
            if (app === undefined) {
                app = injectableExpress();
                mountExpress(api as ExpressApi, app, {
                    ...defaults,
                });
                inProcess.set(api, app);
            }
            const injected = await injectedRequestOf(request);
            const response = await inject(app as never, {
                method: injected.method as never,
                url: injected.url,
                headers: injected.headers,
                ...(injected.body === undefined
                    ? {}
                    : {
                          body: Buffer.from(injected.body),
                      }),
                payloadAsStream: true,
            });
            return responseOfInjected(response);
        },
    };
};
