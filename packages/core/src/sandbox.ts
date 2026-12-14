/**
 * Marks a process the sandbox guards. Only the guard sets it, so a test
 * setting left on a server cannot.
 */
export const SANDBOX: unique symbol = Symbol.for('kizuna.sandbox') as never;

/**
 * Returns whether this process runs in `kizuna sandbox`, for a setting that is
 * on or off.
 *
 * @example
 * const analytics = createAnalytics({
 *     enabled: !isSandbox(),
 * });
 */
export const isSandbox = (): boolean => SANDBOX in globalThis;
