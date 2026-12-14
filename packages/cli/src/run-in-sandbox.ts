import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { createSandboxEnv } from 'kizunajs/testing';

export interface RunInSandboxOptions {
    command: string;
    args: readonly string[];
    allow: readonly string[];
}

/**
 * Runs a command in the sandbox, in this terminal, and resolves with the exit
 * code it ended on.
 */
export const runInSandbox = ({ command, args, allow }: RunInSandboxOptions): Promise<number> =>
    new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            stdio: 'inherit',
            env: createSandboxEnv(process.env, allow),
        });

        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
            process.on(signal, () => {
                // Ctrl+C in a terminal has already reached the command, and a
                // second one makes many tools quit without cleaning up.
                if (signal === 'SIGINT' && process.stdin.isTTY) return;
                child.kill(signal);
            });
        }

        child.once('error', (error) => reject(new Error(`Could not start \`${command}\`: ${error.message}`)));
        child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal!]));
    });
