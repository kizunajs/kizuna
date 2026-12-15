import { BlockList, isIP, Socket } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { isSandbox, SANDBOX } from './sandbox.js';

interface Address {
    host: string;
    port: number | string | undefined;
}

/**
 * Where a `Socket.connect` call goes, or `undefined` for a Unix socket.
 */
export const addressOf = (args: readonly unknown[]): Address | undefined => {
    // `net.connect` passes its own arguments on as one array.
    const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as unknown[];
    if (typeof first === 'object' && first !== null) {
        const options = first as { host?: string | null; port?: number | string; path?: string | null };
        // Node's HTTP agent passes `path: null`.
        if (options.path) return undefined;
        return {
            host: options.host || 'localhost',
            port: options.port,
        };
    }
    if (typeof first === 'string' && Number.isNaN(Number(first))) return undefined;
    return {
        host: typeof second === 'string' ? second : 'localhost',
        port: first as number | string | undefined,
    };
};

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8);
loopback.addAddress('0.0.0.0');
loopback.addAddress('::1', 'ipv6');
loopback.addAddress('::', 'ipv6');

/**
 * Whether a host name or IP address is this machine.
 */
export const isThisMachine = (host: string): boolean => {
    const name = host.toLowerCase().replace(/^\[|\]$/g, '');
    if (name === 'localhost' || name.endsWith('.localhost') || name === hostname().toLowerCase()) return true;
    const version = isIP(name);
    if (version === 0) return false;
    if (loopback.check(name, version === 6 ? 'ipv6' : 'ipv4')) return true;
    return Object.values(networkInterfaces()).some((addresses) => addresses?.some((candidate) => candidate.address === name));
};

/**
 * Refuses every connection this process opens to another machine, except to the
 * hosts in `allowed`. Each one is either a host or `host:port`.
 */
export const blockOtherMachines = (allowed: readonly string[]): void => {
    const connect = Socket.prototype.connect;
    const allowedHosts = new Set(allowed.map((host) => host.toLowerCase()));
    const reported = new Set<string>();

    Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
        const address = addressOf(args);
        if (address === undefined || isThisMachine(address.host)) return Reflect.apply(connect, this, args);

        const host = address.host.toLowerCase();
        const target = `${host}:${address.port}`;
        if (allowedHosts.has(host) || allowedHosts.has(target)) return Reflect.apply(connect, this, args);

        const message = `Blocked ${target}. Pass --allow ${host} to let it through.`;
        // Many clients hide why a connection failed, so the guard says it itself.
        if (!reported.has(target)) {
            reported.add(target);
            process.stderr.write(`[kizuna] ${message}\n`);
        }
        // What Node sets first, so a write made before the error waits for it.
        (this as { connecting: boolean }).connecting = true;
        process.nextTick(() => this.destroy(new Error(message)));
        return this;
    } as typeof connect;
};

/**
 * Puts this process in the sandbox: it blocks other machines, except the hosts
 * in `allowed`, and `isSandbox` answers true.
 */
export const enterSandbox = (allowed: readonly string[]): void => {
    if (isSandbox()) return;
    blockOtherMachines(allowed);
    Object.defineProperty(globalThis, SANDBOX, {
        value: true,
    });
};
