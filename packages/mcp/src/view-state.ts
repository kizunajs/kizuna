import type { App } from '@modelcontextprotocol/ext-apps';
import { toToolName } from 'kizunajs/generator';

export interface Envelope {
    status: number;
    body: unknown;
    headers: Record<string, string>;
}

export type CallToolResult = Awaited<ReturnType<App['callServerTool']>>;

export const VIEW = Symbol('kizuna.view');

const isEnvelope = (value: unknown): value is { status: number; body: unknown } =>
    typeof value === 'object' && value !== null && typeof (value as { status?: unknown }).status === 'number' && 'body' in value;

const readJson = (text: string): unknown => {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
};

const textOf = (result: CallToolResult): string | undefined => {
    for (const block of result.content) {
        if (block.type === 'text') return block.text;
    }
    return undefined;
};

/**
 * The `{ status, body }` kizuna puts in a tool result, as structured content
 * on a success and as text on a failure. `undefined` for a result kizuna did
 * not write, like a tool the endpoint does not know.
 */
const envelopeOf = (result: CallToolResult): Envelope | undefined => {
    const envelope = isEnvelope(result.structuredContent) ? result.structuredContent : readJson(textOf(result) ?? '');
    if (!isEnvelope(envelope)) return undefined;
    return {
        status: envelope.status,
        body: envelope.body,
        headers: {},
    };
};

/**
 * A page's connection to its host: the tool input and result the host sent,
 * and calls that wait until the host connects.
 */
export class ViewState {
    input: Record<string, unknown> | undefined;
    result: Envelope | undefined;
    private readonly listeners = new Set<() => void>();
    private connect: (app: App) => void = () => {};
    readonly connected = new Promise<App>((resolve) => {
        this.connect = resolve;
    });

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    readonly readInput = (): Record<string, unknown> | undefined => this.input;

    readonly readResult = (): Envelope | undefined => this.result;

    receiveInput(input: Record<string, unknown>): void {
        this.input = input;
        this.tellListeners();
    }

    receiveResult(result: CallToolResult): void {
        const envelope = envelopeOf(result);
        if (envelope === undefined) return;
        this.result = envelope;
        this.tellListeners();
    }

    private tellListeners(): void {
        for (const listener of this.listeners) listener();
    }

    attach(app: App): void {
        this.connect(app);
    }

    async call(key: string, args: { params?: unknown; query?: unknown; body?: unknown } = {}): Promise<Envelope> {
        const app = await this.connected;
        const input: Record<string, unknown> = {};
        if (args.params !== undefined) input.params = args.params;
        if (args.query !== undefined) input.query = args.query;
        if (args.body !== undefined) input.body = args.body;
        const result = await app.callServerTool({
            name: toToolName(key),
            arguments: input,
        });
        const envelope = envelopeOf(result);
        if (envelope === undefined) throw new Error(textOf(result) ?? `The tool "${key}" answered without a result.`);
        return envelope;
    }
}

/**
 * A method at every key path, so `client.users.getUser` calls the tool
 * `users.getUser` publishes.
 */
export const clientAt = (view: ViewState, path: string[]): unknown =>
    new Proxy(() => {}, {
        get: (_, property) => {
            if (property === VIEW) return view;
            if (property === 'then' || typeof property === 'symbol') return undefined;
            return clientAt(view, [...path, property]);
        },
        apply: (_, __, args: unknown[]) => view.call(path.join('.'), args[0] as Parameters<ViewState['call']>[1]),
    });
