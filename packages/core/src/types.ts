import type { z } from 'zod';
import type { KnownStatus } from './status-titles.js';
import type { ProblemDetails } from './problem-details.js';
import type { ToolView, ToolVisibility } from './tool-view.js';

export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export type Method = (typeof METHODS)[number];

/**
 * The `Content-Type` of a response body. The listed values are suggestions;
 * any media type string is accepted.
 */
export type ResponseContentType =
    | 'application/json'
    | 'application/problem+json'
    | 'application/octet-stream'
    | 'application/pdf'
    | 'application/xml'
    | 'application/zip'
    | 'text/plain'
    | 'text/event-stream'
    | 'text/html'
    | 'text/csv'
    | 'text/markdown'
    | 'text/calendar'
    | 'image/png'
    | 'image/jpeg'
    | 'image/svg+xml'
    | 'image/webp'
    | (string & {});

/**
 * What a `stream` response carries per message: one schema when the messages
 * are all alike, or a record of server-sent event name to schema for named
 * events.
 */
export type StreamDefinition = z.ZodType | Record<string, z.ZodType>;

/**
 * A response sent piece by piece. Framed as server-sent events unless
 * `contentType` names a `text/*` type (chunks of `z.string()`) or a binary one
 * (chunks of `BinarySchema`).
 */
export interface StreamResponseDefinition {
    /**
     * The schema of one message, or a record of event name to schema.
     */
    stream: StreamDefinition;
    /**
     * The routes a model may call while this response streams. Their
     * `tool_call`, `tool_result` and
     * `tool_error` events join the ones `stream` names, each discriminated on
     * the tool's dotted key.
     */
    tools?: Routes;
    /**
     * Schema for the response headers. Each property becomes one
     * response header.
     */
    headers?: z.ZodType;
    /**
     * The `Content-Type` of this response.
     *
     * @default 'text/event-stream'
     */
    contentType?: ResponseContentType;
    body?: never;
}

/**
 * How one response may be cached, sent as its `Cache-Control` header.
 *
 * `'no-store'` forbids every cache from keeping the response at all, and rules
 * out every other directive.
 */
export type CachePolicy =
    | 'no-store'
    | {
          /**
           * Which caches may store the response. `private` is the caller's own
           * browser; `public` is any cache in between, including a CDN or a
           * corporate proxy. A response on a route behind `security` wants
           * `private`, and `defineConfig` throws on `public` there.
           */
          scope?: 'public' | 'private';
          /**
           * How long the response stays fresh, in seconds.
           *
           * @example
           * 300
           */
          maxAge?: number;
          /**
           * How long a shared cache may keep the response, in seconds. Takes
           * precedence over `maxAge` for CDNs and proxies, which lets a browser
           * and a CDN hold the response for different lengths of time.
           */
          sharedMaxAge?: number;
          /**
           * How long a cache may keep serving the response after it goes stale
           * while it fetches a fresh one in the background, in seconds.
           * RFC 5861.
           */
          staleWhileRevalidate?: number;
          /**
           * How long a cache may keep serving the stale response when this API
           * is erroring, in seconds. RFC 5861.
           */
          staleIfError?: number;
          /**
           * Store the response, but check back before every reuse.
           */
          noCache?: true;
          /**
           * Once the response goes stale, do not serve it again without
           * checking back.
           */
          mustRevalidate?: true;
          /**
           * The response will not change while it is fresh, so a reload need
           * not check back. RFC 8246.
           */
          immutable?: true;
          /**
           * The request headers that change the response, sent as `Vary`. A
           * cache keys on them instead of serving one caller's response to the
           * next.
           *
           * @example
           * ['authorization']
           */
          vary?: readonly string[];
      };

/**
 * A response: a schema for the body, an object declaring the body schema with
 * optional response `headers`, `contentType`, `cache` policy, and `etag`, or a
 * {@link StreamResponseDefinition} sent piece by piece.
 */
export type ResponseDefinition =
    | z.ZodType
    | {
          /**
           * Schema for the response body.
           */
          body: z.ZodType;
          /**
           * Schema for the response headers. Each property becomes one
           * response header.
           */
          headers?: z.ZodType;
          /**
           * The `Content-Type` of this response.
           *
           * @default 'application/json'
           */
          contentType?: ResponseContentType;
          /**
           * How this response may be cached, sent as its `Cache-Control` and
           * `Vary` headers. A handler returning its own `cache-control` header
           * wins for that request.
           *
           * @example
           * cache: 'no-store'
           *
           * @example
           * cache: {
           *     scope: 'private',
           *     maxAge: 300,
           *     vary: ['authorization'],
           * }
           */
          cache?: CachePolicy;
          /**
           * Send an `ETag` for this response, and answer `304 Not Modified`
           * when the caller's `If-None-Match` already holds it. The tag hashes
           * the body, so the handler still runs; what it saves is sending the
           * body again. Pairs with a `cache` policy that revalidates, such as
           * `noCache` or `maxAge: 0` with `mustRevalidate`.
           *
           * Successful responses only, since `304` says the representation the
           * caller holds is still current.
           */
          etag?: true;
          stream?: never;
      }
    | StreamResponseDefinition;

/**
 * A single security requirement on a route, as `defineConfig` writes it from
 * that route's `auth`: a scheme name, or a map of scheme name to the scopes it
 * requires. Mirrors an entry of OpenAPI's `operation.security` array.
 */
export type SecurityRequirement<SchemeNames extends string = string> = SchemeNames | { [Name in SchemeNames]?: readonly string[] };

/**
 * The scheme name(s) a {@link SecurityRequirement} entry references.
 */
export type SchemeNameOf<Entry> = Entry extends string ? Entry : Extract<keyof Entry, string>;

/**
 * The permissions a route requires, set by `defineConfig` from its `auth.requires`. Keyed by what is acted on, listing the verbs, e.g.
 * `{ workspace: ['delete'] }`. The caller has to hold every one of them.
 */
export type RequiredPermissions = Record<string, readonly string[]>;

/**
 * A path starting with `/`.
 */
export type RoutePath = `/${string}`;

/**
 * What a route requires of its caller: an identity name, several of them for
 * either, `false` for a public route, or the object form narrowing to the roles
 * it accepts or the permissions the caller has to hold.
 *
 * @example
 * auth: 'member'
 *
 * @example
 * auth: {
 *     identity: 'member',
 *     requires: {
 *         workspace: ['delete'],
 *     },
 * }
 */
export type RouteAuth<Names extends string = string> =
    | false
    | Names
    | readonly Names[]
    | {
          identity: Names | readonly Names[];
          roles?: string | readonly string[];
          requires?: RequiredPermissions;
      };

/**
 * Rejects a route that is both `hidden` and a `tool`: a hidden route is left out
 * of everything that publishes routes, MCP included.
 */
export type RouteHiddenToolCheck<Route> = Route extends {
    hidden: true;
    tool: true | RouteToolOptions;
}
    ? {
          tool: {
              'kizuna: a hidden route cannot publish as a tool. Remove `tool`, or `hidden`': true;
          };
      }
    : unknown;

/**
 * Response headers keyed by name.
 */
export type ResponseHeaders = Record<string, string>;

/**
 * Key under which every declaration says what it is, so `kizuna generate` can
 * tell a route from a job from any other export. A symbol, so nothing that
 * walks a declaration's own entries sees it.
 */
export const DECLARATION: unique symbol = Symbol.for('kizuna.declaration') as symbol as typeof DECLARATION;

export type DeclarationKind = 'route' | 'job' | 'tool' | 'identity' | 'requestContext';

/**
 * Where a declaration stores what answers it. Off the string keys, so a builder
 * can carry both the declaration and the `handler` that attaches one.
 */
// Registry-global: a dual ESM/CJS install would otherwise hold two different symbols.
export const HANDLER: unique symbol = Symbol.for('kizuna.handler') as symbol as typeof HANDLER;

/**
 * A handler as the route type carries it. Each route narrows its own arguments
 * and return through `k.route(...).handler(...)`.
 */
export type RouteHandlerFunction = (args: never) => unknown;

/**
 * What a route publishes as, over MCP. `description`, `title` and the four
 * hints are MCP's own, field for field. `ui` and `visibility` are MCP Apps' own, and `needsApproval` is kizuna's.
 *
 * Each hint defaults from the route's method, so a `GET` is already marked read
 * only and a `DELETE` already destructive. Set one to say what the method
 * cannot.
 */
export interface RouteToolOptions {
    /**
     * What a model reads before deciding to call this route. Defaults to the
     * route's `summary`, which a route has to carry to be a tool at all.
     */
    description?: string;
    /**
     * A human-readable name, for a client listing tools. Defaults to the
     * route's `summary`.
     */
    title?: string;
    /**
     * The route only reads. It changes nothing the caller could observe later.
     * Defaults to true for `GET` and `HEAD`.
     */
    readOnlyHint?: boolean;
    /**
     * Calling twice with the same input does what calling once did. Defaults to
     * true for `PUT` and `DELETE`.
     */
    idempotentHint?: boolean;
    /**
     * The route may remove or overwrite something. Defaults to true for
     * `DELETE`, and to false for a read-only method.
     */
    destructiveHint?: boolean;
    /**
     * The route reaches something outside this API, such as the public
     * internet.
     */
    openWorldHint?: boolean;
    /**
     * The person approves each call before it runs as a tool.
     *
     * @example
     * ```ts
     * tool: {
     *     needsApproval: true,
     * },
     * ```
     */
    needsApproval?: boolean;
    /**
     * The page a host shows this tool's result in, for a host that supports
     * MCP Apps. Other hosts read the result as text.
     *
     * @example
     * ```ts
     * tool: {
     *     ui: userView,
     * },
     * ```
     */
    ui?: ToolView;
    /**
     * Who may call this tool. `['app']` keeps it from the model, for a tool
     * only a view calls.
     *
     * @default ['model', 'app']
     */
    visibility?: readonly ToolVisibility[];
}

export interface RouteDefinition<GroupPaths extends string = string, SchemeNames extends string = string> {
    method: Method;
    /**
     * What this route requires of its caller. See {@link RouteAuth}.
     */
    auth?: RouteAuth<SchemeNames>;
    /**
     * Use `:paramName` for path parameters.
     *
     * Note: paths are matched exactly per RFC 3986, so `/users/1` and `/users/1/` are distinct resources.
     */
    path: RoutePath;
    summary?: string;
    description?: string;
    /**
     * Publish this route over MCP, so a model may call it. `true` takes the
     * route's `summary` as the description a model reads, and derives every
     * hint from the method's RFC 9110 semantics.
     *
     * @example
     * tool: true,
     *
     * @example
     * tool: {
     *     description: 'Look up tomorrow forecast for one city',
     *     openWorldHint: true,
     * },
     */
    tool?: boolean | RouteToolOptions;
    /**
     * Keep this route out of the generated clients, the OpenAPI document and
     * MCP. It is still served.
     *
     * @example
     * ```ts
     * check: k
     *     .route({
     *         method: 'GET',
     *         path: '/health',
     *         hidden: true,
     *         responses: {
     *             200: HealthSchema,
     *         },
     *     })
     *     .handler(() => ({
     *         status: 200,
     *         body: {
     *             status: 'ok',
     *         },
     *     })),
     * ```
     */
    hidden?: boolean;
    /**
     * Receive the body exactly as it was sent, as `rawBody`, beside the
     * validated `body`. Check a sender's signature against `rawBody`, since
     * re-serialising the JSON can change a byte and break it.
     *
     * @example
     * ```ts
     * resendEvents: k
     *     .route({
     *         method: 'POST',
     *         path: '/webhooks/resend',
     *         auth: false,
     *         hidden: true,
     *         rawBody: true,
     *         body: ResendEventSchema,
     *         responses: {
     *             204: z.void(),
     *         },
     *     })
     *     .handler(({ rawBody, headers }) => {
     *         verifySignature(rawBody, headers);
     *
     *         return {
     *             status: 204,
     *         };
     *     }),
     * ```
     */
    rawBody?: true;
    /**
     * The most bytes this route's request body may hold. A larger body is
     * answered with `413 Content Too Large` before any of it is parsed.
     *
     * @default the config's `bodyLimit`, or 1 MiB
     * @example
     * ```ts
     * importEvents: k.route({
     *     method: 'POST',
     *     path: '/events/import',
     *     auth: 'user',
     *     bodyLimit: 10 * 1024 * 1024,
     *     body: EventImportSchema,
     *     responses: {
     *         202: z.void(),
     *     },
     * }),
     * ```
     */
    bodyLimit?: number;
    /**
     * How many levels of objects and arrays JSON in this route's query values and body may nest. Deeper JSON is
     * answered with `400` before the schema runs.
     *
     * @default the config's `nestingLimit`, or 64
     * @example
     * ```ts
     * listTasks: k.route({
     *     method: 'GET',
     *     path: '/tasks',
     *     auth: 'user',
     *     nestingLimit: 128,
     *     query: z.object({
     *         filter: TaskFilterSchema.optional(),
     *     }),
     *     responses: {
     *         200: z.array(TaskSchema),
     *     },
     * }),
     * ```
     */
    nestingLimit?: number;
    /**
     * Deprecates the route. Pass a message to tell callers what to use instead,
     * or the object form to announce the deprecation in response headers.
     */
    deprecated?:
        | boolean
        | string
        | {
              message?: string;
              /**
               * When the route became deprecated, ISO 8601.
               * A date alone means midnight UTC. Sent in the `Deprecation` header.
               *
               * @example
               * '2026-03-01'
               *
               * @example
               * '2026-03-01T12:00:00Z'
               */
              date?: string;
              /**
               * Documentation about the deprecation. Sent in the `Link` header.
               *
               * @example
               * 'https://example.com/changelog/delete-user'
               */
              link?: string;
          };
    /**
     * When the route will be removed, ISO 8601.
     * A date alone means midnight UTC. Sent in the `Sunset` header.
     *
     * @example
     * '2027-01-01'
     *
     * @example
     * '2027-01-01T12:00:00Z'
     */
    sunset?:
        | string
        | {
              /**
               * @example
               * '2027-01-01'
               *
               * @example
               * '2027-01-01T12:00:00Z'
               */
              date: string;
              /**
               * The retirement policy. Sent in the `Link` header.
               *
               * @example
               * 'https://example.com/retirement-policy'
               */
              link?: string;
          };
    /**
     * More groups to list this route under, as dotted paths.
     */
    groups?: readonly GroupPaths[];
    /**
     * The security schemes this route requires, referencing identities named
     * under `identities` on `defineConfig`. Each entry is a scheme name or a
     * `{ scheme: scopes }` map. Set by `defineConfig` from the route's `auth`;
     * `[]` marks the route public.
     */
    security?: readonly SecurityRequirement<SchemeNames>[];
    /**
     * The roles the route accepts, set by `defineConfig` from its `auth.roles`.
     * The caller holds at least one of them.
     */
    roles?: readonly string[];
    /**
     * The permissions the caller has to hold, set by `defineConfig` from its
     * `auth.requires`. See {@link RequiredPermissions}.
     */
    requires?: RequiredPermissions;
    externalDocs?: {
        url: string;
        description?: string;
    };
    contentType?: 'application/json' | 'multipart/form-data' | 'application/x-www-form-urlencoded';
    body?: z.ZodType;
    query?: z.ZodType;
    pathParams?: z.ZodType;
    headers?: z.ZodType;
    /**
     * Responses keyed by HTTP status code. Each value is a schema for the body,
     * an object declaring the body schema with optional response `headers` and
     * `contentType`, or an object declaring a `stream` sent piece by piece.
     *
     * @example
     * ```ts
     * responses: {
     *     // Bare schema, the response body, sent as application/json
     *     200: UserSchema,
     *     // Object form, body plus headers and/or a non-default content type
     *     201: {
     *         body: UserSchema,
     *         headers: z.object({ 'x-request-id': z.string() }),
     *         contentType: 'application/json',
     *     },
     *     // Stream form, server-sent events named delta and done
     *     202: {
     *         stream: {
     *             delta: z.object({ text: z.string() }),
     *             done: z.object({ outputTokens: z.int() }),
     *         },
     *     },
     * }
     * ```
     */
    responses: {
        [status: number]: ResponseDefinition;
    };
    /**
     * The handler that answers this route. Attach it with
     * `k.route(...).handler(...)`, which types `body`, `params`, `query` and
     * `headers` from this route and checks the return against `responses`.
     */
    [HANDLER]?: RouteHandlerFunction;
}

/**
 * Where a tree from `k.routes` carries its group's dotted path.
 */
export const ROUTES_GROUP: unique symbol = Symbol.for('kizuna.routes.group') as symbol as typeof ROUTES_GROUP;

/**
 * Type-only key under which `defineConfig` brands each route with its resolved
 * handler context. Never written at runtime.
 */
export const HANDLER_CONTEXT_BRAND: unique symbol = Symbol.for('kizuna.route.handlerContext') as symbol as typeof HANDLER_CONTEXT_BRAND;

export interface HandlerContextBrand<Context> {
    readonly [HANDLER_CONTEXT_BRAND]?: Context;
}

/**
 * Type-only key under which `defineConfig` brands a guarded route with the
 * statuses its guard answers for it. Never written at runtime.
 */
export const AUTO_RESPONSES_BRAND: unique symbol = Symbol.for('kizuna.route.autoResponses') as symbol as typeof AUTO_RESPONSES_BRAND;

export const AUTO_GUARD_BRAND: unique symbol = Symbol.for('kizuna.route.guardBody') as symbol as typeof AUTO_GUARD_BRAND;
export const AUTO_GUARD_WRITTEN_BRAND: unique symbol = Symbol.for(
    'kizuna.route.guardBodyWritten'
) as symbol as typeof AUTO_GUARD_WRITTEN_BRAND;

export interface AutoResponsesBrand<Statuses extends number, Body = ProblemDetails, Written = { detail: string }> {
    readonly [AUTO_RESPONSES_BRAND]?: Statuses;
    readonly [AUTO_GUARD_BRAND]?: Body;
    /**
     * The body a handler writes when it answers the `403` itself.
     */
    readonly [AUTO_GUARD_WRITTEN_BRAND]?: Written;
}

/**
 * The statuses a route's `auth` puts on it once it names an identity.
 */
export type GuardStatus = Extract<KnownStatus, 401 | 403>;

export interface Routes<GroupPaths extends string = string, SchemeNames extends string = string> {
    [ROUTES_GROUP]?: string;
    [key: string]: RouteDefinition<GroupPaths, SchemeNames> | Routes<GroupPaths, SchemeNames>;
}

/**
 * A route as authored in `k.route` and `k.routes`: the route shape minus
 * `security`, `roles` and `requires`, which `defineConfig` resolves from its
 * `auth`. Writing any of them on a route is a type error.
 */
export type AuthoredRouteDefinition<GroupPaths extends string = string, Names extends string = string> = Omit<
    RouteDefinition<GroupPaths>,
    'security' | 'roles' | 'requires' | 'auth'
> & {
    security?: never;
    roles?: never;
    requires?: never;
    /**
     * What this route requires of its caller. See {@link RouteAuth}.
     */
    auth?: RouteAuth<Names>;
};

/**
 * A tree of {@link AuthoredRouteDefinition}s, the shape `k.routes` accepts.
 */
export interface AuthoredRoutes<GroupPaths extends string = string, Names extends string = string> {
    [ROUTES_GROUP]?: string;
    [key: string]: AuthoredRouteDefinition<GroupPaths, Names> | AuthoredRoutes<GroupPaths, Names>;
}
