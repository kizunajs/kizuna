import type { Embeddings, EmbeddingsFields } from './embeddings.js';
import type { AuthoredJobDefinition, JobHandlerReturn } from './jobs.js';
import type { JobQueueOptions } from './job-runner.js';
import type { AnyAdapter, HandlerContextOf } from './adapter.js';
import type { RequestContextValues } from './handler-pipeline.js';
import type { RequestContextSchema } from './request-context.js';
import type { SecurityScheme } from './security-scheme.js';
import type { PluginArgs, PluginList, PluginsBySlug } from './plugin.js';
import type { GroupOptions, GroupSet } from './groups.js';
import type { z } from 'zod';

/**
 * What one API is made of, written by `kizuna generate` and handed to
 * `new Kizuna<Config>()`. Everything a handler receives beyond its own inputs,
 * and every name kizuna checks a route against, is read from it.
 *
 * @example
 * ```ts
 * // src/kizuna.types.ts, generated
 * export interface Config {
 *     adapter: ReturnType<typeof expressAdapter>;
 *     groups: typeof groups;
 *     auth: { identities: { user: typeof user } };
 *     jobs: typeof jobs;
 * }
 * ```
 */
export interface KizunaConfigShape {
    adapter?: unknown;
    groups?: unknown;
    auth?: {
        identities?: unknown;
        guardSchema?: unknown;
    };
    requestContext?: unknown;
    validation?: {
        issueCodes?: string;
    };
    jobs?: unknown;
    embeddings?: unknown;
    plugins?: unknown;
}

/**
 * One job, as a handler reaches it.
 */
export interface JobFnOf<Definition extends AuthoredJobDefinition> {
    /**
     * Run the job now and resolve to what its handler returned.
     */
    run: Definition extends { input: z.ZodType }
        ? (input: z.input<Definition['input']>) => Promise<JobHandlerReturn<Definition>>
        : () => Promise<JobHandlerReturn<Definition>>;
    /**
     * Put the job in line and answer without waiting for it.
     */
    queue: Definition extends { input: z.ZodType }
        ? (message: { input: z.input<Definition['input']> } & JobQueueOptions) => Promise<void>
        : (message?: JobQueueOptions) => Promise<void>;
}

/**
 * A tree of jobs, as a handler reaches them.
 */
export type JobsOfTree<Tree> = {
    [Key in keyof Tree]: Tree[Key] extends { definition: infer Definition extends AuthoredJobDefinition }
        ? JobFnOf<Definition>
        : JobsOfTree<Tree[Key]>;
};

/**
 * The groups a config declares, or none.
 */
export type ConfiguredGroups<Config> = Config extends { groups: GroupSet<infer Groups extends Record<string, GroupOptions | string>> }
    ? Groups
    : {};
export type ConfiguredCodes<Config> = Config extends { validation: { issueCodes: infer Codes extends string } } ? Codes : never;
export type ConfiguredIdentities<Config> = Config extends { auth: { identities: infer Identities extends Record<string, SecurityScheme> } }
    ? Identities
    : Record<string, never>;
export type ConfiguredRequestContextSchemas<Config> = Config extends {
    requestContext: infer Declarations extends Record<string, RequestContextSchema>;
}
    ? Declarations
    : Record<string, never>;
export type ConfiguredGuardSchema<Config> = Config extends { auth: { guardSchema: infer Schema extends z.ZodType } } ? Schema : undefined;
export type ConfiguredAdapterValue<Config> = Config extends { adapter: infer Adapter extends AnyAdapter } ? Adapter : undefined;

export type ConfiguredJobs<Config> = Config extends { jobs: infer Tree } ? { jobs: JobsOfTree<Tree> } : {};
/**
 * The `embeddings` every handler receives.
 */
export type ConfiguredEmbeddings<Config> = Config extends { embeddings: infer Declared }
    ? {
          embeddings: {
              readonly [Key in keyof Declared]: Embeddings<
                  Declared[Key] extends { fields: infer Fields extends EmbeddingsFields } ? Fields : {}
              >;
          };
      }
    : {};
export type ConfiguredPlugins<Config> = Config extends { plugins: infer Plugins extends PluginList }
    ? PluginArgs<PluginsBySlug<Plugins>>
    : {};
/**
 * The api's jobs and plugins, for a plugin that runs the app's own functions.
 */
export type ApiContext<Config> = ConfiguredJobs<Config> & ConfiguredPlugins<Config>;
export type ConfiguredAdapterContext<Config> = HandlerContextOf<ConfiguredAdapterValue<Config>>;
export type ConfiguredRequestContext<Config> = RequestContextValues<ConfiguredRequestContextSchemas<Config>>;
