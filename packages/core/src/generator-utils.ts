import type { z } from 'zod';
import type { CachePolicy, ResponseDefinition, RouteDefinition, StreamDefinition, StreamResponseDefinition } from './types.js';
import { readDef, resolveBaseType, unwrapOptionalWrappers } from './zod-internals.js';

// Kept out of generator.ts so importing these doesn't pull in its node:fs dependency.

export const isZodSchema = (value: unknown): value is z.ZodType => typeof value === 'object' && value !== null && '_zod' in value;

/**
 * Whether a response is sent piece by piece, declared with `stream` in place of `body`.
 */
export const isStreamResponse = (value: ResponseDefinition | undefined): value is StreamResponseDefinition =>
    value !== undefined && typeof value === 'object' && !isZodSchema(value) && 'stream' in value && value.stream !== undefined;

const STRUCTURED_TYPES: ReadonlySet<string> = new Set(['object', 'array', 'record', 'tuple', 'map', 'set']);

const unionOptions = (schema: z.core.$ZodType): z.core.$ZodType[] => {
    const def = readDef(unwrapOptionalWrappers(schema).inner);
    return def.type === 'union' ? (def.options ?? []).flatMap(unionOptions) : [schema];
};

const holdsOnlyValues = (schema: z.core.$ZodType): boolean =>
    unionOptions(schema).every((option) => !STRUCTURED_TYPES.has(resolveBaseType(option)));

/**
 * Whether a query field travels as one JSON text. A value or a list of values
 * is written as plain text and anything else is JSON.
 */
export const isJsonQueryField = (schema: z.core.$ZodType): boolean =>
    !unionOptions(schema).every((option) => {
        const def = readDef(unwrapOptionalWrappers(option).inner);
        return holdsOnlyValues(def.type === 'array' && def.element !== undefined ? def.element : option);
    });

/**
 * Whether a route takes its body as a form, where every field arrives as text or a file.
 */
export const hasFormBody = (route: Pick<RouteDefinition, 'contentType'>): boolean =>
    route.contentType === 'multipart/form-data' || route.contentType === 'application/x-www-form-urlencoded';

/**
 * Whether the server validates any part of a route's request and so may answer the automatic 400.
 */
export const validatesRequest = (route: Pick<RouteDefinition, 'pathParams' | 'query' | 'headers' | 'body'>): boolean =>
    route.pathParams !== undefined || route.query !== undefined || route.headers !== undefined || route.body !== undefined;

/**
 * The body schema of a response, or `undefined` for a stream, which has none.
 */
export const resolveResponseBody = (value: ResponseDefinition): z.ZodType | undefined => {
    if (isZodSchema(value)) return value;
    if (isStreamResponse(value)) return undefined;
    return value.body;
};

export const resolveResponseStream = (value: ResponseDefinition): StreamDefinition | undefined =>
    isStreamResponse(value) ? value.stream : undefined;

export const resolveResponseHeaders = (value: ResponseDefinition): z.ZodType | undefined =>
    isZodSchema(value) ? undefined : value.headers;

export const resolveResponseContentType = (value: ResponseDefinition | undefined): string | undefined =>
    value === undefined || isZodSchema(value) ? undefined : value.contentType;

export const resolveResponseCache = (value: ResponseDefinition | undefined): CachePolicy | undefined =>
    value === undefined || isZodSchema(value) || isStreamResponse(value) ? undefined : value.cache;

export const resolveResponseEtag = (value: ResponseDefinition | undefined): boolean =>
    value !== undefined && !isZodSchema(value) && !isStreamResponse(value) && value.etag === true;

/**
 * Makes a list of names unique, in order. A name an earlier one already took
 * gets `_` in front until it is free, so `name` and `-name`, both written
 * `name`, become `name` and `_name`. A list with no clash comes back as it was.
 */
export const uniqueNames = (names: readonly string[]): string[] => {
    const taken = new Set<string>();
    return names.map((name) => {
        let unique = name;
        while (taken.has(unique)) unique = `_${unique}`;
        taken.add(unique);
        return unique;
    });
};

export const toPascalCase = (input: string): string => {
    if (!input) return input;
    const cleaned = input.replace(/[^a-zA-Z0-9]+/g, ' ').trim();
    return cleaned
        .split(' ')
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join('');
};

export const toCamelCase = (input: string): string => {
    const pascal = toPascalCase(input);
    if (!pascal) return pascal;
    return pascal.charAt(0).toLowerCase() + pascal.slice(1);
};

/**
 * The local name a type gets when nested inside its owning type: the owner's
 * name stripped from the front (`UserAvatar` inside `User` → `Avatar`).
 */
export const shortTypeName = (typeName: string, ownerName: string): string =>
    typeName.startsWith(ownerName) ? typeName.slice(ownerName.length) : typeName;

/**
 * A hint prefix must end on a PascalCase word boundary. Otherwise `Image` claims
 * `ImagesItem` and the nested short name becomes the mid-word slice `sItem`.
 */
export const isHintPrefix = (typeName: string, prefix: string): boolean =>
    typeName.startsWith(prefix) && /[A-Z]/.test(typeName.charAt(prefix.length));

/**
 * The type name local to an operation scope: the operation name stripped from
 * the front (`createUserInput` inside `createUser` → `Input`), or the full name
 * when stripping would leave nothing.
 */
export const localTypeName = (fullName: string, operationName: string): string => {
    const stripped = fullName.slice(operationName.length);
    return stripped || fullName;
};

/**
 * Matches a valid identifier in the generated languages: a letter or `_`,
 * followed by letters, digits, or `_`.
 */
const IDENTIFIER_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Returns a wire field key as a valid identifier: kept verbatim when already
 * valid, otherwise camelCased from its segments, with a `_` prefix when it
 * starts with a digit.
 */
export const sanitizeFieldName = (key: string): string => {
    if (IDENTIFIER_REGEX.test(key)) return key;
    const segments = key.split(/[^A-Za-z0-9]+/).filter((segment) => segment.length > 0);
    const head = segments[0];
    if (head === undefined) return 'field';
    const headLower = head.charAt(0).toLowerCase() + head.slice(1);
    const camel =
        headLower +
        segments
            .slice(1)
            .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
            .join('');
    return /^[0-9]/.test(camel) ? `_${camel}` : camel;
};

/**
 * Returns the input with every non-identifier character replaced by `_`, with a
 * `_` prefix when it starts with a digit.
 */
export const sanitizeIdentifier = (input: string): string => {
    const cleaned = input.replace(/[^a-zA-Z0-9_]/g, '_');
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
};

/**
 * Returns the camelCase name for a known HTTP error status (`404` → `notFound`),
 * or `status<code>` for unknown ones.
 */
export const statusToCamelCase = (status: number): string => {
    const known: Record<number, string> = {
        400: 'badRequest',
        401: 'unauthorized',
        403: 'forbidden',
        404: 'notFound',
        405: 'methodNotAllowed',
        409: 'conflict',
        410: 'gone',
        422: 'unprocessableEntity',
        429: 'tooManyRequests',
        500: 'internalServerError',
        502: 'badGateway',
        503: 'serviceUnavailable',
    };
    return known[status] ?? `status${status}`;
};

/**
 * True for 2xx status codes.
 */
export const isSuccessStatus = (status: number): boolean => status >= 200 && status < 300;

/**
 * Merges the response headers of every success status into one list. A header
 * is required only when every status declares it as required.
 */
export const mergeHeaderFields = <Field extends { name: string; optional: boolean }>(perStatusHeaders: Field[][]): Field[] => {
    const merged = new Map<string, Field>();
    for (const field of perStatusHeaders.flat()) {
        if (!merged.has(field.name)) merged.set(field.name, field);
    }
    return [...merged.values()].map((field) => {
        const required = perStatusHeaders.every((fields) =>
            fields.some((candidate) => candidate.name === field.name && !candidate.optional)
        );
        return required ? field : { ...field, optional: true };
    });
};

const PARSED_HEADER_TYPES: ReadonlySet<string> = new Set(['number', 'int', 'bigint', 'boolean']);

/**
 * Whether a header's text is its value as a string, like a date or an enum
 * value. A number or a boolean is written as its JSON literal instead.
 */
export const isStringHeader = (schema: z.core.$ZodType): boolean => !PARSED_HEADER_TYPES.has(resolveBaseType(schema));

/**
 * Whether a media type is JSON-serialized: `application/json` or any
 * structured-suffix `+json` type (e.g. `application/problem+json`). Any other
 * type carries a raw body that is written/read as-is.
 */
export const isJsonMediaType = (contentType: string): boolean => {
    const essence = (contentType.split(';')[0] ?? '').trim().toLowerCase();
    return essence === 'application/json' || essence.endsWith('+json');
};
