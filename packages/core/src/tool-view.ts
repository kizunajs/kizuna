import { flattenRoutes } from './handler-pipeline.js';
import { toolOptionsOf } from './tool-definitions.js';
import type { Routes } from './types.js';

/**
 * The origins a view may reach. A host blocks every origin a view does not
 * list.
 */
export interface ToolViewCsp {
    /**
     * Origins the view may `fetch` or open a WebSocket to.
     */
    connectDomains?: readonly string[];
    /**
     * Origins the view may load scripts, styles, images, fonts and media from.
     */
    resourceDomains?: readonly string[];
    /**
     * Origins the view may show in a nested `iframe`.
     */
    frameDomains?: readonly string[];
    /**
     * Origins the view's document may set as its base URI.
     */
    baseUriDomains?: readonly string[];
}

/**
 * An HTML page a host shows a tool's result in, for a host that supports MCP
 * Apps.
 */
export interface ToolView {
    /**
     * Where the host reads the page from.
     *
     * @example
     * ```ts
     * uri: 'ui://users/user',
     * ```
     */
    uri: `ui://${string}`;
    /**
     * The page's name, for a client listing resources.
     */
    name: string;
    /**
     * What the page shows, for a client listing resources.
     */
    description?: string;
    /**
     * Returns the page as one self-contained HTML document. It runs each time
     * a host reads the page.
     *
     * @example
     * ```ts
     * html: () => readFile(userViewPath, 'utf8'),
     * ```
     */
    html: () => string | Promise<string>;
    /**
     * The origins the page may reach beyond its own document.
     */
    csp?: ToolViewCsp;
    /**
     * Asks the host to draw its own border and background around the page.
     */
    prefersBorder?: boolean;
}

/**
 * Declares a page a route's `tool` can name under `ui`.
 *
 * @example
 * ```ts
 * export const userView = defineMcpView({
 *     uri: 'ui://users/user',
 *     name: 'User',
 *     html: () => readFile(userViewPath, 'utf8'),
 * });
 * ```
 */
export const defineMcpView = (view: ToolView): ToolView => view;

/**
 * Who may call a tool. `'model'` is the model in the chat, and `'app'` is a
 * view served by the same MCP endpoint.
 */
export type ToolVisibility = 'model' | 'app';

/**
 * Throws when a route's `ui` or `visibility` cannot work.
 */
export const assertValidViews = (routes: Routes): void => {
    const views = new Map<string, ToolView>();
    const appOnly: string[] = [];

    for (const { route, routeKey } of flattenRoutes(routes)) {
        const declared = toolOptionsOf(route);
        if (declared === undefined) continue;

        const visibility = declared.visibility;
        if (visibility !== undefined && visibility.length === 0) {
            throw new Error(`Route '${routeKey}' declares an empty \`visibility\`, so nothing could call it. Name 'model', 'app' or both.`);
        }
        if (visibility !== undefined && !visibility.includes('model')) appOnly.push(routeKey);

        const view = declared.ui;
        if (view === undefined) continue;
        if (!view.uri.startsWith('ui://')) {
            throw new Error(`Route '${routeKey}' names a view at '${view.uri}'. A view's \`uri\` starts with \`ui://\`.`);
        }
        const existing = views.get(view.uri);
        if (existing !== undefined && existing !== view) {
            throw new Error(`Two different views share the uri '${view.uri}'. Give each its own, or name the same view from both routes.`);
        }
        views.set(view.uri, view);
    }

    if (appOnly.length > 0 && views.size === 0) {
        throw new Error(
            `Route '${appOnly[0]}' is a tool only a view may call, and no route names a view under \`ui\`. Add 'model' to its \`visibility\`, or give a route a view.`
        );
    }
};
