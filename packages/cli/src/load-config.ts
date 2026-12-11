import { createJiti } from 'jiti';
import { apiEntries, type ApiDefinition, type ConfigExtension, type DiffSettings, type GeneratedFile } from 'kizunajs';

/**
 * One api a config declares, with everything generated from it. A config that
 * declares a single api reports it under `default`.
 */
export interface LoadedApi {
    name: string;
    api: ApiDefinition;
    clients: readonly GeneratedFile[];
    /**
     * The files the config's plugins generate.
     */
    generators: readonly GeneratedFile[];
    /**
     * Where `kizuna generate` writes the `Config`, when the config says.
     */
    typesOutputFile: string | undefined;
    /**
     * What `typescript.extend` adds to the `Config`.
     */
    typesExtensions: readonly ConfigExtension[];
    /**
     * What else `kizuna diff` treats as breaking.
     */
    diff: DiffSettings;
    /**
     * Everything the config module default-exports, for a tool that reads more than the api, like the options a
     * product built on Kizuna.js adds.
     *
     * @example
     * const [loaded] = await loadConfig('kizuna.config.ts');
     * const { db } = loaded.config as { db: Database };
     */
    config: Record<string, unknown>;
}

/**
 * Imports a config module with jiti, so a `.ts` config works without a build
 * step, and returns every api it declares along with the clients and the types
 * output each one asks for.
 *
 * Returns an empty list when the module default-exports nothing that looks like
 * a config.
 */
export const loadConfig = async (configPath: string): Promise<LoadedApi[]> => {
    const jiti = createJiti(import.meta.url, {
        interopDefault: true,
        jsx: true,
        tsconfigPaths: true,
    });

    const loaded = (await jiti.import(configPath)) as Record<string, unknown>;
    const config = (loaded.default ?? loaded) as Record<string, unknown>;

    return apiEntries(loaded).map(([name, entry]) => ({
        name,
        api: entry.api,
        clients: entry.clients ?? [],
        generators: entry.generators ?? [],
        typesOutputFile: entry.typescript?.outputFile,
        typesExtensions: entry.typescript?.extend ?? [],
        diff: entry.diff ?? {},
        config,
    }));
};
