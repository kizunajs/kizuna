/**
 * Loaded by Node before the app, so the guard is up before any of its modules
 * run.
 */
import { enterSandbox } from './network-guard.js';
import { allowedHostsOf } from './sandbox-env.js';

enterSandbox(allowedHostsOf(process.env));
