import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSandboxEnv } from './sandbox-env.js';

export interface StartSandboxOptions {
    /**
     * The command that starts your API, as you type it in a terminal.
     */
    command: string;
    /**
     * An address your API serves. The sandbox has started once it answers with
     * a status below 500.
     */
    url: string;
    /**
     * Other machines the API may reach, each a host or `host:port`.
     *
     * @example
     * ['postgres']
     */
    allow?: readonly string[];
    /**
     * The folder the command runs in.
     */
    cwd?: string;
    /**
     * Environment variables for the command, added to the ones this process has.
     *
     * @example
     * {
     *     DATABASE_URL: 'postgres://localhost/tasks_test',
     * }
     */
    env?: NodeJS.ProcessEnv;
    /**
     * How long to wait for the first answer, in milliseconds.
     *
     * @default one minute
     */
    timeout?: number;
}

export interface Sandbox {
    /**
     * Stops the command and every process it started.
     */
    stop: () => Promise<void>;
}

const STOP_TIMEOUT = 5_000;
const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

const statusAt = async (url: string, timeout: number): Promise<number | undefined> => {
    try {
        const response = await fetch(url, {
            redirect: 'manual',
            signal: AbortSignal.timeout(Math.max(timeout, 1)),
        });
        await response.body?.cancel();
        return response.status;
    } catch {
        return undefined;
    }
};

/**
 * Starts your API in the sandbox and waits until it answers, so tests can call
 * it over HTTP without reaching another machine.
 *
 * @example
 * const sandbox = await startSandbox({
 *     command: 'next dev -p 3201',
 *     url: 'http://localhost:3201/api/health',
 * });
 *
 * await sandbox.stop();
 */
export const startSandbox = async (options: StartSandboxOptions): Promise<Sandbox> => {
    const { command, url, allow, cwd, env, timeout = 60_000 } = options;
    if ((await statusAt(url, 5_000)) !== undefined) {
        throw new Error(`Something already answers at ${url}, and it may not be in the sandbox. Stop it first.`);
    }

    const server = spawn(command, {
        shell: true,
        // A process group of its own, so `stop` reaches what the command starts.
        detached: true,
        cwd,
        env: createSandboxEnv(
            {
                ...process.env,
                ...env,
            },
            allow
        ),
        stdio: ['ignore', 'inherit', 'inherit'],
    });

    let ended: string | undefined;
    server.once('error', (error) => {
        ended = `could not start: ${error.message}`;
    });
    server.once('exit', (code, signal) => {
        ended = `stopped with ${signal ?? `code ${code}`}`;
    });

    /**
     * Signals the whole group, and says whether anything was left to signal.
     */
    const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
        if (server.pid === undefined) return false;
        try {
            return process.kill(-server.pid, signal);
        } catch {
            return false;
        }
    };
    const killGroup = (): void => {
        signalGroup('SIGKILL');
    };
    const endOnSignal = (signal: NodeJS.Signals): void => {
        killGroup();
        stopListening();
        // Without a listener of its own, this process was meant to end here.
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    const stopListening = (): void => {
        process.off('exit', killGroup);
        for (const signal of ENDING_SIGNALS) process.off(signal, endOnSignal);
    };
    process.on('exit', killGroup);
    for (const signal of ENDING_SIGNALS) process.on(signal, endOnSignal);

    const stop = async (): Promise<void> => {
        signalGroup('SIGTERM');
        const deadline = Date.now() + STOP_TIMEOUT;
        while (signalGroup(0) && Date.now() < deadline) await sleep(50);
        killGroup();
        stopListening();
    };

    const deadline = Date.now() + timeout;
    let status: number | undefined;
    while (status === undefined || status >= 500) {
        if (ended !== undefined || Date.now() >= deadline) {
            const answer = status === undefined ? 'never answered' : `still answered ${status}`;
            const reason = ended ? `\`${command}\` ${ended} before ${url} answered.` : `${url} ${answer} after ${timeout / 1_000} seconds.`;
            await stop();
            throw new Error(reason);
        }
        await sleep(100);
        status = (await statusAt(url, deadline - Date.now())) ?? status;
    }

    return {
        stop,
    };
};
