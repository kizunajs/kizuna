import { useApp, useHostStyles, type App } from '@modelcontextprotocol/ext-apps/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { clientAt, ViewState, VIEW } from './view-state.js';

/**
 * The result a method of a view's client answers with.
 */
export type ToolResultOf<Method> = Method extends (...args: never[]) => Promise<infer Result> ? Result : never;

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
     * The connection to the host from `@modelcontextprotocol/ext-apps`, or
     * `null` until it connects.
     */
    app: App | null;
}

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
    const { app } = useApp({
        appInfo: {
            name: options.name,
            version: options.version ?? '1.0.0',
        },
        capabilities: {},
        onAppCreated: (created) => {
            created.ontoolresult = (result) => view.receive(result);
        },
    });
    useHostStyles(app);
    useEffect(() => {
        if (app !== null) view.attach(app);
    }, [app, view]);

    return {
        client,
        app,
    };
};

/**
 * Returns the result of the tool the host showed this page for, typed as the
 * method you pass, or `undefined` until it arrives.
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
    const view = (method as unknown as Record<typeof VIEW, ViewState | undefined>)[VIEW];
    if (view === undefined) throw new Error('useToolResult takes a method of the client useView returns.');
    return useSyncExternalStore(view.subscribe, view.read) as ToolResultOf<Method> | undefined;
};
