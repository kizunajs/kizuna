import { fileURLToPath } from 'node:url';

/**
 * CommonJS, because Node skips an `--import` in a worker made from a string and
 * never a `--require`.
 */
const PRELOAD = fileURLToPath(new URL('./sandbox-preload.cjs', import.meta.url));

const ALLOWED_HOSTS = 'KIZUNA_SANDBOX_ALLOW';

/**
 * The hosts an environment lets through the guard.
 */
export const allowedHostsOf = (env: NodeJS.ProcessEnv): string[] => env[ALLOWED_HOSTS]?.split(',').filter(Boolean) ?? [];

/**
 * Creates the environment that puts a Node process, and every Node process it
 * starts, in the sandbox.
 *
 * @example
 * spawn('next', ['dev'], {
 *     env: createSandboxEnv(process.env),
 * });
 */
export const createSandboxEnv = (env: NodeJS.ProcessEnv, allow: readonly string[] = []): NodeJS.ProcessEnv => ({
    ...env,
    NODE_OPTIONS: [env.NODE_OPTIONS, `--require=${JSON.stringify(PRELOAD)}`].filter(Boolean).join(' '),
    [ALLOWED_HOSTS]: [...allowedHostsOf(env), ...allow].join(','),
});
