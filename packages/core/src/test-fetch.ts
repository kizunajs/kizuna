import { GUARDS_META, JOBS_META, jobRunnerFrom, type GuardMap, type JobsMeta } from './adapter.js';
import { answerInProcess } from './api.js';
import type { ApiDefinition, ApiPluginsOf, JobsOf, SchemesOf } from './api-definition.js';
import type { GuardReturn } from './handler-pipeline.js';
import type { JobRunner } from './job-runner.js';
import { pluginExportsOf } from './plugin-server.js';
import { PLUGIN_SERVERS_META_KEY, type PluginExportValues } from './plugin.js';
import { isSandbox } from './sandbox.js';

/**
 * What each identity's guard answers in a test, as the guard itself would
 * return it.
 */
export type TestCaller<Api extends ApiDefinition> = {
    [Name in keyof SchemesOf<Api>]?: GuardReturn<SchemesOf<Api>[Name]>;
};

type DeepPartial<Value> = Value extends (...args: never[]) => unknown
    ? Value
    : Value extends object
      ? {
            [Key in keyof Value]?: DeepPartial<Value[Key]>;
        }
      : Value;

export interface TestFetchOptions<Api extends ApiDefinition> {
    /**
     * Who makes each request. Every identity named here skips its guard and
     * answers the value given, and the route's roles and `requires` still run.
     *
     * An identity left out runs its real guard on the headers the request sends.
     *
     * @example
     * {
     *     user: {
     *         userId: '1',
     *     },
     * }
     */
    as?: TestCaller<Api>;
    /**
     * Replaces parts of what handlers and jobs receive under `plugins`. Anything
     * left out stays the plugin's own.
     *
     * @example
     * {
     *     email: {
     *         send: vi.fn(),
     *     },
     * }
     */
    plugins?: DeepPartial<PluginExportValues<ApiPluginsOf<Api>>>;
    /**
     * Replaces parts of what handlers receive under `jobs`. Anything left out
     * runs the real job.
     *
     * @example
     * {
     *     users: {
     *         indexUser: {
     *             queue: vi.fn(),
     *         },
     *     },
     * }
     */
    jobs?: DeepPartial<JobRunner<JobsOf<Api>>>;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value) as unknown;
    return prototype === Object.prototype || prototype === null;
};

const mergeDeep = (base: unknown, override: unknown): unknown => {
    if (!isPlainObject(override)) return override;
    const merged: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
    for (const [key, value] of Object.entries(override)) {
        merged[key] = mergeDeep(merged[key], value);
    }
    return merged;
};

/**
 * Returns a `fetch` that answers in this process, for a test to hand the
 * generated client. It runs only in `kizuna sandbox`, so a handler under test
 * can't reach a real service.
 *
 * @example
 * const client = createClient({
 *     baseUrl: 'http://localhost',
 *     fetch: createTestFetch(kizuna.api, {
 *         as: {
 *             user: {
 *                 userId: '1',
 *             },
 *         },
 *     }),
 * });
 */
export const createTestFetch = <Api extends ApiDefinition>(
    api: Api,
    options: TestFetchOptions<Api> = {}
): ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) => {
    if (!isSandbox()) {
        throw new Error(
            "createTestFetch runs only in the sandbox, so a handler under test can't reach a real service. Run your tests with `kizuna sandbox -- vitest`."
        );
    }
    const carried = api as unknown as Record<symbol, unknown>;

    const guards: GuardMap = {
        ...(carried[GUARDS_META] as GuardMap | undefined),
    };
    for (const [identity, answer] of Object.entries(options.as ?? {})) {
        if (answer !== undefined) guards[identity] = () => answer as Record<string, unknown>;
    }

    const plugins = mergeDeep(pluginExportsOf(api), options.plugins ?? {}) as Record<string, unknown>;
    const servers: Record<string, unknown> = {};
    for (const [slug, server] of Object.entries((carried[PLUGIN_SERVERS_META_KEY] ?? {}) as Record<string, object>)) {
        servers[slug] = {
            ...server,
            exports: plugins[slug],
        };
    }

    const realJobs = carried[JOBS_META] as JobsMeta | undefined;
    const jobs: JobsMeta | undefined = realJobs && {
        ...realJobs,
        plugins,
    };
    if (jobs && options.jobs) jobs.runner = mergeDeep(jobRunnerFrom(jobs), options.jobs) as JobsMeta['runner'];

    const tested = {
        ...carried,
        [GUARDS_META]: guards,
        [PLUGIN_SERVERS_META_KEY]: servers,
        [JOBS_META]: jobs,
    };
    return (input, init) => answerInProcess(tested, input, init);
};
