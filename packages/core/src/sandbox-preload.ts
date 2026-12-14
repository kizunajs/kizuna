/**
 * Loaded by Node before the app, so the guard is up before any of its modules
 * run.
 */
import { blockOtherMachines } from './network-guard.js';
import { allowedHostsOf } from './sandbox-env.js';
import { isSandbox, SANDBOX } from './sandbox.js';

if (!isSandbox()) {
    blockOtherMachines(allowedHostsOf(process.env));
    Object.defineProperty(globalThis, SANDBOX, {
        value: true,
    });
}
