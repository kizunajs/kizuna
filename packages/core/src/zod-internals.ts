import { z } from 'zod';

/**
 * Shape of a schema's internal `_zod.def`, narrowed to the fields Kizuna reads.
 */
export interface ZodDef {
    type?: string;
    coerce?: boolean;
    innerType?: z.core.$ZodType;
    element?: z.core.$ZodType;
    items?: z.core.$ZodType[];
    rest?: z.core.$ZodType | null;
    in?: z.core.$ZodType;
    out?: z.core.$ZodType;
    shape?: Record<string, z.core.$ZodType>;
    entries?: Record<string, string>;
    values?: unknown[];
    options?: z.core.$ZodType[];
    discriminator?: string;
    checks?: Array<{
        format?: string;
        def?: {
            format?: string;
            check?: string;
        };
    }>;
    format?: string;
    defaultValue?: unknown;
    valueType?: z.core.$ZodType;
    left?: z.core.$ZodType;
    right?: z.core.$ZodType;
}

/**
 * Reads a schema's internal `_zod.def`.
 */
export const readDef = (schema: z.core.$ZodType): ZodDef => schema._zod.def as ZodDef;

/**
 * Returns the schema's kind (`'string'`, `'object'`, `'optional'`, `'void'`, …).
 */
export const readDefType = (schema: z.core.$ZodType): string | undefined => readDef(schema).type;

/**
 * True for `z.void()` schemas.
 */
export const isVoidSchema = (schema: z.core.$ZodType): boolean => readDefType(schema) === 'void';

/**
 * True for `z.object()` schemas.
 */
export const isObjectSchema = (schema: z.core.$ZodType): boolean => readDefType(schema) === 'object';

const INTEGER_FORMATS: ReadonlySet<string> = new Set(['safeint', 'int32', 'int64', 'int']);

/**
 * True for integer-formatted number schemas (`z.int()`, `.int()`, int32/64, …).
 */
export const isIntegerSchema = (schema: z.core.$ZodType): boolean => {
    const def = readDef(schema);
    if (def.format !== undefined && INTEGER_FORMATS.has(def.format)) return true;
    return def.checks?.some((check) => check.def?.format !== undefined && INTEGER_FORMATS.has(check.def.format)) ?? false;
};

/**
 * Returns the field map of an object schema, or undefined for non-objects.
 */
export const readObjectShape = (schema: z.core.$ZodType): Record<string, z.core.$ZodType> | undefined => readDef(schema).shape;

/**
 * Schema kinds that wrap an `innerType` (`optional`, `nullable`, `default`, …).
 */
export const WRAPPER_TYPES: ReadonlySet<string> = new Set([
    'optional',
    'nullable',
    'default',
    'prefault',
    'catch',
    'nonoptional',
    'success',
    'readonly',
]);

/**
 * The schema kind a value is checked against once wrappers and the input side of
 * a pipe are peeled away. `z.string().transform(...)` resolves to `'string'`,
 * which is what makes it a valid path or query param.
 */
export const resolveBaseType = (schema: z.core.$ZodType): string => {
    const def = readDef(schema);
    if (def.type && WRAPPER_TYPES.has(def.type) && def.innerType) {
        return resolveBaseType(def.innerType);
    }
    if (def.type === 'pipe' && def.in) {
        return resolveBaseType(def.in);
    }
    return def.type ?? '';
};

/**
 * Removes optional/nullable/default wrappers, returning the inner schema,
 * whether the key may be absent, and whether the value may be null. A
 * `z.string().nullable()` field is required, so it reports `optional: false`.
 */
export const unwrapOptionalWrappers = (schema: z.core.$ZodType): { inner: z.core.$ZodType; optional: boolean; nullable: boolean } => {
    let current = schema;
    let optional = false;
    let nullable = false;
    while (true) {
        const def = readDef(current);
        if (def.type === 'optional' || def.type === 'default') optional = true;
        else if (def.type === 'nullable') nullable = true;
        else if (def.type === 'nullish') {
            optional = true;
            nullable = true;
        } else break;
        const next = def.innerType;
        if (!next) break;
        current = next;
    }
    return {
        inner: current,
        optional,
        nullable,
    };
};

/**
 * Returns the dotted path to the first `z.coerce` schema in the tree (`''` if the
 * root itself is coerced), or `undefined` if there is none. Descends fields,
 * elements, wrappers, pipes, and unions; the `WeakSet` guards against `z.lazy`
 * cycles.
 */
export const findCoercedSchemaPath = (schema: z.core.$ZodType, path = '', seen: WeakSet<object> = new WeakSet()): string | undefined => {
    if (seen.has(schema)) return undefined;
    seen.add(schema);
    const def = readDef(schema);
    if (def.coerce === true) return path;
    if (def.shape) {
        for (const [key, field] of Object.entries(def.shape)) {
            const found = findCoercedSchemaPath(field, path ? `${path}.${key}` : key, seen);
            if (found !== undefined) return found;
        }
    }
    const children: Array<z.core.$ZodType | undefined> = [def.innerType, def.element, def.in, def.out, def.valueType];
    for (const child of children) {
        if (!child) continue;
        const found = findCoercedSchemaPath(child, path, seen);
        if (found !== undefined) return found;
    }
    if (Array.isArray(def.options)) {
        for (const option of def.options) {
            const found = findCoercedSchemaPath(option, path, seen);
            if (found !== undefined) return found;
        }
    }
    return undefined;
};

/**
 * Why a schema that holds itself has no type a client can name. `lazy` is
 * `z.lazy`, `unnamed` goes round through a schema that is not a `Kizuna.model`,
 * and `direct` holds its model in a field rather than in a list or a record.
 */
export interface SelfReferenceIssue {
    kind: 'lazy' | 'unnamed' | 'direct';
    /**
     * Dotted path to where it happens, `''` for the root.
     */
    path: string;
}

/**
 * The kinds that hold their values one step removed, so a model inside one can
 * hold itself.
 */
const CONTAINER_TYPES: ReadonlySet<string> = new Set(['array', 'record', 'tuple']);

/**
 * The first reason a schema that holds itself has no type a client can name,
 * or `undefined`. A `Kizuna.model` that holds itself in a list or a record is
 * fine: each generator writes it once and refers to it by its title.
 */
export const findSelfReferenceIssue = (schema: z.core.$ZodType): SelfReferenceIssue | undefined => {
    const inside: Array<{ schema: z.core.$ZodType; container: boolean }> = [];
    const checked = new WeakSet<z.core.$ZodType>();

    const visit = (current: z.core.$ZodType, path: string): SelfReferenceIssue | undefined => {
        // A model copied by `.describe()` or `.meta()` is still the model.
        const identity = readModelSchema(current) ?? current;
        const index = inside.findIndex((entry) => entry.schema === identity);
        if (index !== -1) {
            if (readModelSchema(current) === undefined) return { kind: 'unnamed', path };
            const throughContainer = inside.slice(index + 1).some((entry) => entry.container);
            return throughContainer ? undefined : { kind: 'direct', path };
        }
        if (checked.has(identity)) return undefined;

        const def = readDef(current);
        if (def.type === 'lazy') return { kind: 'lazy', path };

        inside.push({
            schema: identity,
            container: CONTAINER_TYPES.has(def.type ?? ''),
        });
        const children: Array<[z.core.$ZodType, string]> = [];
        for (const [key, field] of Object.entries(def.shape ?? {})) children.push([field, path ? `${path}.${key}` : key]);
        for (const child of [def.innerType, def.element, def.in, def.out, def.valueType, def.rest, def.left, def.right]) {
            if (child) children.push([child, path]);
        }
        for (const option of [...(def.options ?? []), ...(def.items ?? [])]) children.push([option, path]);

        for (const [child, childPath] of children) {
            const issue = visit(child, childPath);
            if (issue) return issue;
        }
        inside.pop();
        checked.add(identity);
        return undefined;
    };

    return visit(schema, '');
};

export interface DiscriminatedUnion {
    discriminator: string;
    options: z.core.$ZodType[];
}

/**
 * Reads the discriminator and variants of a discriminated-union schema, or
 * undefined for any other schema.
 */
export const readDiscriminatedUnion = (schema: z.core.$ZodType): DiscriminatedUnion | undefined => {
    const def = readDef(schema);
    if (def.type !== 'union' || typeof def.discriminator !== 'string' || !Array.isArray(def.options)) return undefined;
    return {
        discriminator: def.discriminator,
        options: def.options,
    };
};

/**
 * True for `z.discriminatedUnion()` schemas.
 */
export const isDiscriminatedUnionSchema = (schema: z.core.$ZodType): boolean => readDiscriminatedUnion(schema) !== undefined;

/**
 * Returns the literal value of `propertyName` on a discriminated-union variant,
 * or undefined when it is absent or not a single literal.
 */
export const readDiscriminatorLiteral = (variant: z.core.$ZodType, propertyName: string): string | number | undefined => {
    const field = readObjectShape(variant)?.[propertyName];
    if (!field) return undefined;
    const values = readDef(field).values;
    if (Array.isArray(values) && values.length === 1) {
        const value = values[0];
        if (typeof value === 'string' || typeof value === 'number') return value;
    }
    return undefined;
};

/**
 * Returns the literal value of `propertyName` on a discriminated-union variant,
 * or undefined when it is absent, not a single literal, or not a string.
 */
export const readDiscriminatorStringLiteral = (variant: z.core.$ZodType, propertyName: string): string | undefined => {
    const literal = readDiscriminatorLiteral(variant, propertyName);
    return typeof literal === 'string' ? literal : undefined;
};

/**
 * A `File` instance used to probe schemas, or null when `File` is unavailable.
 */
export const FILE_PROBE: unknown = typeof File !== 'undefined' ? new File([''], 'probe') : null;

/**
 * True for `z.instanceof(File)`-style custom schemas. Probes with a real File
 * and a string so other `custom` schemas are not matched.
 */
export const isFileSchema = (schema: z.core.$ZodType): boolean => {
    if (FILE_PROBE === null) return false;
    if (readDefType(schema) !== 'custom') return false;
    return z.core.safeParse(schema, FILE_PROBE).success && !z.core.safeParse(schema, 'not-a-file').success;
};

/**
 * A `Uint8Array` instance used to probe schemas.
 */
export const BINARY_PROBE: Uint8Array = new Uint8Array();

/**
 * True for `z.instanceof(Uint8Array)`-style custom schemas (the `BinarySchema`
 * helper). Probes with a real `Uint8Array` and a string so other `custom`
 * schemas, including `z.instanceof(File)`, are not matched.
 */
export const isBinarySchema = (schema: z.core.$ZodType): boolean => {
    if (readDefType(schema) !== 'custom') return false;
    if (isFileSchema(schema)) return false;
    return z.core.safeParse(schema, BINARY_PROBE).success && !z.core.safeParse(schema, 'not-a-uint8array').success;
};

/**
 * Returns a schema's metadata (set via `.meta()`), or undefined.
 */
export const readMeta = (schema: z.core.$ZodType): Record<string, unknown> | undefined =>
    z.core.globalRegistry.get(schema) as Record<string, unknown> | undefined;

// Shared through the symbol registry, so a model one copy of kizuna marks is a model to another.
const MODEL: unique symbol = Symbol.for('kizuna.model') as symbol as typeof MODEL;

/**
 * Marks a schema as a `Kizuna.model` model.
 */
export const markModelSchema = (schema: z.core.$ZodType): void => {
    (schema as z.core.$ZodType & Record<typeof MODEL, true>)[MODEL] = true;
};

/**
 * Returns the `Kizuna.model` a schema is, or was copied from by `.describe()` or `.meta()`.
 */
export const readModelSchema = (schema: z.core.$ZodType): z.core.$ZodType | undefined => {
    let current: z.core.$ZodType | undefined = schema;
    while (current !== undefined) {
        if (Object.hasOwn(current, MODEL)) return current;
        const parent: z.core.$ZodType | undefined = current._zod.parent;
        if (parent === undefined || parent._zod.def !== current._zod.def) return undefined;
        current = parent;
    }
    return undefined;
};

const isSchema = (value: unknown): value is z.core.$ZodType =>
    typeof value === 'object' && value !== null && '_zod' in value && typeof (value as z.core.$ZodType)._zod?.def?.type === 'string';

/**
 * Every `Kizuna.model` reachable from a value, found by walking its schemas and
 * whatever plain objects and lists hold them.
 */
export const findModels = (value: unknown): Set<z.core.$ZodType> => {
    const found = new Set<z.core.$ZodType>();
    const seen = new Set<unknown>();
    const visit = (current: unknown): void => {
        if (typeof current !== 'object' || current === null || seen.has(current)) return;
        seen.add(current);
        if (isSchema(current)) {
            const model = readModelSchema(current);
            if (model !== undefined) found.add(model);
            const def = current._zod.def as unknown as Record<string, unknown>;
            for (const [key, child] of Object.entries(def)) {
                if (key === 'checks') continue;
                visit(key === 'getter' && typeof child === 'function' ? (child as () => unknown)() : child);
            }
            return;
        }
        for (const child of Array.isArray(current) ? current : Object.values(current)) visit(child);
    };
    visit(value);
    return found;
};

/**
 * Returns a `Kizuna.model` schema's `id` metadata, or undefined.
 */
export const readMetaId = (schema: z.core.$ZodType): string | undefined => {
    const model = readModelSchema(schema);
    if (model === undefined) return undefined;
    const id = readMeta(model)?.id;
    return typeof id === 'string' ? id : undefined;
};

/**
 * Reads a schema's `deprecated` metadata, with its message when one was set.
 * Returns undefined when the schema is not deprecated. Looks through optional
 * wrappers, so `z.string().meta({ deprecated: ... }).optional()` still reads as
 * deprecated.
 */
export const readDeprecation = (schema: z.core.$ZodType): { message: string | undefined } | undefined => {
    for (const candidate of [schema, unwrapOptionalWrappers(schema).inner]) {
        const deprecated = readMeta(candidate)?.deprecated;
        if (deprecated === true) {
            return {
                message: undefined,
            };
        }
        if (typeof deprecated === 'string') {
            return {
                message: deprecated || undefined,
            };
        }
    }
    return undefined;
};

/**
 * Reads the example values a schema declares, `example` first and then
 * `examples`, both of which take one value or a list. Looks through optional
 * wrappers, so `z.string().meta({ example: 'usr_123' }).optional()` still reads
 * as having one.
 */
export const readMetaExamples = (schema: z.core.$ZodType): readonly unknown[] => {
    for (const candidate of [schema, unwrapOptionalWrappers(schema).inner]) {
        const meta = readMeta(candidate);
        if (meta === undefined) continue;
        const asList = (value: unknown): readonly unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
        const examples = [...asList(meta['example']), ...asList(meta['examples'])];
        if (examples.length > 0) return examples;
    }
    return [];
};

/**
 * Returns a schema's `description` metadata, or undefined.
 */
export const readMetaDescription = (schema: z.core.$ZodType): string | undefined => {
    const description = readMeta(schema)?.description;
    return typeof description === 'string' ? description : undefined;
};

/**
 * Returns a schema's `brand` metadata, set by `Kizuna.brand`, or undefined.
 */
/**
 * Whether an enum or union is extensible, so clients take members they don't know. Set by
 * `Kizuna.model({ extensible: true })`, or on the schema itself with `.meta({ extensible: true })`.
 */
export const readMetaExtensible = (schema: z.core.$ZodType): boolean => {
    const model = readModelSchema(schema);
    return readMeta(schema)?.extensible === true || (model !== undefined && readMeta(model)?.extensible === true);
};

export const readMetaBrand = (schema: z.core.$ZodType): string | undefined => {
    const brand = readMeta(schema)?.brand;
    return typeof brand === 'string' ? brand : undefined;
};

/**
 * The `Kizuna.model` schemas in the global registry, keyed by their `id`.
 */
export const globalRegistrySchemas = (): Map<string, z.core.$ZodType> => {
    const idMap = (z.core.globalRegistry as unknown as { _idmap: Map<string, z.core.$ZodType> })._idmap;
    return new Map(Array.from(idMap).filter(([, schema]) => Object.hasOwn(schema, MODEL)));
};
