import { afterEach, describe, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { startSandbox, type Sandbox } from '../packages/core/dist/testing.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'packages/cli/dist/cli.mjs');
const FIXTURE = join(ROOT, 'tests/sandbox.fixture.ts');
const CORE = join(ROOT, 'packages/core/dist/index.mjs');
const TESTING = join(ROOT, 'packages/core/dist/testing.mjs');

interface Run {
    code: number | null;
    stdout: string;
    stderr: string;
}

const runNode = (args: string[], options: { env?: NodeJS.ProcessEnv; onOutput?: (pid: number) => void } = {}): Promise<Run> =>
    new Promise((resolveRun) => {
        const child = spawn(process.execPath, args, {
            env: {
                ...process.env,
                ...options.env,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (data: Buffer) => {
            stdout += data.toString();
            options.onOutput?.(child.pid!);
        });
        child.stderr.on('data', (data: Buffer) => {
            stderr += data.toString();
        });
        child.once('close', (code) =>
            resolveRun({
                code,
                stdout,
                stderr,
            })
        );
    });

describe('kizuna sandbox', () => {
    test('blocks every way out of a Node process, and nothing on this machine', async () => {
        const { stdout, stderr } = await runNode([CLI, 'sandbox', '--', process.execPath, FIXTURE]);
        const blocked = (host: string, port: number) => `Blocked ${host}.invalid:${port}. Pass --allow ${host}.invalid to let it through.`;

        expect(JSON.parse(stdout)).toEqual({
            isSandbox: true,
            outside: {
                fetch: blocked('fetch', 443),
                http: blocked('http', 80),
                https: blocked('https', 443),
                http2: blocked('http2', 443),
                tls: blocked('tls', 443),
                tcp: blocked('tcp', 5432),
                writeFirst: blocked('write-first', 5432),
                worker: blocked('worker', 443),
                child: blocked('child', 443),
            },
            local: {
                fetch: 'connected',
                ipv4: 'connected',
                unixSocket: 'connected',
            },
        });
        expect(stderr).toContain(`[kizuna] ${blocked('fetch', 443)}\n`);
    });

    test('names a blocked host once, however often it is tried', async () => {
        const script = `for (let attempt = 0; attempt < 3; attempt++) await fetch('https://retried.invalid').catch(() => {});`;
        const { stderr } = await runNode([CLI, 'sandbox', '--', process.execPath, '--input-type=module', '--eval', script]);
        expect(stderr.match(/retried\.invalid:443/g)).toHaveLength(1);
    });

    test('--allow lets a host through, on every port or on one', async () => {
        const script = `
            for (const url of ['http://first.invalid', 'http://second.invalid', 'https://second.invalid']) {
                await fetch(url).catch((error) => console.log(error.cause.code ?? error.cause.message));
            }`;
        const { stdout } = await runNode([
            CLI,
            'sandbox',
            '--allow',
            'first.invalid',
            '--allow',
            'second.invalid:80',
            '--',
            process.execPath,
            '--input-type=module',
            '--eval',
            script,
        ]);
        expect(stdout.trim().split('\n')).toEqual([
            expect.not.stringContaining('Blocked'),
            expect.not.stringContaining('Blocked'),
            'Blocked second.invalid:443. Pass --allow second.invalid to let it through.',
        ]);
    });

    test('keeps the NODE_OPTIONS already set', async () => {
        const { stdout } = await runNode([CLI, 'sandbox', '--', process.execPath, '--print', 'process.title'], {
            env: {
                NODE_OPTIONS: '--title=tasks',
            },
        });
        expect(stdout.trim()).toBe('tasks');
    });

    test('exits with the code of the command', async () => {
        const { code } = await runNode([CLI, 'sandbox', '--', process.execPath, '--eval', 'process.exit(7)']);
        expect(code).toBe(7);
    });

    test('passes a signal on, and waits for the command to clean up', async () => {
        const script = `
            process.on('SIGTERM', () => setTimeout(() => {
                console.log('cleaned up');
                process.exit(3);
            }, 100));
            setInterval(() => {}, 1000);
            console.log('ready');`;
        let signaled = false;
        const { code, stdout } = await runNode([CLI, 'sandbox', '--', process.execPath, '--eval', script], {
            onOutput: (pid) => {
                if (signaled) return;
                signaled = true;
                process.kill(pid, 'SIGTERM');
            },
        });
        expect(stdout).toBe('ready\ncleaned up\n');
        expect(code).toBe(3);
    });

    test('says what is wrong when the command is missing or cannot start', async () => {
        const missing = await runNode([CLI, 'sandbox', 'next', 'dev']);
        expect(missing).toMatchObject({
            code: 1,
            stderr: 'Put the command after `--`, like `kizuna sandbox -- next dev`.\n',
        });

        const unknown = await runNode([CLI, 'sandbox', '--', 'no-such-command']);
        expect(unknown.code).toBe(1);
        expect(unknown.stderr).toContain('Could not start `no-such-command`');
    });
});

describe('isSandbox', () => {
    test('is false outside the sandbox, whatever the environment says', async () => {
        const script = `import(${JSON.stringify(CORE)}).then(({ isSandbox }) => console.log(isSandbox()))`;
        const { stdout } = await runNode(['--eval', script], {
            env: {
                KIZUNA_SANDBOX: 'true',
                KIZUNA_SANDBOX_ALLOW: 'api.example.com',
            },
        });
        expect(stdout.trim()).toBe('false');
    });
});

describe('startSandbox', () => {
    const servers: Server[] = [];
    const sandboxes: Sandbox[] = [];

    afterEach(async () => {
        await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.stop()));
        for (const server of servers.splice(0)) server.close();
    });

    const listen = async (status: number): Promise<{ url: string; server: Server }> => {
        const server = createServer((_request, response) => {
            response.statusCode = status;
            response.end();
        });
        servers.push(server);
        await new Promise<void>((resolveListen) => server.listen(0, resolveListen));
        return {
            url: `http://localhost:${(server.address() as AddressInfo).port}`,
            server,
        };
    };

    const freeUrl = async (): Promise<string> => {
        const { url, server } = await listen(200);
        await new Promise((resolveClose) => server.close(resolveClose));
        return url;
    };

    /**
     * Serves on `PORT`, and answers with whether it is in the sandbox.
     */
    const serverCommand = (status = 200): string => {
        const script = `
            import(process.env.CORE).then(({ isSandbox }) => {
                require('node:http').createServer((request, response) => {
                    response.statusCode = ${status};
                    response.end(String(isSandbox()));
                }).listen(Number(process.env.PORT));
            });`;
        return `'${process.execPath}' --eval '${script.replaceAll("'", '"')}'`;
    };

    const envFor = (url: string) => ({
        CORE,
        PORT: new URL(url).port,
    });

    test('resolves once the API answers, and stops it with all it started', async () => {
        const url = await freeUrl();
        const sandbox = await startSandbox({
            // `true` first, so the server is a child of the shell.
            command: `true && ${serverCommand()}; true`,
            url,
            env: envFor(url),
        });
        sandboxes.push(sandbox);
        expect(await (await fetch(url)).text()).toBe('true');

        await sandbox.stop();
        await expect(fetch(url)).rejects.toThrow('fetch failed');
    });

    test.each([
        ['exits', 'process.exit(0)', 0],
        ['gets a signal', "process.kill(process.pid, 'SIGINT'); setInterval(() => {}, 1000)", null],
    ])('stops the API when the process that started it %s', async (_name, ending, exitCode) => {
        const url = await freeUrl();
        const script = `
            import { startSandbox } from ${JSON.stringify(TESTING)};
            await startSandbox(${JSON.stringify({
                command: serverCommand(),
                url,
                env: envFor(url),
            })});
            console.log('started');
            ${ending};`;
        const { code, stdout, stderr } = await runNode(['--input-type=module', '--eval', script]);
        expect(stderr).toBe('');
        expect(stdout).toBe('started\n');
        expect(code).toBe(exitCode);
        await expect(fetch(url)).rejects.toThrow('fetch failed');
    });

    test('refuses an address something else already answers', async () => {
        const { url } = await listen(200);
        await expect(
            startSandbox({
                command: serverCommand(),
                url,
                env: envFor(url),
            })
        ).rejects.toThrow(`Something already answers at ${url}, and it may not be in the sandbox. Stop it first.`);
    });

    test('rejects when the command ends before the API answers', async () => {
        const url = await freeUrl();
        await expect(
            startSandbox({
                command: 'exit 4',
                url,
            })
        ).rejects.toThrow(`\`exit 4\` stopped with code 4 before ${url} answered.`);
    });

    test('rejects when the API never answers, or keeps answering an error', async () => {
        const silent = await freeUrl();
        await expect(
            startSandbox({
                command: 'sleep 30',
                url: silent,
                timeout: 500,
            })
        ).rejects.toThrow(`${silent} never answered after 0.5 seconds.`);

        const failing = await freeUrl();
        await expect(
            startSandbox({
                command: serverCommand(503),
                url: failing,
                env: envFor(failing),
                timeout: 2_000,
            })
        ).rejects.toThrow(`${failing} still answered 503 after 2 seconds.`);
        await expect(fetch(failing)).rejects.toThrow('fetch failed');
    });
});
