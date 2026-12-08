import type { z } from 'zod';
import type { ApiDefinition, ResponseDefinition, RouteDefinition, Routes } from 'kizunajs';
import { ValidationErrorSchema } from 'kizunajs/schemas';
import {
    isBinarySchema,
    isJsonMediaType,
    isStreamResponse,
    isVoidSchema,
    readObjectShape,
    resolveResponseBody,
    resolveResponseContentType,
    resolveResponseHeaders,
    streamContentType,
    streamMode,
    toPascalCase,
    unwrapOptionalWrappers,
    type StreamMode,
    listedRoutes,
    validatesRequest,
    accessCatalogOf,
    routeAccessOf,
    type AccessCatalog,
} from 'kizunajs/generator';
import { runtimeSource } from './runtime.js';
import { TypeCollector, docComment, sampleObject, sampleValue, typeOf } from './zod-to-typescript.js';

/**
 * What a generated client is called, and what its header says.
 */
export interface FetchClientOptions {
    /**
     * Name of the generated namespace holding every model and every route's
     * `Params`, `Query`, `Body`, `Headers` and `Result`.
     *
     * @default 'API'
     */
    namespace?: string;
    /**
     * Command the file's header tells a reader to run.
     *
     * @default 'kizuna generate'
     */
    regenerateCommand?: string;
    /**
     * Path to the api this was generated from, relative to the generated
     * file. Named in the header so tooling can tell when the client has fallen
     * behind, and so a reader knows where the API is declared.
     */
    source?: string;
}

const indent = (text: string, depth = 1): string =>
    text
        .split('\n')
        .map((line) => (line.length > 0 ? '    '.repeat(depth) + line : line))
        .join('\n');

const quoted = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

const pathParamNames = (path: string): string[] => [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1] ?? '');

/**
 * One server-sent event, typed from what the response declares. A record of
 * event name to schema becomes a union discriminated on `event`; a single
 * schema is the only shape a message takes.
 */
const eventUnion = (stream: unknown, collector: TypeCollector, namespace: string): string => {
    const frame = 'id?: string; retry?: number';
    if (stream && typeof stream === 'object' && !('_zod' in stream) && !('_def' in stream)) {
        const arms = Object.entries(stream as Record<string, unknown>).map(
            ([event, schema]) =>
                `{ event: '${event}'; data: ${typeOf(schema as never, collector, `${namespace}${toPascalCase(event)}`)}; ${frame} }`
        );
        return arms.length > 0 ? arms.join(' | ') : `{ event?: string; data: string; ${frame} }`;
    }
    return `{ event?: string; data: ${typeOf(stream as never, collector, `${namespace}Message`)}; ${frame} }`;
};

const streamBody = (mode: StreamMode, stream: unknown, collector: TypeCollector, namespace: string): string => {
    if (mode === 'binary') return 'AsyncIterable<Uint8Array>';
    if (mode === 'text') return 'AsyncIterable<string>';
    return `AsyncIterable<${eventUnion(stream, collector, namespace)}>`;
};

interface RouteEmit {
    /**
     * `UsersGetUser`.
     */
    namespace: string;
    /**
     * The method signature this route contributes to the client tree.
     */
    signature: string;
    declaration: string;
    table: string;
}

/**
 * The call a route's `@example` shows: the arguments it cannot be called
 * without, filled with values of the shape each schema declares.
 */
const exampleCall = (routeKey: string, route: RouteDefinition): string => {
    const entries: string[] = [];
    const params = pathParamNames(route.path);
    if (params.length > 0) {
        const shape = route.pathParams ? readObjectShape(route.pathParams) : undefined;
        const fields = params.map((name) => {
            const declared = shape?.[name];
            return `${name}: ${declared ? sampleValue(declared, 0, name) : "'1'"},`;
        });
        entries.push(`params: {\n${indent(fields.join('\n'))}\n},`);
    }
    if (route.query && requiresArgument(route.query)) entries.push(`query: ${sampleObject(route.query)},`);
    if (route.body && !isVoidSchema(route.body) && requiresArgument(route.body)) {
        entries.push(`body: ${sampleValue(route.body)},`);
    }
    if (route.headers && requiresArgument(route.headers)) entries.push(`headers: ${sampleObject(route.headers)},`);

    const args = entries.length > 0 ? `{\n${indent(entries.join('\n'))}\n}` : '';
    return `const result = await client.${routeKey}(${args});`;
};

/**
 * Whether a schema has anything a caller has to pass, so a route whose query is
 * every-field-optional keeps its example to the call itself.
 */
const requiresArgument = (schema: z.core.$ZodType): boolean => {
    const shape = readObjectShape(schema);
    if (!shape) return true;
    return Object.values(shape).some((field) => !unwrapOptionalWrappers(field).optional);
};

/**
 * What an editor shows above a client method: what the route is for, whether it
 * is on its way out, and how it is called.
 */
const routeDoc = (routeKey: string, route: RouteDefinition): string => {
    const lines: string[] = [];
    if (route.summary) lines.push(route.summary);
    if (route.description) {
        if (lines.length > 0) lines.push('');
        lines.push(route.description);
    }

    if (route.deprecated !== undefined && route.deprecated !== false) {
        const message =
            typeof route.deprecated === 'string'
                ? route.deprecated
                : typeof route.deprecated === 'object'
                  ? route.deprecated.message
                  : undefined;
        if (lines.length > 0) lines.push('');
        lines.push(`@deprecated ${message ?? ''}`.trimEnd());
    }

    if (lines.length > 0) lines.push('');
    lines.push('@example', exampleCall(routeKey, route));
    return docComment(lines);
};

const emitRoute = (routeKey: string, key: string, route: RouteDefinition, collector: TypeCollector, namespaceName: string): RouteEmit => {
    const namespace = routeKey.split('.').map(toPascalCase).join('');
    const members: string[] = [];
    const args: string[] = [];

    const params = pathParamNames(route.path);
    const { pathParams, query, body, headers } = route;
    if (params.length > 0) {
        const paramsType = pathParams
            ? collector.readingInput(() => typeOf(pathParams, collector, `${namespace}Params`))
            : `{\n${indent(params.map((name) => `${name}: string;`).join('\n'))}\n}`;
        members.push(`export type Params = ${paramsType};`);
        args.push(`params: ${namespaceName}.${namespace}.Params`);
    }

    if (query) {
        members.push(`export type Query = ${collector.readingInput(() => typeOf(query, collector, `${namespace}Query`))};`);
        args.push(`query${requiresArgument(query) ? '' : '?'}: ${namespaceName}.${namespace}.Query`);
    }

    if (body && !isVoidSchema(body)) {
        members.push(`export type Body = ${collector.readingInput(() => typeOf(body, collector, `${namespace}Body`))};`);
        args.push(`body: ${namespaceName}.${namespace}.Body`);
    }

    if (headers) {
        members.push(`export type Headers = ${collector.readingInput(() => typeOf(headers, collector, `${namespace}Headers`))};`);
        args.push(`headers${requiresArgument(headers) ? '' : '?'}: ${namespaceName}.${namespace}.Headers`);
    } else {
        args.push('headers?: Record<string, string>');
    }

    args.push('fetchOptions?: RequestInit');

    // The route tree never carries the automatic 400, so the union adds it here.
    const validates = validatesRequest(route);
    const declaredBadRequest = Object.keys(route.responses).includes('400');
    const validationBody = validates ? typeOf(ValidationErrorSchema, collector, 'ValidationError') : undefined;

    const results = Object.entries(route.responses).map(([status, response]) => {
        const headers = resolveResponseHeaders(response);
        const headerType = headers ? typeOf(headers, collector, `${namespace}${status}Headers`) : 'Record<string, string>';

        if (isStreamResponse(response)) {
            const mode = streamMode(response);
            return `{ status: ${status}; body: ${streamBody(mode, (response as { stream?: unknown }).stream, collector, `${namespace}${status}`)}; headers: ${headerType} }`;
        }

        const schema = resolveResponseBody(response);
        const body = schema ? typeOf(schema, collector, `${namespace}${status}`) : 'undefined';
        const widened = status === '400' && validationBody ? `${body} | ${validationBody}` : body;
        return `{ status: ${status}; body: ${widened}; headers: ${headerType} }`;
    });

    if (validationBody && !declaredBadRequest) {
        results.push(`{ status: 400; body: ${validationBody}; headers: Record<string, string> }`);
    }

    members.push(`export type Result =\n${indent(results.map((result) => `| ${result}`).join('\n'))};`);

    const argsType = `{\n${indent(args.map((arg) => `${arg};`).join('\n'))}\n}`;

    const tableEntries = [`method: '${route.method}'`, `path: '${route.path}'`];
    if (route.contentType) tableEntries.push(`contentType: '${route.contentType}'`);
    const responses = Object.entries(route.responses).map(([status, response]) =>
        isStreamResponse(response)
            ? `${status}: { stream: true, contentType: '${streamContentType(response)}' }`
            : `${status}: ${readEntry(response)}`
    );
    // The runtime and its wrappers read the table alone, so it lists the 400 the types add.
    if (validationBody && !declaredBadRequest) responses.push('400: {}');
    tableEntries.push(`responses: {\n${indent(responses.map((entry) => `${entry},`).join('\n'))}\n}`);

    const streams = Object.values(route.responses).some((response) => isStreamResponse(response));

    return {
        namespace,
        signature: `${routeDoc(routeKey, route)}${key}: ClientMethod<'${route.method}', ${streams}, ${argsType}, ${namespaceName}.${namespace}.Result>;`,
        declaration: `export namespace ${namespace} {\n${indent(members.join('\n\n'))}\n}`,
        table: `${key}: {\n${indent(tableEntries.map((entry) => `${entry},`).join('\n'))}\n},`,
    };
};

/**
 * How the client reads a body that does not stream: as bytes for a binary schema, as text for any other media type than
 * JSON, as JSON otherwise.
 */
const readEntry = (response: ResponseDefinition): string => {
    const schema = resolveResponseBody(response);
    if (schema && isBinarySchema(schema)) return `{ read: 'bytes' }`;
    const contentType = resolveResponseContentType(response);
    return contentType !== undefined && !isJsonMediaType(contentType) ? `{ read: 'text' }` : '{}';
};

const isRoute = (value: unknown): value is RouteDefinition =>
    !!value && typeof value === 'object' && typeof (value as RouteDefinition).method === 'string';

interface TreeEmit {
    signatures: string;
    table: string;
    declarations: string[];
    /**
     * Every route the tree holds, by its dotted key.
     */
    routes: Array<[string, RouteDefinition]>;
}

const emitTree = (routes: Routes, prefix: string, collector: TypeCollector, namespaceName: string): TreeEmit => {
    const signatures: string[] = [];
    const tables: string[] = [];
    const declarations: string[] = [];
    const walked: Array<[string, RouteDefinition]> = [];

    for (const key of Object.keys(routes)) {
        const node = routes[key];
        const routeKey = prefix ? `${prefix}.${key}` : key;

        if (isRoute(node)) {
            const emitted = emitRoute(routeKey, key, node, collector, namespaceName);
            signatures.push(emitted.signature);
            tables.push(emitted.table);
            declarations.push(emitted.declaration);
            walked.push([routeKey, node]);
            continue;
        }

        if (node && typeof node === 'object') {
            const group = emitTree(node as Routes, routeKey, collector, namespaceName);
            signatures.push(`${key}: {\n${indent(group.signatures)}\n};`);
            tables.push(`${key}: {\n${indent(group.table)}\n},`);
            declarations.push(...group.declarations);
            walked.push(...group.routes);
        }
    }

    return {
        signatures: signatures.join('\n'),
        table: tables.join('\n'),
        declarations,
        routes: walked,
    };
};

/**
 * The `Role` and `Permission` types an API with roles adds to the namespace.
 */
const emitAccessTypes = (catalog: AccessCatalog): string[] => {
    const types = [
        `${docComment(['A role a caller holds.'])}export type Role = ${catalog.roles.map((role) => JSON.stringify(role)).join(' | ')};`,
    ];
    if (catalog.permissions.length > 0) {
        types.push(
            `${docComment(['A permission a role holds, as `resource:verb`.'])}export type Permission = ${catalog.permissions.map((permission) => JSON.stringify(permission)).join(' | ')};`
        );
    }
    return types;
};

/**
 * `RouteKey`, `Caller` and `canCall`, which tell an app whether a caller may
 * call a route before it calls.
 */
const emitCanCall = (catalog: AccessCatalog, routes: ReadonlyArray<[string, RouteDefinition]>, namespaceName: string): string => {
    const holdsPermissions = catalog.permissions.length > 0;
    const rules = routes.flatMap(([routeKey, route]) => {
        const access = routeAccessOf(route);
        if (access === undefined) return [];
        const fields: string[] = [];
        if (access.roles !== undefined) fields.push(`roles: [\n${indent(access.roles.map((role) => `${quoted(role)},`).join('\n'))}\n],`);
        if (access.requires !== undefined) {
            fields.push(`requires: [\n${indent(access.requires.map((permission) => `${quoted(permission)},`).join('\n'))}\n],`);
        }
        return [`${quoted(routeKey)}: {\n${indent(fields.join('\n'))}\n},`];
    });
    const [example] = routes.find(([, route]) => routeAccessOf(route) !== undefined) ?? routes[0] ?? ['health.getHealth'];
    const ruleType = holdsPermissions
        ? `{\n    roles?: readonly ${namespaceName}.Role[];\n    requires?: readonly ${namespaceName}.Permission[];\n}`
        : `{\n    roles?: readonly ${namespaceName}.Role[];\n}`;
    const permissionCheck = holdsPermissions
        ? '\n    return (rule.requires ?? []).every((permission) => caller.permissions?.includes(permission) === true);'
        : '\n    return true;';

    return `
${docComment(['Every route, by its dotted key.'])}export type RouteKey =
${indent(routes.map(([routeKey]) => `| ${quoted(routeKey)}`).join('\n'))};

${docComment(['What a caller holds, as the API returns it for the signed-in user.'])}export interface Caller {
${indent(
    [
        `${docComment(['The roles the caller holds.'])}roles?: readonly ${namespaceName}.Role[];`,
        ...(holdsPermissions
            ? [`${docComment(['The permissions the caller holds.'])}permissions?: readonly ${namespaceName}.Permission[];`]
            : []),
    ].join('\n')
)}
}

const access: {
    readonly [Route in RouteKey]?: ${indent(ruleType).trimStart()};
} = {
${indent(rules.join('\n'))}
};

${docComment([
    'Whether a caller may call a route, by the roles it accepts and the',
    'permissions it requires. Use it to hide what the caller cannot do.',
    '',
    '@example',
    `if (canCall(me, ${quoted(example)})) {`,
    '    showButton();',
    '}',
])}export const canCall = (caller: Caller, route: RouteKey): boolean => {
    const rule = access[route];
    if (rule === undefined) return true;
    if (rule.roles !== undefined && !rule.roles.some((role) => caller.roles?.includes(role) === true)) return false;${permissionCheck}
};
`;
};

/**
 * Renders a TypeScript client from an api: its named types, the route table
 * the runtime reads, and a `createClient` typed against both.
 */
/**
 * The headers a request context declares, as one interface the caller fills
 * once. Absent when the API declares no request context that reads headers.
 */
const emitRequestContext = (contract: ApiDefinition, collector: TypeCollector): { declaration: string; required: boolean } | undefined => {
    const declarations = Object.values(contract.requestContext ?? {});
    const fields: string[] = [];
    let required = false;
    for (const declaration of declarations) {
        const headers = (declaration as { headers?: z.core.$ZodType }).headers;
        if (!headers) continue;
        required ||= requiresArgument(headers);
        const rendered = collector.readingInput(() => typeOf(headers, collector, 'RequestContext'));
        const inner = rendered
            .trim()
            .replace(/^\{/, '')
            .replace(/\}$/, '')
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line !== '')
            .join('\n');
        if (inner !== '') fields.push(inner);
    }
    if (fields.length === 0) return undefined;
    return {
        declaration: `export interface RequestContext {\n${indent(fields.join('\n'))}\n}`,
        required,
    };
};

/**
 * A constructor per brand, so a value from outside the API becomes one with
 * `toUserId('usr_k7f3q9')` rather than a cast.
 */
const emitBrandConstructors = (collector: TypeCollector, namespaceName: string): string =>
    collector
        .allBrands()
        .map(
            ({ name, base, example }) => `
${docComment([
    `Brands a value from outside the API, like a URL segment, as \`${namespaceName}.${name}\`. A value from a response is branded already.`,
    '',
    '@example',
    `const id = to${name}(${example});`,
])}export const to${name} = (value: ${base}): ${namespaceName}.${name} => value as ${namespaceName}.${name};
`
        )
        .join('');

/**
 * Tells kizuna's validation error from a 400 the route declares itself.
 */
const emitValidationGuard = (namespaceName: string): string => `
${docComment([
    `Whether a \`400\` body is the validation error kizuna sends, rather than a \`400\` the route declares itself.`,
    '',
    '@example',
    'if (result.status === 400 && isValidationError(result.body)) {',
    '    console.log(result.body.errors);',
    '}',
])}export const isValidationError = (body: unknown): body is ${namespaceName}.ValidationError =>
    typeof body === 'object' && body !== null && 'errors' in body && Array.isArray(body.errors);
`;

/**
 * Declared in the file, so a brand needs nothing installed.
 */
const BRAND_DECLARATION = `declare const kizunaBrand: unique symbol;

/**
 * Tells one branded type from another with the same base.
 */
type KizunaBrand<Name extends string> = {
    readonly [kizunaBrand]: {
        readonly [Key in Name]: true;
    };
};

`;

export const generateFetchClient = (contract: ApiDefinition, options: FetchClientOptions = {}): string => {
    const { namespace: namespaceName = 'API', regenerateCommand = 'kizuna generate', source } = options;
    const collector = new TypeCollector();
    const tree = emitTree(listedRoutes(contract), '', collector, namespaceName);
    const requestContext = emitRequestContext(contract, collector);

    const models = collector.all().map((model) => {
        const doc = model.description ? `/**\n * ${model.description}\n */\n` : '';
        return `${doc}export type ${model.name} = ${model.body};`;
    });

    const catalog = accessCatalogOf(contract);
    if (catalog !== undefined) {
        for (const name of ['Role', 'Permission']) {
            if (collector.all().some((model) => model.name === name)) {
                throw new Error(
                    `@kizunajs/fetch: a model is named '${name}', which the client uses for the API's roles. Give the model another title.`
                );
            }
        }
    }
    const accessTypes = catalog === undefined ? [] : emitAccessTypes(catalog);
    const canCall = catalog === undefined ? '' : emitCanCall(catalog, tree.routes, namespaceName);

    const api = [...models, ...accessTypes, ...tree.declarations].join('\n\n');
    const brands = emitBrandConstructors(collector, namespaceName);
    const guards = collector.all().some((model) => model.name === 'ValidationError') ? emitValidationGuard(namespaceName) : '';

    const header = [
        ' * Generated by @kizunajs/fetch. Do not edit.',
        ' *',
        ...(source === undefined ? [] : [` * Source: ${source}`]),
        ` * Regenerate: ${regenerateCommand}`,
    ].join('\n');

    return `/* eslint-disable */
/**
${header}
 */
${collector.usesBrand() ? BRAND_DECLARATION : ''}export namespace ${namespaceName} {
${indent(api)}
}

export interface Client {
${indent(tree.signatures)}
}

const routes: GeneratedRoutes = {
${indent(tree.table)}
};
${canCall}${brands}${guards}
${
    requestContext === undefined
        ? `/**
 * A client for this API. Pass the base URL and anything else the runtime takes.
 */
export const createClient = (config: ClientConfig): Client => buildClient(routes, config) as unknown as Client;`
        : `${requestContext.declaration}

/**
 * A client for this API. Pass the base URL, the request context headers this
 * API declares, and anything else the runtime takes.
 */
export const createClient = (config: ClientConfig & { requestContext${requestContext.required ? '' : '?'}: RequestContext }): Client =>
    buildClient(routes, config) as unknown as Client;`
}

${runtimeSource}`;
};
