import { Hono } from 'hono';
import type { Context, Env, MiddlewareHandler, Next } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
    type AdapterRequest,
    type PathParamsResult,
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
    bodyLimitOf,
    type JobsMeta,
    pluginRoutesOf,
    pluginExportsOf,
    pluginRouterOf,
    defineAdapter,
    jobRoutes,
    jobRouter,
    jobRunnerFrom,
    sharedSegmentRoute,
    isMalformedPath,
    type Adapter,
    renderJsonResult,
    parseFetchBody,
    readBodyText,
    entriesToObject,
    headersToObject,
    isMethodOverride,
    METHOD_OVERRIDE_HEADER,
} from 'kizunajs/adapter';
import type { SecurityScheme } from 'kizunajs';

export type HonoApi<R extends Routes = Routes> = ApiWithRouter<R> & {
    readonly [GUARDS_META]?: unknown;
    readonly [SCHEMES_META]?: unknown;
    readonly [REQUEST_CONTEXT_META]?: unknown;
    readonly [JOBS_META]?: unknown;
    readonly [BODY_LIMIT_META]?: unknown;
    readonly [NESTING_LIMIT_META]?: unknown;
    readonly [METHOD_OVERRIDE_META]?: unknown;
    /**
     * Register every route on a Hono app.
     */
    mount: <E extends Env = Env>(app: Hono<E>, options?: HonoOptions) => void;
};

export interface HonoHandlerContext<E extends Env = Env> {
    c: Context<E>;
}

export interface HonoOptions {
    /**
     * Validate handler return values against the routes' response schemas.
     * Mismatches surface as 500 errors. Intended for development; disable in
     * production.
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
     * Keeps work a handler passed to `waitUntil` running after the response,
     * for a serverless host Kizuna can't find on its own.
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

/**
 * Returns the host's own `waitUntil`: Cloudflare Workers' execution context, or the Netlify context Hono passes as `c.env.context`.
 */
const hostWaitUntilOf = (c: Context<Env>): ((promise: Promise<unknown>) => void) | undefined => {
    try {
        const executionContext = c.executionCtx;
        return (promise) => executionContext.waitUntil(promise);
    } catch {
        // Hono's getter throws where the runtime has no execution context, like Node.
    }
    const netlify = (c.env as { context?: { waitUntil?: (promise: Promise<unknown>) => void } } | undefined)?.context;
    return netlify?.waitUntil === undefined ? undefined : (promise) => netlify.waitUntil!(promise);
};

const pipeline = defineAdapter<
    Request,
    Response,
    HonoHandlerContext<Env>,
    {
        c: Context<Env>;
        formatError?: ErrorFormatter<Request>;
        responseValidation?: boolean;
        waitUntil?: (promise: Promise<unknown>) => void;
    }
>({
    buildHandlerContext: (_adapterRequest, { c }) => ({ c }),
    waitUntil: (promise, { c, waitUntil }) => (waitUntil ?? hostWaitUntilOf(c))?.(promise),
    respond: (result, { c, formatError, responseValidation }) => {
        if (result.kind === 'handler-error') {
            throw result.error;
        }
        if (result.kind === 'raw-response') {
            return result.response as Response;
        }
        const rendered = renderJsonResult(result, formatError as ErrorFormatter, c.req.raw, c.req.method);
        if (rendered.stream) {
            return c.body(
                rendered.stream({
                    signal: c.req.raw.signal,
                    validate: responseValidation,
                }),
                rendered.status as ContentfulStatusCode,
                rendered.headers
            );
        }
        if (rendered.body === undefined) {
            return c.body(null, rendered.status as ContentfulStatusCode, rendered.headers);
        }
        if (rendered.raw) {
            // Strings and binary (Uint8Array/ArrayBuffer) bodies are sent as-is, never JSON-serialized.
            return c.body(rendered.body as ArrayBuffer | string, rendered.status as ContentfulStatusCode, rendered.headers);
        }
        return c.json(rendered.body as object, rendered.status as ContentfulStatusCode, rendered.headers);
    },
});

/**
 * Mount a Kizuna API onto a Hono app.
 *
 * @example
 * const app = new Hono();
 * api.mount(app);
 */
export function mountHono<E extends Env = Env>(api: HonoApi, app: Hono<E>, options?: HonoOptions): void {
    const guards = api[GUARDS_META] as GuardMap<HonoHandlerContext<Env>> | undefined;
    const schemes = api[SCHEMES_META] as Record<string, SecurityScheme> | undefined;
    const requestContext = api[REQUEST_CONTEXT_META] as RequestContextMap<HonoHandlerContext<Env>> | undefined;

    const pluginExports = pluginExportsOf(api);
    const jobsMeta = api[JOBS_META] as JobsMeta | undefined;
    const jobRunner = jobRunnerFrom(jobsMeta);
    const configBodyLimit = api[BODY_LIMIT_META] as number | undefined;
    const configNestingLimit = api[NESTING_LIMIT_META] as number | undefined;
    const mountRoute = (
        routeKey: string,
        route: RouteDefinition,
        lane: Routes,
        resolvedRouter: CoreRouter<Routes, HonoHandlerContext<Env>>,
        override = false
    ): void => {
        const method = override ? 'post' : (route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete' | 'options');
        const shared = sharedSegmentRoute(route.path);
        const kizunaHandler = async (c: Context<E>, next: Next) => {
            if (override && !isMethodOverride(c.req.method, c.req.header(METHOD_OVERRIDE_HEADER), c.req.header('content-type'))) {
                await next();
                return;
            }
            const url = new URL(c.req.url);
            const params: PathParamsResult = shared
                ? shared.readParams(url.pathname)
                : isMalformedPath(url.pathname)
                  ? {
                        kind: 'malformed-path',
                    }
                  : {
                        kind: 'matched',
                        params: c.req.param() as Record<string, string>,
                    };
            if (params.kind === 'not-found') {
                await next();
                return;
            }

            const adapterRequest: AdapterRequest<Request> = {
                request: c.req.raw,
                method: override ? 'GET' : c.req.method,
                resolution:
                    params.kind === 'malformed-path'
                        ? params
                        : {
                              kind: 'pre-resolved',
                              routeKey,
                              route,
                              params: params.params,
                          },
                query: entriesToObject(url.searchParams),
                headers: headersToObject(c.req.raw.headers),
                readBody: (r: RouteDefinition) => (override ? undefined : parseFetchBody(c.req.raw, r, bodyLimitOf(r, configBodyLimit))),
                readRawBody: (r: RouteDefinition) => (override ? '' : readBodyText(c.req.raw, bodyLimitOf(r, configBodyLimit))),
                readQuery: override
                    ? async () => entriesToObject(new URLSearchParams(await readBodyText(c.req.raw, bodyLimitOf(route, configBodyLimit))))
                    : undefined,
                configBodyLimit,
                configNestingLimit,
            };

            return pipeline.handle({
                routes: lane,
                router: resolvedRouter,
                request: adapterRequest,
                responseContext: {
                    c: c as unknown as Context<Env>,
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
        };
        (app.on as (method: string, path: string, ...handlers: MiddlewareHandler[]) => void)(
            method,
            shared?.routerPath ?? route.path,
            kizunaHandler as MiddlewareHandler
        );
    };

    // A POST standing in for a GET registers ahead of every route, so it is seen before a POST on the same path.
    const mountOverrides = (lane: Routes, resolvedRouter: CoreRouter<Routes, HonoHandlerContext<Env>>): void => {
        for (const { routeKey, route } of pipeline.eachRoute(lane, resolvedRouter)) {
            if (route.method === 'GET') mountRoute(routeKey, route, lane, resolvedRouter, true);
        }
    };

    const mountLane = (lane: Routes, resolvedRouter: CoreRouter<Routes, HonoHandlerContext<Env>>): void => {
        for (const { routeKey, route } of pipeline.eachRoute(lane, resolvedRouter)) {
            mountRoute(routeKey, route, lane, resolvedRouter);
        }
    };

    if (api[METHOD_OVERRIDE_META] === true) {
        mountOverrides(api.routes, api[ROUTER_META] as CoreRouter<Routes, HonoHandlerContext<Env>>);
        mountOverrides(pluginRoutesOf(api), pluginRouterOf(api) as CoreRouter<Routes, HonoHandlerContext<Env>>);
    }
    mountLane(api.routes, api[ROUTER_META] as CoreRouter<Routes, HonoHandlerContext<Env>>);
    mountLane(pluginRoutesOf(api), pluginRouterOf(api) as CoreRouter<Routes, HonoHandlerContext<Env>>);

    if (jobsMeta) {
        const routes = jobRoutes(jobsMeta);
        const router = jobRouter<HonoHandlerContext<Env>>(jobsMeta);
        for (const [routeKey, route] of Object.entries(routes)) {
            mountRoute(routeKey, route as RouteDefinition, routes, router);
        }
    }
}

/**
 * Serve an API on Hono. What it takes is what every route is served with.
 *
 * @example
 * // kizuna.config.ts
 * export default defineConfig({
 *     adapter: honoAdapter(),
 *     routes,
 * });
 *
 * // src/index.ts
 * kizuna.api.mount(app);
 */
export const honoAdapter = (defaults?: HonoOptions): Adapter<HonoHandlerContext<Env>, [app: Hono, options?: HonoOptions], void> => {
    const inProcess = new WeakMap<object, Hono>();
    return {
        name: 'hono',
        mount: (api, app, options) => mountHono(api as HonoApi, app, { ...defaults, ...options }),
        fetch: async (api, request) => {
            let app = inProcess.get(api);
            if (app === undefined) {
                app = new Hono();
                mountHono(api as HonoApi, app, {
                    ...defaults,
                });
                inProcess.set(api, app);
            }
            return app.fetch(request);
        },
    };
};
