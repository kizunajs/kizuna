/**
 * Tries every way a Node process opens a connection, and prints what each one
 * met. The hosts end in `.invalid`, so none of them exists.
 */
import { execFileSync } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { Worker } from 'node:worker_threads';
import { isSandbox } from '../packages/core/dist/index.mjs';

const outcomeOf = (emitter: EventEmitter, opened: string): Promise<string> =>
    new Promise((resolve) => {
        emitter.once(opened, () => resolve('connected'));
        emitter.once('error', (error: Error) => resolve(error.message));
    });

const fetched = (url: string): Promise<string> =>
    fetch(url).then(
        () => 'connected',
        (error: Error) => (error.cause as Error).message
    );

const PROBE = `fetch('https://HOST.invalid').catch((error) => console.log(error.cause.message))`;

const worker = new Worker(PROBE.replace('HOST', 'worker'), {
    eval: true,
    stdout: true,
});
const fromWorker = new Promise<string>((resolve) => worker.stdout.once('data', (data: Buffer) => resolve(data.toString().trim())));

const socket = new net.Socket();
socket.connect(5432, 'write-first.invalid');
socket.write('hello');
const fromWriteFirst = outcomeOf(socket, 'connect');

const server = http.createServer((_request, response) => response.end()).listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const { port } = server.address() as AddressInfo;

const socketPath = join(tmpdir(), `kizuna-sandbox-${process.pid}.sock`);
const unixServer = net.createServer((connection) => connection.end()).listen(socketPath);
await new Promise((resolve) => unixServer.once('listening', resolve));

const results = {
    isSandbox: isSandbox(),
    outside: {
        fetch: await fetched('https://fetch.invalid'),
        http: await outcomeOf(http.get('http://http.invalid'), 'response'),
        https: await outcomeOf(https.get('https://https.invalid'), 'response'),
        http2: await outcomeOf(http2.connect('https://http2.invalid'), 'connect'),
        tls: await outcomeOf(tls.connect(443, 'tls.invalid'), 'secureConnect'),
        tcp: await outcomeOf(net.connect(5432, 'tcp.invalid'), 'connect'),
        writeFirst: await fromWriteFirst,
        worker: await fromWorker,
        child: execFileSync(process.execPath, ['--eval', PROBE.replace('HOST', 'child')], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim(),
    },
    local: {
        fetch: await fetched(`http://localhost:${port}`),
        ipv4: await fetched(`http://127.0.0.1:${port}`),
        unixSocket: await outcomeOf(net.connect(socketPath), 'connect'),
    },
};

process.stdout.write(JSON.stringify(results));
process.exit(0);
