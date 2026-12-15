import { HANDLER } from './types.js';
import { pluginExportsOf, servedJobsOf } from './plugin-server.js';
import type { z } from 'zod';
import type { ApiDefinition } from './api-definition.js';
import {
    assembleApi,
    routerFromRoutes,
    warnUnsupportedJobOptions,
    ADAPTER_META,
    JOBS_META,
    type ApiParts,
    type ApiWithRouter,
} from './adapter.js';
import type { AnyAdapter, MountArgsOf, MountedOf } from './adapter.js';
import type { Jobs, JobsConfig } from './jobs.js';
import type { JobTransport } from './job-transport.js';
import type { JobErrorHandler } from './job-runner.js';
import type { ApiPlugins } from './plugin.js';
import type { Routes } from './types.js';
import type { SecurityScheme } from './security-scheme.js';
import type { GroupSet } from './groups.js';
import type { RequestContextSchema } from './request-context.js';

/**
 * What an api answers on, and how it reaches a framework: the definition it was
 * assembled from, plus `mount`.
 */
export type Api<C extends ApiDefinition, AdapterValue> = C &
    ApiWithRouter<C['routes']> & {
        /**
         * Register every route on the framework the adapter serves.
         */
        mount: (...args: MountArgsOf<AdapterValue>) => MountedOf<AdapterValue>;
        /**
         * Answer a request in this process, the way `fetch` would over HTTP. Guards, validation and the handler all
         * run and nothing crosses the network. A path is the route's own: `/users/1`.
         *
         * @example
         * const client = createClient({
         *     baseUrl: 'http://localhost',
         *     fetch: kizuna.api.fetch,
         * });
         */
        fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
    };

/**
 * The parts an api carries beyond its routes: one guard per identity, one
 * resolver per request context, and each plugin's server half.
 */
export interface ApiImplementations {
    guards?: Record<string, unknown>;
    requestContext?: Record<string, unknown>;
    plugins?: Record<string, unknown>;
    jobs?: Record<string, unknown>;
    tools?: Record<string, unknown>;
    /**
     * Carries a queued job to whatever runs it. Without one, `queue` runs the
     * job in this process and it is lost on a crash.
     */
    jobTransport?: JobTransport;
    onJobError?: JobErrorHandler;
}

export interface BuildApiConfig {
    groups?: GroupSet;
    securitySchemes?: Record<string, SecurityScheme>;
    guardSchema?: z.ZodType;
    requestContext?: Record<string, RequestContextSchema>;
    validation?: {
        issueCodes?: readonly string[];
    };
    jobsConfig?: JobsConfig;
    adapter?: AnyAdapter;
}

/**
 * The handler tree a jobs or tools tree already carries, mirroring its shape so
 * the runners find each declaration's own handler.
 */
const handlersFrom = (declarations: Record<string, unknown>): Record<string, unknown> => {
    const handlers: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(declarations)) {
        if (!value || typeof value !== 'object') continue;
        const compiled = value as { definition?: Record<symbol, unknown> };
        if (compiled.definition) {
            if (compiled.definition[HANDLER]) handlers[key] = compiled.definition[HANDLER];
            continue;
        }
        handlers[key] = handlersFrom(value as Record<string, unknown>);
    }
    return handlers;
};

/**
 * Assemble an api and its implementations into the object a framework
 * mounts. The handlers come from the routes, jobs and tools themselves.
 */
export const buildApi = (
    contract: ApiDefinition,
    implementations: ApiImplementations,
    adapter: AnyAdapter | undefined
): Record<string, unknown> => {
    const jobs = servedJobsOf(contract);
    warnUnsupportedJobOptions(jobs, implementations.jobTransport);
    const parts: ApiParts = {
        router: routerFromRoutes(contract.routes),
        guards: implementations.guards,
        requestContext: implementations.requestContext,
        plugins: implementations.plugins,
    } as ApiParts;

    // At runtime the contract holds each plugin resolved, its options validated and `setup` run.
    const assembled = assembleApi(contract as unknown as Parameters<typeof assembleApi>[0], parts) as Record<string | symbol, unknown>;
    const api = Object.assign(assembled, contract, {
        [ADAPTER_META]: adapter,
        [JOBS_META]: jobs
            ? {
                  jobs,
                  handlers: handlersFrom(jobs as unknown as Record<string, unknown>),
                  config: contract.jobsConfig,
                  transport: implementations.jobTransport,
                  onError: implementations.onJobError,
                  plugins: pluginExportsOf(assembled),
              }
            : undefined,
    }) as Record<string, unknown>;

    api.mount = (...args: unknown[]) => {
        if (!adapter) {
            throw new Error('This api has no adapter to mount on. Name one under `adapter` in `defineConfig`.');
        }
        return (adapter.mount as (api: unknown, ...rest: unknown[]) => unknown)(api, ...args);
    };

    api.fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => answerInProcess(api, input, init);

    return api;
};

/**
 * Answers a request in this process with the adapter the api was built with.
 */
export const answerInProcess = async (api: object, input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const adapter = (api as Record<symbol, unknown>)[ADAPTER_META] as AnyAdapter | undefined;
    if (!adapter) {
        throw new Error('This api has no adapter to answer requests with. Name one under `adapter` in `defineConfig`.');
    }
    if (!adapter.fetch) {
        throw new Error(`The ${adapter.name} adapter cannot answer a request in process.`);
    }
    return adapter.fetch(api as ApiWithRouter, requestOf(input, init));
};

/**
 * A `Request` for `fetch`'s arguments. A path alone resolves against `http://localhost`.
 */
const requestOf = (input: string | URL | Request, init?: RequestInit): Request => {
    if (input instanceof Request) return init === undefined ? input : new Request(input, init);
    return new Request(new URL(input, 'http://localhost'), init);
};

/**
 * What a config declares, before anything serves it.
 */
export interface ApiDeclaration<R extends Routes, J extends Jobs, P extends ApiPlugins> {
    routes: R;
    jobs?: J;
    plugins?: P;
}

export { assembleApi };
