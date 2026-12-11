import { useApp, useHostStyles, type App, type McpUiDisplayMode, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { clientAt, KEY, ViewState, VIEW } from './view-state.js';

/**
 * The result a method of a view's client answers with.
 */
export type ToolResultOf<Method> = Method extends (...args: never[]) => Promise<infer Result> ? Result : never;

type ToolMethod = (...args: never[]) => Promise<unknown>;

type KeyedResultOf<Result, Tool extends string> = Result extends unknown
    ? {
          [Field in keyof ({ tool: Tool } & Result)]: ({ tool: Tool } & Result)[Field];
      }
    : never;

type ResultsUnder<Client, Prefix extends string> = {
    [Key in keyof Client & string]: Client[Key] extends ToolMethod
        ? KeyedResultOf<ToolResultOf<Client[Key]>, `${Prefix}${Key}`>
        : ResultsUnder<Client[Key], `${Prefix}${Key}.`>;
}[keyof Client & string];

/**
 * The result of whichever tool opened a view's page, with `tool` set to its
 * route key. Checking `tool` narrows the status and body.
 *
 * @example
 * ```tsx
 * if (result?.tool === 'tasks.createTask' && result.status === 201) {
 *     return <TaskCard task={result.body} />;
 * }
 * ```
 */
export type ViewResultOf<Client> = ResultsUnder<Client, ''>;

/**
 * The arguments a method of a view's client takes, as a tool's input.
 */
export type ToolInputOf<Method> = Method extends (args: infer Args) => Promise<unknown>
    ? Omit<NonNullable<Args>, 'headers' | 'fetchOptions'>
    : never;

/**
 * What a view's page tells the host about itself.
 */
export interface ViewOptions {
    /**
     * The page's name, as the host shows it.
     */
    name: string;
    /**
     * The page's version.
     *
     * @default '1.0.0'
     */
    version?: string;
    /**
     * The ways the page can be shown. Name `'fullscreen'` to let the page ask
     * for it with `app.requestDisplayMode`.
     *
     * @example
     * ```ts
     * displayModes: ['inline', 'fullscreen'],
     * ```
     */
    displayModes?: McpUiDisplayMode[];
}

/**
 * A view's page, connected to the host that shows it.
 */
export interface View<Client> {
    /**
     * Calls the API's tools through the host, with the same methods as the
     * generated fetch client.
     */
    client: Client;
    /**
     * The result of the tool that opened the page, whichever tool that was, or
     * `undefined` until it arrives. `result.tool` is that tool's route key.
     */
    result: ViewResultOf<Client> | undefined;
    /**
     * The connection to the host from `@modelcontextprotocol/ext-apps`, or
     * `null` until it connects.
     */
    app: App | null;
    /**
     * What the host says about where the page is shown, like its theme, display
     * mode and safe area, or `undefined` until it connects. The page renders
     * again when the host changes it.
     */
    host: McpUiHostContext | undefined;
    /**
     * Why the page could not connect to the host, or `null`.
     */
    error: Error | null;
}

const viewOf = (method: unknown): ViewState => {
    const view = (method as Record<typeof VIEW, ViewState | undefined>)[VIEW];
    if (view === undefined) throw new Error('Pass a method of the client useView returns.');
    return view;
};

/**
 * Connects a view's page to the host, and returns a client that calls the API's
 * tools through it. It also applies the host's colors and fonts to the page.
 *
 * Pass the `ToolClient` type `kizuna generate` writes into the fetch client.
 *
 * @example
 * ```tsx
 * import type { ToolClient } from './api-client.generated';
 *
 * const { client } = useView<ToolClient>({
 *     name: 'User',
 * });
 * ```
 */
export const useView = <Client extends object>(options: ViewOptions): View<Client> => {
    const [view] = useState(() => new ViewState());
    const [client] = useState(() => clientAt(view, []) as Client);
    const [host, setHost] = useState<McpUiHostContext>();
    const result = useSyncExternalStore(view.subscribe, () => view.result) as ViewResultOf<Client> | undefined;
    const { app, error } = useApp({
        appInfo: {
            name: options.name,
            version: options.version ?? '1.0.0',
        },
        capabilities: {
            availableDisplayModes: options.displayModes,
        },
        onAppCreated: (created) => {
            created.addEventListener('toolinput', (params) =>
                view.receiveInput(params.arguments ?? {}, created.getHostContext()?.toolInfo?.tool.name)
            );
            created.addEventListener('toolresult', (result) => view.receiveResult(result));
        },
    });
    useHostStyles(app);
    useEffect(() => {
        if (app === null) return;
        view.attach(app);
        const readHost = () =>
            setHost({
                ...app.getHostContext(),
            });
        readHost();
        app.addEventListener('hostcontextchanged', readHost);
        return () => app.removeEventListener('hostcontextchanged', readHost);
    }, [app, view]);

    return {
        client,
        result,
        app,
        host,
        error,
    };
};

/**
 * Returns the result of the tool the host showed this page for, typed as the
 * method you pass. It is `undefined` until the result arrives, and when another
 * tool opened the page.
 *
 * @example
 * ```tsx
 * const result = useToolResult(client.users.getUser);
 *
 * if (result?.status === 200) {
 *     return <h1>{result.body.name}</h1>;
 * }
 * ```
 */
export const useToolResult = <Method extends (...args: never[]) => Promise<unknown>>(method: Method): ToolResultOf<Method> | undefined => {
    const view = viewOf(method);
    const key = (method as unknown as Record<typeof KEY, string>)[KEY];
    return useSyncExternalStore(view.subscribe, () => view.readResultOf(key)) as ToolResultOf<Method> | undefined;
};

/**
 * Returns the arguments the model called the tool with, before the server has
 * checked them, typed as the method you pass. It is `undefined` until they
 * arrive, and when the host says another tool opened the page.
 *
 * @example
 * ```tsx
 * const input = useToolInput(client.tasks.listTasks);
 *
 * return <h1>Tasks in {input?.query.folder}</h1>;
 * ```
 */
export const useToolInput = <Method extends (...args: never[]) => Promise<unknown>>(method: Method): ToolInputOf<Method> | undefined => {
    const view = viewOf(method);
    const key = (method as unknown as Record<typeof KEY, string>)[KEY];
    return useSyncExternalStore(view.subscribe, () => view.readInputOf(key)) as ToolInputOf<Method> | undefined;
};
