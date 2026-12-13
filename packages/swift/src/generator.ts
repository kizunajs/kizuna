import type { z } from 'zod';
import {
    walkApi,
    type GeneratorWalk,
    isVoidSchema,
    isObjectSchema,
    isDiscriminatedUnionSchema,
    parsePath,
    resolveResponseBody,
    resolveResponseHeaders,
    resolveResponseContentType,
    isJsonMediaType,
    isJsonQueryField,
    validatesRequest,
    isBinarySchema,
    readMetaId,
    readObjectShape,
    toPascalCase,
    toCamelCase,
    uniqueNames,
    shortTypeName,
    isHintPrefix,
    localTypeName,
    statusToCamelCase,
    isSuccessStatus,
    mergeHeaderFields,
    isStringHeader,
    type RouteDefinition,
    isStreamResponse,
    isNamedStream,
    streamMode,
    routeStreams,
    soleStreamResponse,
} from 'kizunajs/generator';
import type { ApiDefinition, ResponseDefinition } from 'kizunajs';
import { SwiftWriter, stringLiteral } from './emit.js';
import {
    TypeRegistry,
    mapType,
    collectObjectFields,
    hasDefault,
    objectFieldCount,
    objectShapeKeys,
    type SwiftBrand,
    type SwiftField,
    type SwiftType,
} from './zod-to-swift.js';

export interface SwiftConfig {
    namespaceName: string;
    /**
     * Convert wire field names to camelCase properties, mapping the wire name
     * back via `CodingKeys`. When off, names are kept verbatim so the generated
     * types mirror the wire shape.
     *
     * @default false
     */
    camelCaseProperties?: boolean;
    /**
     * Give each `z.enum` and discriminated union a `case unknown(String)`, so a
     * value this client doesn't know decodes instead of throwing.
     *
     * An unknown union value can't be sent.
     *
     * @default false
     */
    unknownEnumCase?: boolean;
}

interface BodyDescriptor {
    kind: 'json-flat' | 'json-struct' | 'multipart' | 'urlencoded' | 'union' | 'json-empty';
    structName?: string;
    flattened: SwiftField[];
    formFields: Array<{ name: string; wireName: string; isFile: boolean }>;
}

interface RouteMethod {
    name: string;
    operationName: string;
    summary?: string;
    description?: string;
    deprecated: boolean;
    deprecationMessage?: string;
    pathParams: string[];
    declaredPathParams: SwiftField[];
    pathTemplate: string;
    method: string;
    body?: BodyDescriptor;
    query: SwiftField[];
    headers: SwiftField[];
    resultHeaderFields: SwiftField[];
    resultWrapperName?: string;
    successResponses: Array<{
        status: number;
        type: string;
        responseHeaders: SwiftField[];
        isRaw: boolean;
        isBinary: boolean;
    }>;
    successReturnType: string;
    successSumEnumName?: string;
    failureEnumName: string;
    errorCases: Array<{
        caseName: string;
        status: number;
        type: string;
        isRaw: boolean;
        isBinary: boolean;
    }>;
    stream?: StreamDescriptor;
}

interface StreamDescriptor {
    status: number;
    mode: 'events' | 'text' | 'binary';
    // `unknownCase` when the event's union takes variants this client doesn't know, so its shared fields may be missing.
    events?: Array<{ name: string; caseName: string; type: string; unknownCase: boolean }>;
    messageType?: string;
}

interface RouteGroup {
    groupKey: string;
    structName: string;
    propertyName: string;
    methods: RouteMethod[];
}

interface RoutesPartition {
    flatMethods: RouteMethod[];
    groups: RouteGroup[];
}

interface EmitContext {
    namespaceName: string;
    clientName: string;
    operationTypeMap: Map<string, string>;
    fileLevelTypeNames: Set<string>;
    // Types owned by a struct (by name-prefix convention), nested inside that struct.
    // resolveType returns API.OwningStruct.ShortName for these.
    ownedTypeMap: Map<string, string>; // typeName → owningStructName
    // Lets the tuple-based call surface recurse into nested object / union payload fields.
    registry: TypeRegistry;
    // Header fields from the api's request context declarations; empty when none.
    requestContextFields: SwiftField[];
}

const responseHeaderFieldsOf = (response: ResponseDefinition, registry: TypeRegistry, hint: string): SwiftField[] => {
    const headersSchema = resolveResponseHeaders(response);
    if (!headersSchema) return [];
    const shape = readObjectShape(headersSchema) ?? {};
    return collectObjectFields(headersSchema, registry, hint).map((field) => ({
        ...field,
        isString: isStringHeader(shape[field.wireName]!),
    }));
};

const buildRouteMethod = (
    routeKey: string,
    route: RouteDefinition,
    registry: TypeRegistry,
    deprecated: boolean,
    deprecationMessage: string | undefined,
    methodNameOverride?: string
): RouteMethod => {
    const fullJoinedName = routeKey.includes('.')
        ? routeKey
              .split('.')
              .map((segment, index) => (index === 0 ? segment : toPascalCase(segment)))
              .join('')
        : routeKey;
    const methodName = methodNameOverride ?? fullJoinedName;
    const baseHint = toPascalCase(fullJoinedName);
    const pathParams = parsePath(route.path).paramNames;

    const declaredPathParams: SwiftField[] = route.pathParams
        ? collectObjectFields(route.pathParams as z.ZodType, registry, `${baseHint}Params`)
        : [];

    const queryShape = route.query ? (readObjectShape(route.query as z.ZodType) ?? {}) : {};
    const queryFields: SwiftField[] = route.query
        ? collectObjectFields(route.query as z.ZodType, registry, `${baseHint}Query`).map((field) => ({
              ...field,
              json: isJsonQueryField(queryShape[field.wireName]!),
          }))
        : [];

    const headerFields: SwiftField[] = route.headers ? collectObjectFields(route.headers as z.ZodType, registry, `${baseHint}Headers`) : [];

    let bodyDescriptor: BodyDescriptor | undefined;
    if (route.body && !isVoidSchema(route.body)) {
        const bodyHint = readMetaId(route.body as never) ?? `${baseHint}Input`;
        const isForm = route.contentType === 'multipart/form-data' || route.contentType === 'application/x-www-form-urlencoded';
        const isUnion = isDiscriminatedUnionSchema(route.body as z.ZodType);

        if (isUnion) {
            const result = mapType(route.body as z.ZodType, registry, bodyHint);
            bodyDescriptor = {
                kind: 'union',
                structName: result.expression,
                flattened: [],
                formFields: [],
            };
        } else if (isForm) {
            // Always emit the struct for type clarity, but call sites use flat params (file fields → MultipartFile)
            mapType(route.body as z.ZodType, registry, bodyHint);
            const flattened = collectObjectFields(route.body as z.ZodType, registry, bodyHint);
            const formFields = objectShapeKeys(route.body as z.ZodType, registry.camelCaseProperties);
            bodyDescriptor = {
                kind: route.contentType === 'multipart/form-data' ? 'multipart' : 'urlencoded',
                flattened,
                formFields,
            };
        } else {
            const isObject = isObjectSchema(route.body as z.ZodType);
            const fieldCount = isObject ? objectFieldCount(route.body as z.ZodType) : 0;

            if (isObject && fieldCount === 0) {
                bodyDescriptor = {
                    kind: 'json-empty',
                    flattened: [],
                    formFields: [],
                };
            } else {
                const result = mapType(route.body as z.ZodType, registry, bodyHint);
                const structName = result.expression;

                if (!isObject) {
                    // Non-object JSON body (top-level array, primitive, record): passed as a single
                    // typed `body:` value.
                    bodyDescriptor = {
                        kind: 'json-struct',
                        structName,
                        flattened: [],
                        formFields: [],
                    };
                } else {
                    // Object body of any field count: exposed as a labeled tuple, rebuilt into the
                    // Codable Input internally. Tuples handle any arity, so there is no flatten cap.
                    const flattened = collectObjectFields(route.body as z.ZodType, registry, bodyHint);
                    bodyDescriptor = {
                        kind: 'json-flat',
                        structName,
                        flattened,
                        formFields: [],
                    };
                }
            }
        }
    }

    const successResponses: RouteMethod['successResponses'] = [];
    const errorCases: RouteMethod['errorCases'] = [];

    let stream: StreamDescriptor | undefined;
    for (const [statusKey, responseValue] of Object.entries(route.responses)) {
        const status = Number(statusKey);
        const responseHint = `${baseHint}Response${status === 200 ? '' : status}`;
        if (isStreamResponse(responseValue)) {
            const mode = streamMode(responseValue);
            if (mode === 'events' && isNamedStream(responseValue.stream)) {
                const eventCaseNames = enumCaseNames(Object.keys(responseValue.stream));
                stream = {
                    status,
                    mode,
                    events: Object.entries(responseValue.stream).map(([name, schema], index) => {
                        const type = mapType(schema, registry, `${baseHint}${toPascalCase(name)}`).expression;
                        const found = registry.get(type);
                        return {
                            name,
                            caseName: eventCaseNames[index]!,
                            type,
                            unknownCase: found?.kind === 'discriminated-enum' && found.unknownCase,
                        };
                    }),
                };
            } else if (mode === 'events') {
                stream = {
                    status,
                    mode,
                    messageType: mapType(responseValue.stream as z.ZodType, registry, `${baseHint}Message`).expression,
                };
            } else {
                stream = {
                    status,
                    mode,
                };
            }
            successResponses.push({
                status,
                type: stream.messageType ?? 'Event',
                responseHeaders: responseHeaderFieldsOf(responseValue, registry, `${baseHint}ResponseHeaders`),
                isRaw: false,
                isBinary: false,
            });
            continue;
        }
        const bodySchema = resolveResponseBody(responseValue)!;
        const responseContentType = resolveResponseContentType(responseValue);
        const isBinary = isBinarySchema(bodySchema as z.core.$ZodType);
        const isRaw = isBinary || (responseContentType !== undefined && !isJsonMediaType(responseContentType));
        const result = mapType(bodySchema as z.ZodType, registry, responseHint);
        const typeExpression = result.expression;
        if (isSuccessStatus(status)) {
            successResponses.push({
                status,
                type: typeExpression,
                responseHeaders: responseHeaderFieldsOf(responseValue, registry, `${baseHint}ResponseHeaders`),
                isRaw,
                isBinary,
            });
        } else {
            errorCases.push({
                caseName: statusToCamelCase(status),
                status,
                type: typeExpression,
                isRaw,
                isBinary,
            });
        }
    }
    if (validatesRequest(route)) {
        const has400 = errorCases.some((c) => c.status === 400);
        errorCases.push({
            caseName: has400 ? 'validationError' : statusToCamelCase(400),
            status: 400,
            type: 'ValidationError',
            isRaw: false,
            isBinary: false,
        });
    }

    successResponses.sort((left, right) => left.status - right.status);

    const resultHeaderFields: SwiftField[] = mergeHeaderFields(successResponses.map((entry) => entry.responseHeaders));

    let successReturnType = 'Void';
    let successSumEnumName: string | undefined;
    if (route.method !== 'HEAD') {
        const onlySuccess = successResponses[0];
        if (successResponses.length === 1 && onlySuccess) {
            successReturnType = onlySuccess.type;
        } else if (successResponses.length > 1) {
            successSumEnumName = 'Success';
            successReturnType = successSumEnumName;
        }
    }

    const resultWrapperName = successReturnType !== 'Void' ? 'Result' : undefined;

    return {
        name: methodName,
        operationName: baseHint,
        summary: route.summary,
        description: route.description,
        deprecated,
        deprecationMessage,
        pathParams,
        declaredPathParams,
        pathTemplate: route.path,
        method: route.method,
        body: bodyDescriptor,
        query: queryFields,
        headers: headerFields,
        resultHeaderFields,
        resultWrapperName,
        successResponses,
        successReturnType,
        successSumEnumName,
        failureEnumName: 'Failure',
        errorCases,
        stream,
    };
};

const swiftRoutesWalk = (options: SwiftConfig & { registry: TypeRegistry }): GeneratorWalk<RoutesPartition> => {
    const flatMethods: RouteMethod[] = [];
    const groupMap = new Map<string, RouteMethod[]>();

    return {
        processRoute({ routeKey, route, deprecated, deprecationMessage }) {
            if (routeStreams(route) && soleStreamResponse(route) === undefined) {
                console.warn(`[kizuna/swift] Skipping route "${routeKey}": a streamed status beside another 2xx status is not generated.`);
                return;
            }
            const dotIndex = routeKey.indexOf('.');
            if (dotIndex !== -1) {
                const groupKey = routeKey.slice(0, dotIndex);
                const remainder = routeKey.slice(dotIndex + 1);
                const leafName = remainder
                    .split('.')
                    .map((segment: string, index: number) => (index === 0 ? segment : toPascalCase(segment)))
                    .join('');
                const methods = groupMap.get(groupKey) ?? [];
                if (methods.length === 0) groupMap.set(groupKey, methods);
                methods.push(buildRouteMethod(routeKey, route, options.registry, deprecated, deprecationMessage, leafName));
            } else {
                flatMethods.push(buildRouteMethod(routeKey, route, options.registry, deprecated, deprecationMessage));
            }
        },

        finalize(): RoutesPartition {
            const groups: RouteGroup[] = [];
            for (const [groupKey, methods] of groupMap) {
                groups.push({
                    groupKey,
                    structName: `${options.namespaceName}${toPascalCase(groupKey)}Client`,
                    propertyName: groupKey,
                    methods,
                });
            }
            return { flatMethods, groups };
        },
    };
};

const SWIFT_KEYWORDS = new Set([
    'associatedtype',
    'class',
    'deinit',
    'enum',
    'extension',
    'fileprivate',
    'func',
    'import',
    'init',
    'inout',
    'internal',
    'let',
    'open',
    'operator',
    'private',
    'protocol',
    'public',
    'rethrows',
    'static',
    'struct',
    'subscript',
    'typealias',
    'var',
    'break',
    'case',
    'continue',
    'default',
    'defer',
    'do',
    'else',
    'fallthrough',
    'for',
    'guard',
    'if',
    'in',
    'repeat',
    'return',
    'switch',
    'where',
    'while',
    'as',
    'catch',
    'false',
    'is',
    'nil',
    'super',
    'self',
    'Self',
    'throw',
    'throws',
    'true',
    'try',
    'Type',
    'Protocol',
    'description',
]);

const escapeKeyword = (name: string): string => {
    return SWIFT_KEYWORDS.has(name) ? `\`${name}\`` : name;
};

const isValidSwiftIdentifier = (value: string): boolean => {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
};

/**
 * Rewrite an enum value into a valid Swift case name, preserving the original
 * as the rawValue. Already-valid identifiers (e.g. `snake_case`) are kept
 * verbatim; others are camelCased, with a `_` prefix when they start with a
 * digit. Falls back to `_` when nothing identifier-safe remains.
 */
const sanitizeEnumCaseName = (value: string): string => {
    if (isValidSwiftIdentifier(value)) return value;
    const camel = toCamelCase(value);
    if (!camel) return '_';
    return /^[0-9]/.test(camel) ? `_${camel}` : camel;
};

/**
 * Case names for a whole enum, so `name` and `-name` become `name` and `_name`
 * where each alone would be written `name`.
 */
const enumCaseNames = (values: readonly string[]): string[] => uniqueNames(values.map(sanitizeEnumCaseName));

const defaultArgument = (field: SwiftField): string => {
    if (!hasDefault(field)) return '';
    return ' = nil';
};

const optionalize = (type: string, optional: boolean): string => {
    if (!optional) return type;
    return type.endsWith('?') ? type : `${type}?`;
};

// Emits the group-named factory (`.params(...)`, `.query(...)`) mirroring the memberwise init; optional
// fields default to `nil`. `fields` carry resolved Swift types; `buildExpression` produces the returned
// value (default `.init(args)`).
const emitNamedFactory = (
    writer: SwiftWriter,
    factoryName: string,
    fields: SwiftField[],
    buildExpression?: (args: string) => string
): void => {
    const build = buildExpression ?? ((args: string) => `.init(${args})`);
    if (fields.length === 0) {
        writer.block(`public static func ${escapeKeyword(factoryName)}() -> Self`, () => {
            writer.line(build(''));
        });
        return;
    }
    const params = fields.map((field) => {
        const typeExpression = optionalize(field.type, field.optional);
        const defaultPart = defaultArgument(field);
        return `${escapeKeyword(field.name)}: ${typeExpression}${defaultPart}`;
    });
    const args = fields.map((field) => `${field.name}: ${escapeKeyword(field.name)}`).join(', ');
    if (params.length === 1) {
        writer.block(`public static func ${escapeKeyword(factoryName)}(${params[0]}) -> Self`, () => {
            writer.line(build(args));
        });
        return;
    }
    writer.line(`public static func ${escapeKeyword(factoryName)}(`);
    for (let index = 0; index < params.length; index += 1) {
        writer.line(`    ${params[index]}${index === params.length - 1 ? '' : ','}`);
    }
    writer.block(') -> Self', () => {
        writer.line(build(args));
    });
};

const emitMemberwiseInit = (
    writer: SwiftWriter,
    fields: SwiftField[],
    assignmentTarget: (field: SwiftField) => string = (field) => escapeKeyword(field.name)
): void => {
    if (fields.length === 0) {
        writer.line('public init() {}');
        return;
    }
    const params = fields.map((field) => {
        const typeExpression = optionalize(field.type, field.optional);
        const defaultPart = defaultArgument(field);
        return `${escapeKeyword(field.name)}: ${typeExpression}${defaultPart}`;
    });
    if (params.length === 1) {
        writer.block(`public init(${params[0]})`, () => {
            for (const field of fields) {
                writer.line(`self.${assignmentTarget(field)} = ${escapeKeyword(field.name)}`);
            }
        });
        return;
    }
    writer.line('public init(');
    for (let index = 0; index < params.length; index += 1) {
        const suffix = index === params.length - 1 ? '' : ',';
        writer.line(`    ${params[index]}${suffix}`);
    }
    writer.block(')', () => {
        for (const field of fields) {
            writer.line(`self.${assignmentTarget(field)} = ${escapeKeyword(field.name)}`);
        }
    });
};

// Swift has no way to suppress deprecation warnings, so deprecated fields are emitted as
// computed properties over private storage. Generated code only touches the storage.
const deprecatedStorageName = (field: SwiftField, siblings: SwiftField[]): string => {
    const takenNames = new Set(siblings.map((sibling) => sibling.name));
    let storageName = `_${field.name}`;
    while (takenNames.has(storageName)) {
        storageName = `_${storageName}`;
    }
    return storageName;
};

// `unknown`, or `_unknown` etc. when a wire value already claims that name.
const unknownCaseName = (caseNames: string[]): string => {
    const taken = new Set(caseNames);
    let candidate = 'unknown';
    while (taken.has(candidate)) {
        candidate = `_${candidate}`;
    }
    return candidate;
};

const emitStringEnum = (writer: SwiftWriter, name: string, cases: string[], unknownCase: boolean): void => {
    const caseNames = enumCaseNames(cases);
    if (!unknownCase) {
        writer.block(`public enum ${name}: String, Codable, Sendable`, () => {
            for (let index = 0; index < cases.length; index += 1) {
                writer.line(`case ${escapeKeyword(caseNames[index]!)} = ${stringLiteral(cases[index]!)}`);
            }
        });
        return;
    }
    const unknown = unknownCaseName(caseNames);
    writer.block(`public enum ${name}: RawRepresentable, Codable, Sendable, Hashable`, () => {
        for (const caseName of caseNames) {
            writer.line(`case ${escapeKeyword(caseName)}`);
        }
        writer.line(`case ${escapeKeyword(unknown)}(String)`);
        writer.blank();
        writer.block('public init(rawValue: String)', () => {
            writer.line('switch rawValue {');
            for (let index = 0; index < cases.length; index += 1) {
                writer.line(`case ${stringLiteral(cases[index]!)}: self = .${escapeKeyword(caseNames[index]!)}`);
            }
            writer.line(`default: self = .${escapeKeyword(unknown)}(rawValue)`);
            writer.line('}');
        });
        writer.blank();
        writer.block('public var rawValue: String', () => {
            writer.line('switch self {');
            for (let index = 0; index < cases.length; index += 1) {
                writer.line(`case .${escapeKeyword(caseNames[index]!)}: return ${stringLiteral(cases[index]!)}`);
            }
            writer.line(`case let .${escapeKeyword(unknown)}(value): return value`);
            writer.line('}');
        });
        writer.blank();
        writer.block('public init(from decoder: Decoder) throws', () => {
            writer.line('let container = try decoder.singleValueContainer()');
            writer.line('self.init(rawValue: try container.decode(String.self))');
        });
        writer.blank();
        writer.block('public func encode(to encoder: Encoder) throws', () => {
            writer.line('var container = encoder.singleValueContainer()');
            writer.line('try container.encode(rawValue)');
        });
    });
};

const ownedTypePath = (typeName: string, ownedTypeMap: Map<string, string>): string => {
    const owningStruct = ownedTypeMap.get(typeName);
    if (owningStruct === undefined) return typeName;
    return `${ownedTypePath(owningStruct, ownedTypeMap)}.${shortTypeName(typeName, owningStruct)}`;
};

// Inside `enclosingName`, a type it owns is already in scope: `Logout.Reason`, not
// `API.UserSessionEvent.Logout.Reason`. Undefined when the type is owned by something else.
const relativeOwnedPath = (typeName: string, ownedTypeMap: Map<string, string>, enclosingName: string): string | undefined => {
    const path = ownedTypePath(typeName, ownedTypeMap);
    const prefix = `${enclosingName}.`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
};

const CLIENT_TYPE_NAMES: ReadonlySet<string> = new Set(['AnyCodable', 'MultipartFile', 'ValidationError', 'ValidationIssue']);

const modelFieldTypeOf = (typeName: string, modelPath: string, context: EmitContext): string => {
    if (typeName.endsWith('?')) return `${modelFieldTypeOf(typeName.slice(0, -1), modelPath, context)}?`;
    if (typeName.startsWith('[') && typeName.endsWith(']')) {
        const inner = typeName.slice(1, -1);
        const separator = dictionarySeparator(inner);
        if (separator === -1) return `[${modelFieldTypeOf(inner, modelPath, context)}]`;
        const key = modelFieldTypeOf(inner.slice(0, separator).trim(), modelPath, context);
        const value = modelFieldTypeOf(inner.slice(separator + 1).trim(), modelPath, context);
        return `[${key}: ${value}]`;
    }
    const relative = relativeOwnedPath(typeName, context.ownedTypeMap, modelPath);
    if (relative !== undefined) return relative;
    const declaredElsewhere =
        CLIENT_TYPE_NAMES.has(typeName) || context.ownedTypeMap.has(typeName) || context.operationTypeMap.has(typeName);
    return declaredElsewhere ? resolveType(typeName, undefined, context) : typeName;
};

const qualifyModelFields = (type: SwiftType, context: EmitContext): SwiftType => {
    if (type.kind !== 'struct') return type;
    const modelPath = ownedTypePath(type.name, context.ownedTypeMap);
    return {
        ...type,
        fields: type.fields.map((field) => ({
            ...field,
            type: modelFieldTypeOf(field.type, modelPath, context),
        })),
    };
};

const qualifyOwnedVariants = (
    type: Extract<SwiftType, { kind: 'discriminated-enum' }>,
    ownedTypeMap: Map<string, string>,
    enclosingName: string
): Extract<SwiftType, { kind: 'discriminated-enum' }> => ({
    ...type,
    variants: type.variants.map((variant) => ({
        ...variant,
        payloadType:
            relativeOwnedPath(variant.payloadType, ownedTypeMap, enclosingName) ?? ownedTypePath(variant.payloadType, ownedTypeMap),
    })),
});

const emitTypes = (
    writer: SwiftWriter,
    types: SwiftType[],
    context: EmitContext,
    ownedTypeMap: Map<string, string> = new Map(),
    ownedTypeLookup: Map<string, SwiftType> = new Map()
): void => {
    for (const type of types) {
        writer.blank();
        writer.docComment(type.description);
        if (type.kind === 'struct') {
            emitStruct(writer, type, context, ownedTypeMap, ownedTypeLookup);
        } else if (type.kind === 'enum') {
            emitStringEnum(writer, type.name, type.cases, type.unknownCase);
        } else {
            emitDiscriminatedEnum(
                writer,
                qualifyOwnedVariants(type, ownedTypeMap, type.name),
                context,
                type.name,
                ownedTypeMap,
                ownedTypeLookup
            );
        }
    }
};

const emitOwnedTypes = (
    writer: SwiftWriter,
    ownerName: string,
    context: EmitContext,
    ownedTypeMap: Map<string, string>,
    ownedTypeLookup: Map<string, SwiftType>
): void => {
    for (const [ownedName, owningType] of ownedTypeMap) {
        if (owningType !== ownerName) continue;
        const ownedType = ownedTypeLookup.get(ownedName);
        if (!ownedType) continue;
        const shortName = shortTypeName(ownedName, ownerName);
        if (ownedType.kind === 'enum') {
            writer.blank();
            writer.docComment(ownedType.description);
            emitStringEnum(writer, shortName, ownedType.cases, ownedType.unknownCase);
        } else if (ownedType.kind === 'struct') {
            emitStruct(writer, { ...ownedType, name: shortName }, context, ownedTypeMap, ownedTypeLookup, ownedName);
        } else if (ownedType.kind === 'discriminated-enum') {
            emitDiscriminatedEnum(
                writer,
                qualifyOwnedVariants({ ...ownedType, name: shortName }, ownedTypeMap, ownedName),
                context,
                ownedName,
                ownedTypeMap,
                ownedTypeLookup
            );
        }
    }
};

const HASHABLE_ID_TYPES: ReadonlySet<string> = new Set(['String', 'Int', 'Int64', 'Double', 'Bool', 'Date']);

/**
 * Whether a struct's `id` makes it `Identifiable`: required, never null and hashable.
 */
const hasStableId = (fields: readonly SwiftField[], context: EmitContext): boolean => {
    const id = fields.find((field) => field.name === 'id');
    if (id === undefined || id.optional || id.requiredNullable === true) return false;
    const type = id.type.startsWith(`${context.namespaceName}.`) ? id.type.slice(context.namespaceName.length + 1) : id.type;
    return HASHABLE_ID_TYPES.has(type) || context.registry.allBrands().some((brand) => brand.name === type);
};

const emitStruct = (
    writer: SwiftWriter,
    type: Extract<SwiftType, { kind: 'struct' }>,
    context: EmitContext,
    ownedTypeMap: Map<string, string>,
    ownedTypeLookup: Map<string, SwiftType>,
    registryName?: string
): void => {
    const lookupName = registryName ?? type.name;
    const hasFile = type.fields.some((field) => field.isFile);
    const conformances = [
        ...(hasFile ? [] : ['Codable']),
        'Sendable',
        'Equatable',
        ...(hasStableId(type.fields, context) ? ['Identifiable'] : []),
    ].join(', ');

    const needsEncode = !hasFile && type.fields.some((field) => field.requiredNullable === true);
    const needsCodingKeys =
        needsEncode ||
        (!hasFile &&
            type.fields.some((field) => field.name !== field.wireName || SWIFT_KEYWORDS.has(field.name) || field.deprecated === true));
    const storageName = (field: SwiftField): string =>
        field.deprecated ? deprecatedStorageName(field, type.fields) : escapeKeyword(field.name);
    writer.block(`public struct ${type.name}: ${conformances}`, () => {
        emitOwnedTypes(writer, lookupName, context, ownedTypeMap, ownedTypeLookup);
        for (const field of type.fields) {
            const fieldType = optionalize(field.type, field.optional);
            if (field.deprecated) {
                writer.line(`private let ${deprecatedStorageName(field, type.fields)}: ${fieldType}`);
                writer.docComment(field.description);
                writer.line(deprecatedAttribute(field.deprecationMessage));
                writer.line(`public var ${escapeKeyword(field.name)}: ${fieldType} { ${deprecatedStorageName(field, type.fields)} }`);
            } else {
                writer.docComment(field.description);
                writer.line(`public let ${escapeKeyword(field.name)}: ${fieldType}`);
            }
        }
        if (needsCodingKeys) {
            writer.blank();
            writer.block('private enum CodingKeys: String, CodingKey', () => {
                for (const field of type.fields) {
                    if (field.deprecated) {
                        writer.line(`case ${deprecatedStorageName(field, type.fields)} = ${stringLiteral(field.wireName)}`);
                    } else if (field.name === field.wireName) {
                        writer.line(`case ${escapeKeyword(field.name)}`);
                    } else {
                        writer.line(`case ${escapeKeyword(field.name)} = ${stringLiteral(field.wireName)}`);
                    }
                }
            });
        }
        if (needsEncode) {
            writer.blank();
            writer.block('public func encode(to encoder: Encoder) throws', () => {
                writer.line('var container = encoder.container(keyedBy: CodingKeys.self)');
                for (const field of type.fields) {
                    const encodeCall = field.optional && field.requiredNullable !== true ? 'encodeIfPresent' : 'encode';
                    writer.line(`try container.${encodeCall}(${storageName(field)}, forKey: .${storageName(field)})`);
                }
            });
        }
        writer.blank();
        emitMemberwiseInit(writer, type.fields, storageName);
        if (!hasFile && hasOnlyOptionalFields(type.fields)) emitFieldFactories(writer, type.fields);
    });
};

const hasOnlyOptionalFields = (fields: SwiftField[]): boolean =>
    fields.length > 0 && fields.every((field) => field.optional && field.requiredNullable !== true);

/**
 * A model whose fields are all optional gets one factory per field. A leading dot then reaches it wherever the type is
 * known: `.or([.name(.contains("ada"))])`.
 */
const emitFieldFactories = (writer: SwiftWriter, fields: SwiftField[]): void => {
    for (const field of fields) {
        const name = escapeKeyword(field.name);
        const type = field.type.endsWith('?') ? field.type.slice(0, -1) : field.type;
        writer.blank();
        writer.block(`public static func ${name}(_ ${name}: ${type}) -> Self`, () => {
            writer.line(`.init(${field.name}: ${name})`);
        });
    }
};

/**
 * A brand as a struct around its value, encoded as the bare value.
 */
const emitBrand = (writer: SwiftWriter, brand: SwiftBrand): void => {
    writer.block(`public struct ${brand.name}: RawRepresentable, Codable, Hashable, Sendable`, () => {
        writer.line(`public let rawValue: ${brand.rawType}`);
        writer.blank();
        writer.block(`public init(rawValue: ${brand.rawType})`, () => {
            writer.line('self.rawValue = rawValue');
        });
        writer.blank();
        writer.block(`public init(_ rawValue: ${brand.rawType})`, () => {
            writer.line('self.rawValue = rawValue');
        });
        writer.blank();
        writer.block('public init(from decoder: Decoder) throws', () => {
            writer.line(`rawValue = try decoder.singleValueContainer().decode(${brand.rawType}.self)`);
        });
        writer.blank();
        writer.block('public func encode(to encoder: Encoder) throws', () => {
            writer.line('var container = encoder.singleValueContainer()');
            writer.line('try container.encode(rawValue)');
        });
    });
};

const emitDiscriminatedEnum = (
    writer: SwiftWriter,
    type: Extract<SwiftType, { kind: 'discriminated-enum' }>,
    context: EmitContext,
    registryName?: string,
    ownedTypeMap?: Map<string, string>,
    ownedTypeLookup?: Map<string, SwiftType>
): void => {
    const lookupName = registryName ?? type.name;
    writer.block(`public enum ${type.name}: Codable, Sendable, Equatable`, () => {
        if (ownedTypeMap && ownedTypeLookup) {
            emitOwnedTypes(writer, lookupName, context, ownedTypeMap, ownedTypeLookup);
        }
        for (const variant of type.variants) {
            writer.line(`case ${escapeKeyword(variant.caseName)}(${variant.payloadType})`);
        }
        const unknown = unknownCaseName(type.variants.map((variant) => variant.caseName));
        if (type.unknownCase) {
            writer.docComment('A variant this client was generated before. It holds the discriminator, and cannot be sent back.');
            writer.line(`case ${escapeKeyword(unknown)}(String)`);
        }

        // Static factory per variant (`.email(to:subject:)`); the payload struct is built here with the
        // discriminator literal injected.
        for (const variant of type.variants) {
            const payloadStruct = registryStruct(variant.payloadRegistryName, context);
            if (!payloadStruct) continue;
            const isDiscriminator = (field: SwiftField): boolean =>
                field.wireName === type.discriminator || field.name === type.discriminator;
            const valueFields = payloadStruct.fields.filter((field) => !isDiscriminator(field));
            const factoryParams = valueFields
                .map((field) => {
                    const defaultPart = defaultArgument(field);
                    const relative = ownedTypeMap && relativeOwnedPath(field.type, ownedTypeMap, lookupName);
                    const fieldType = relative ?? resolveType(field.type, undefined, context);
                    return `${escapeKeyword(field.name)}: ${optionalize(fieldType, field.optional)}${defaultPart}`;
                })
                .join(', ');
            const payloadArgs = payloadStruct.fields
                .map((field) => {
                    if (isDiscriminator(field)) {
                        const literal = field.type === 'String' ? stringLiteral(variant.literal) : variant.literal;
                        return `${field.name}: ${literal}`;
                    }
                    return `${field.name}: ${escapeKeyword(field.name)}`;
                })
                .join(', ');
            writer.block(`public static func ${escapeKeyword(variant.caseName)}(${factoryParams}) -> ${type.name}`, () => {
                writer.line(`.${escapeKeyword(variant.caseName)}(${variant.payloadType}(${payloadArgs}))`);
            });
        }
        // Fields every variant carries, reachable without switching on the case first. The
        // discriminator is always one of them, so `value.name` reads without a switch.
        const variantStructs = type.variants.map((variant) => ({
            variant,
            struct: registryStruct(variant.payloadRegistryName, context),
        }));
        const firstStruct = variantStructs[0]?.struct;
        if (firstStruct && variantStructs.every(({ struct }) => struct !== undefined)) {
            const shared = firstStruct.fields.filter((field) =>
                variantStructs.every(({ struct }) =>
                    struct!.fields.some(
                        (other) => other.name === field.name && other.type === field.type && other.optional === field.optional
                    )
                )
            );
            for (const field of shared) {
                const relative = ownedTypeMap && relativeOwnedPath(field.type, ownedTypeMap, lookupName);
                const isDiscriminator = field.wireName === type.discriminator || field.name === type.discriminator;
                // An unknown variant carries only its discriminator, so every other shared field may be missing.
                const optional = field.optional || (type.unknownCase && !isDiscriminator);
                const fieldType = optionalize(relative ?? resolveType(field.type, undefined, context), optional);
                writer.blank();
                writer.block(`public var ${escapeKeyword(field.name)}: ${fieldType}`, () => {
                    writer.line('switch self {');
                    for (const { variant } of variantStructs) {
                        writer.line(`case .${escapeKeyword(variant.caseName)}(let payload): return payload.${escapeKeyword(field.name)}`);
                    }
                    if (type.unknownCase) {
                        writer.line(
                            isDiscriminator && field.type === 'String'
                                ? `case .${escapeKeyword(unknown)}(let value): return value`
                                : `case .${escapeKeyword(unknown)}: return nil`
                        );
                    }
                    writer.line('}');
                });
            }
        }

        writer.blank();
        writer.block('private enum DiscriminatorKey: String, CodingKey', () => {
            writer.line(`case discriminator = ${stringLiteral(type.discriminator)}`);
        });
        writer.blank();
        writer.block('public init(from decoder: Decoder) throws', () => {
            writer.line('let container = try decoder.container(keyedBy: DiscriminatorKey.self)');
            writer.line('let kind = try container.decode(String.self, forKey: .discriminator)');
            writer.line('let single = try decoder.singleValueContainer()');
            writer.line('switch kind {');
            for (const variant of type.variants) {
                writer.line(`case ${stringLiteral(variant.literal)}:`);
                writer.line(`    self = .${escapeKeyword(variant.caseName)}(try single.decode(${variant.payloadType}.self))`);
            }
            writer.line('default:');
            if (type.unknownCase) {
                writer.line(`    self = .${escapeKeyword(unknown)}(kind)`);
            } else {
                writer.line(
                    '    throw DecodingError.dataCorruptedError(forKey: .discriminator, in: container, debugDescription: "Unknown discriminator: \\(kind)")'
                );
            }
            writer.line('}');
        });
        writer.blank();
        writer.block('public func encode(to encoder: Encoder) throws', () => {
            writer.line('var single = encoder.singleValueContainer()');
            writer.line('switch self {');
            for (const variant of type.variants) {
                writer.line(`case .${escapeKeyword(variant.caseName)}(let payload):`);
                writer.line('    try single.encode(payload)');
            }
            if (type.unknownCase) {
                writer.line(`case .${escapeKeyword(unknown)}(let kind):`);
                writer.line(
                    '    throw EncodingError.invalidValue(self, EncodingError.Context(codingPath: encoder.codingPath, debugDescription: "This client does not know the variant \\(kind), so it cannot send it."))'
                );
            }
            writer.line('}');
        });
    });
};

const buildOperationTypeMap = (allMethods: RouteMethod[], registry: TypeRegistry): Map<string, string> => {
    const operationNames = new Set(allMethods.map((method) => method.operationName));
    const operationTypeMap = new Map<string, string>();
    for (const type of registry.all()) {
        let bestMatch: string | undefined;
        for (const operationName of operationNames) {
            if (isHintPrefix(type.name, operationName)) {
                if (!bestMatch || operationName.length > bestMatch.length) {
                    bestMatch = operationName;
                }
            }
        }
        if (bestMatch !== undefined) {
            operationTypeMap.set(type.name, bestMatch);
        }
    }
    return operationTypeMap;
};

const SWIFT_PRIMITIVE_TYPES = new Set(['String', 'Int', 'Double', 'Bool', 'Date', 'Void', 'Foundation.Data']);

/**
 * Where a dictionary's key ends and its value begins, or -1 for an array.
 */
const dictionarySeparator = (inner: string): number => {
    let depth = 0;
    for (let index = 0; index < inner.length; index += 1) {
        const character = inner[index];
        if (character === '[') depth += 1;
        else if (character === ']') depth -= 1;
        else if (character === ':' && depth === 0) return index;
    }
    return -1;
};

// Resolve a registry type name to the Swift reference expression appropriate for the given context.
// scope 'operation-enum': inside the operation's nested enum, same-op types use unqualified short name.
// scope 'actor': anywhere else, operation types are fully qualified (works inside actor AND sub-client structs).
const resolveType = (
    typeName: string,
    currentOperation: string | undefined,
    context: EmitContext,
    scope: 'operation-enum' | 'actor' = 'actor'
): string => {
    const { operationTypeMap, namespaceName, clientName, fileLevelTypeNames } = context;
    const optional = typeName.endsWith('?');
    const base = optional ? typeName.slice(0, -1) : typeName;

    if (SWIFT_PRIMITIVE_TYPES.has(base)) return typeName;

    if (base.startsWith('[') && base.endsWith(']')) {
        const inner = base.slice(1, -1);
        const separator = dictionarySeparator(inner);
        if (separator !== -1) {
            const key = resolveType(inner.slice(0, separator).trim(), currentOperation, context, scope);
            const value = resolveType(inner.slice(separator + 1).trim(), currentOperation, context, scope);
            return optional ? `[${key}: ${value}]?` : `[${key}: ${value}]`;
        }
        const resolved = resolveType(inner, currentOperation, context, scope);
        return optional ? `[${resolved}]?` : `[${resolved}]`;
    }

    if (base === 'MultipartFile' || base === 'ValidationError' || base === 'ValidationIssue') {
        const qualified = `${clientName}.${base}`;
        return optional ? `${qualified}?` : qualified;
    }

    if (base === 'AnyCodable') {
        const qualified = `${clientName}.JSONValue`;
        return optional ? `${qualified}?` : qualified;
    }

    if (fileLevelTypeNames.has(base)) {
        return optional ? `${base}?` : base;
    }

    const owningStruct = context.ownedTypeMap.get(base);
    if (owningStruct !== undefined) {
        const short = shortTypeName(base, owningStruct);
        const ownerResolved = resolveType(owningStruct, currentOperation, context, scope).replace(/\?$/, '');
        return optional ? `${ownerResolved}.${short}?` : `${ownerResolved}.${short}`;
    }

    const owningOp = operationTypeMap.get(base);
    if (owningOp === undefined) {
        return optional ? `${namespaceName}.${base}?` : `${namespaceName}.${base}`;
    }
    const short = localTypeName(base, owningOp);
    if (owningOp === currentOperation && scope === 'operation-enum') {
        return optional ? `${short}?` : short;
    }
    // Fully qualify so the reference works inside actor and sub-client Sendable structs.
    return optional ? `${clientName}.${owningOp}.${short}?` : `${clientName}.${owningOp}.${short}`;
};

const localizeType = (type: SwiftType, operationName: string, context: EmitContext): SwiftType => {
    const shortName = localTypeName(type.name, operationName);
    if (type.kind === 'struct') {
        return {
            ...type,
            name: shortName,
            fields: type.fields.map((field) => ({
                ...field,
                type: resolveType(field.type, operationName, context, 'operation-enum'),
            })),
        };
    }
    if (type.kind === 'enum') {
        return { ...type, name: shortName };
    }
    return {
        ...type,
        name: shortName,
        variants: type.variants.map((variant) => ({
            ...variant,
            payloadType: resolveType(variant.payloadType, operationName, context, 'operation-enum'),
        })),
    };
};

const streamElementType = (method: RouteMethod, context: EmitContext, scope: 'operation-enum' | 'actor'): string => {
    const stream = method.stream!;
    if (stream.mode === 'text') return 'String';
    if (stream.mode === 'binary') return 'Foundation.Data';
    if (stream.events) return scope === 'operation-enum' ? 'Event' : `${context.clientName}.${method.operationName}.Event`;
    return resolveType(stream.messageType!, method.operationName, context, scope);
};

const emitEventEnum = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    const events = method.stream?.events;
    if (!events) return;
    writer.blank();
    writer.block('public enum Event: Sendable, Equatable', () => {
        for (const event of events) {
            writer.line(
                `case ${escapeKeyword(event.caseName)}(${resolveType(event.type, method.operationName, context, 'operation-enum')})`
            );
        }
    });
};

/**
 * The per-route call tracker, for a stream that carries tool events. It folds
 * the events into one row per call, keyed by the `id` tying a call to its
 * result, so a view renders a list rather than a switch.
 */
const emitToolTracking = (writer: SwiftWriter, method: RouteMethod): void => {
    const events = method.stream?.events;
    if (!events) return;
    const names = new Set(events.map((event) => event.name));
    if (!names.has('tool_call') || !names.has('tool_result')) return;
    // A call from a tool this client doesn't know has no id to track it by.
    const readId = (eventName: string) =>
        events.find((event) => event.name === eventName)?.unknownCase
            ? '    guard let id = payload.id else { continue }'
            : '    let id = payload.id';

    writer.blank();
    writer.block('public struct ToolCallRecord: Identifiable, Sendable, Equatable', () => {
        writer.line('/// How far along the call is.');
        writer.block('public enum State: Sendable, Equatable', () => {
            writer.line('case running');
            writer.line('/// The call waits for the person to approve it.');
            writer.line('case needsApproval');
            writer.line('case done');
            writer.line('case failed');
        });
        writer.blank();
        writer.line('public let id: String');
        writer.line('public let name: String');
        writer.line('public var state: State');
        writer.line('/// The call as it arrived, to read its input.');
        writer.line('public var call: ToolCall?');
        writer.line('/// The result once it answered, to read its output.');
        writer.line('public var result: ToolResult?');
        writer.line('/// What the tool reported when it failed.');
        writer.line('public var message: String?');
    });

    writer.blank();
    writer.line("/// Fold a stream's events into one row per tool call, in the order the calls arrived.");
    writer.block('public static func readToolCalls(_ events: [Event]) -> [ToolCallRecord]', () => {
        writer.line('var order: [String] = []');
        writer.line('var calls: [String: ToolCallRecord] = [:]');
        writer.blank();
        writer.block('func at(_ id: String, _ name: String) -> ToolCallRecord', () => {
            writer.line('if let existing = calls[id] { return existing }');
            writer.line('order.append(id)');
            writer.line('return ToolCallRecord(id: id, name: name, state: .running, call: nil, result: nil, message: nil)');
        });
        writer.blank();
        writer.block('for event in events', () => {
            writer.line('switch event {');
            if (names.has('tool_call')) {
                writer.line('case .tool_call(let payload):');
                writer.line(readId('tool_call'));
                writer.line('    var tracked = at(id, payload.name)');
                writer.line('    tracked.call = payload');
                writer.line('    if payload.needsApproval == true, tracked.state == .running {');
                writer.line('        tracked.state = .needsApproval');
                writer.line('    }');
                writer.line('    calls[id] = tracked');
            }
            if (names.has('tool_result')) {
                writer.line('case .tool_result(let payload):');
                writer.line(readId('tool_result'));
                writer.line('    var tracked = at(id, payload.name)');
                writer.line('    tracked.state = .done');
                writer.line('    tracked.result = payload');
                writer.line('    calls[id] = tracked');
            }
            if (names.has('tool_error')) {
                writer.line('case .tool_error(let payload):');
                writer.line('    var tracked = at(payload.id, payload.name.rawValue)');
                writer.line('    tracked.state = .failed');
                writer.line('    tracked.message = payload.message');
                writer.line('    calls[payload.id] = tracked');
            }
            writer.line('default:');
            writer.line('    continue');
            writer.line('}');
        });
        writer.blank();
        writer.line('return order.compactMap { calls[$0] }');
    });
};

const emitResultStruct = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    if (!method.resultWrapperName) return;
    writer.blank();
    writer.block('public struct Result: Sendable', () => {
        const bodyType = method.stream
            ? `AsyncThrowingStream<${streamElementType(method, context, 'operation-enum')}, Swift.Error>`
            : method.successSumEnumName
              ? 'Success'
              : resolveType(method.successReturnType, method.operationName, context, 'operation-enum');
        const hasHeaders = method.resultHeaderFields.length > 0;
        writer.line(`public let body: ${bodyType}`);
        if (hasHeaders) {
            writer.line('public let headers: Headers');
            writer.blank();
            writer.block('public struct Headers: Sendable', () => {
                for (const field of method.resultHeaderFields) {
                    const rawType = resolveType(field.type, method.operationName, context, 'operation-enum');
                    writer.line(`public let ${escapeKeyword(field.name)}: ${optionalize(rawType, field.optional)}`);
                }
            });
        }
        writer.blank();
        if (hasHeaders) {
            writer.block(`public init(body: ${bodyType}, headers: Headers)`, () => {
                writer.line('self.body = body');
                writer.line('self.headers = headers');
            });
        } else {
            writer.block(`public init(body: ${bodyType})`, () => {
                writer.line('self.body = body');
            });
        }
    });
};

// Emits a request-group struct (params / query / headers) with its fields, memberwise init, and group-named factory.
const emitGroupStruct = (
    writer: SwiftWriter,
    structName: string,
    factoryName: string,
    fields: SwiftField[],
    method: RouteMethod,
    context: EmitContext
): void => {
    const resolved = fields.map((field) => ({
        ...field,
        type: resolveType(field.type, method.operationName, context, 'operation-enum'),
    }));
    writer.blank();
    writer.block(`public struct ${structName}: Sendable`, () => {
        for (const field of resolved) {
            writer.line(`public let ${escapeKeyword(field.name)}: ${optionalize(field.type, field.optional)}`);
        }
        writer.blank();
        emitMemberwiseInit(writer, resolved);
        writer.blank();
        emitNamedFactory(writer, factoryName, resolved);
    });
};

// Emits the `Body` group struct and `.body(...)` factory. Object bodies take the fields (building the
// Codable payload); union / non-object bodies take the value directly; a form takes its fields.
const emitBodyType = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    const body = method.body;
    if (!body || body.kind === 'json-empty') return;
    const operationName = method.operationName;
    writer.blank();

    if (body.kind === 'multipart' || body.kind === 'urlencoded') {
        const resolved = body.flattened.map((field) => ({
            ...field,
            type: resolveType(field.type, operationName, context, 'operation-enum'),
        }));
        writer.block('public struct Body: Sendable', () => {
            for (const field of resolved) {
                writer.line(`public let ${escapeKeyword(field.name)}: ${optionalize(field.type, field.optional)}`);
            }
            writer.blank();
            emitMemberwiseInit(writer, resolved);
            writer.blank();
            emitNamedFactory(writer, 'body', resolved);
        });
        return;
    }

    const payloadType = body.structName
        ? resolveType(body.structName, operationName, context, 'operation-enum')
        : `${context.clientName}.JSONValue`;
    writer.block('public struct Body: Sendable', () => {
        writer.line(`public let payload: ${payloadType}`);
        writer.blank();
        writer.block(`public init(payload: ${payloadType})`, () => {
            writer.line('self.payload = payload');
        });
        writer.blank();
        if (body.kind === 'json-flat') {
            const resolved = body.flattened.map((field) => ({
                ...field,
                type: resolveType(field.type, operationName, context, 'operation-enum'),
            }));
            emitNamedFactory(writer, 'body', resolved, (args) => `.init(payload: ${payloadType}(${args}))`);
        } else {
            // union / non-object / AnyCodable body, the value is passed straight through, unlabeled.
            writer.block(`public static func body(_ value: ${payloadType}) -> Self`, () => {
                writer.line('.init(payload: value)');
            });
        }
    });
};

const emitRequestGroupStructs = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    if (method.pathParams.length > 0) emitGroupStruct(writer, 'Params', 'params', pathParamFields(method), method, context);
    if (method.query.length > 0) emitGroupStruct(writer, 'Query', 'query', method.query, method, context);
    if (method.headers.length > 0) emitGroupStruct(writer, 'Headers', 'headers', method.headers, method, context);
    emitBodyType(writer, method, context);
};

const emitFailureEnum = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    writer.blank();
    const hasDecodedResponse = method.successReturnType !== 'Void' || method.errorCases.some((c) => c.type !== 'Void');
    const failureProtocol = hasDecodedResponse ? 'KizunaDecodableFailure' : 'KizunaFailure';
    writer.block(`public enum Failure: Swift.Error, Sendable, ${failureProtocol}`, () => {
        writer.line('case requestFailed(Swift.Error)');
        writer.line('case invalidRequest');
        writer.line('case cancelled');
        writer.line('case invalidResponse');
        if (hasDecodedResponse) {
            writer.line('case decoding(Swift.Error, statusCode: Int, data: Foundation.Data)');
        }
        writer.line('case unexpectedStatus(Int, Foundation.Data)');
        for (const errorCase of method.errorCases) {
            if (errorCase.type === 'Void') {
                writer.line(`case ${escapeKeyword(errorCase.caseName)}`);
            } else {
                const resolved = resolveType(errorCase.type, method.operationName, context, 'operation-enum');
                writer.line(`case ${escapeKeyword(errorCase.caseName)}(${resolved})`);
            }
        }
        writer.blank();
        writer.block('public var isCancelled: Bool', () => {
            writer.line('if case .cancelled = self { return true }');
            writer.line('return false');
        });
    });
};

const emitSuccessSumEnum = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    if (!method.successSumEnumName) return;
    writer.blank();
    writer.block('public enum Success: Sendable, Equatable', () => {
        for (const successResponse of method.successResponses) {
            const resolved = resolveType(successResponse.type, method.operationName, context, 'operation-enum');
            if (resolved === 'Void') {
                writer.line(`case status${successResponse.status}`);
            } else {
                writer.line(`case status${successResponse.status}(${resolved})`);
            }
        }
    });
};

const emitKizunaFailureProtocols = (writer: SwiftWriter): void => {
    writer.blank();
    writer.block('public protocol KizunaFailure: Swift.Error', () => {
        writer.line('static func requestFailed(_ error: Swift.Error) -> Self');
        writer.line('static var invalidRequest: Self { get }');
        writer.line('static var cancelled: Self { get }');
        writer.line('static var invalidResponse: Self { get }');
        writer.line('static func unexpectedStatus(_ status: Int, _ data: Foundation.Data) -> Self');
        writer.line('var isCancelled: Bool { get }');
    });
    writer.blank();
    writer.block('public protocol KizunaDecodableFailure: KizunaFailure', () => {
        writer.line('static func decoding(_ error: Swift.Error, statusCode: Int, data: Foundation.Data) -> Self');
    });
};

// An opener that already carries its `{`, such as a trailing closure, so `block` must not add one.
const closure = (writer: SwiftWriter, opener: string, body: () => void): void => {
    writer.line(opener);
    writer.indent(body);
    writer.line('}');
};

const emitKizunaStreaming = (writer: SwiftWriter, clientName: string): void => {
    writer.blank();
    writer.block('struct ServerSentEvent: Sendable', () => {
        writer.line('let event: String?');
        writer.line('let data: String');
        writer.line('let id: String?');
        writer.line('let retry: Int?');
    });
    writer.blank();
    writer.block('struct Reconnection: Sendable', () => {
        writer.line(`let policy: ${clientName}.ReconnectPolicy`);
        writer.line('let reopen: @Sendable (String) async throws -> URLSession.AsyncBytes?');
    });
    writer.blank();
    writer.block(
        `static func open<Failure: KizunaFailure>(_ request: inout URLRequest, session: URLSession, retry: ${clientName}.RetryPolicy?, requestMiddleware: (@Sendable (inout URLRequest) async throws -> Void)?, responseMiddleware: (@Sendable (URLRequest, Foundation.Data, URLResponse) async -> Void)?, failure: Failure.Type) async throws(Failure) -> (URLSession.AsyncBytes, Int, HTTPURLResponse)`,
        () => {
            writer.line('if let requestMiddleware {');
            writer.line('    do { try await requestMiddleware(&request) }');
            writer.line('    catch is CancellationError { throw Failure.cancelled }');
            writer.line('    catch let error as URLError where error.code == .cancelled { throw Failure.cancelled }');
            writer.line('    catch { throw Failure.requestFailed(error) }');
            writer.line('}');
            writer.line('let policy = retryPolicy(for: request, retry)');
            writer.line('var attempt = 1');
            writer.block('while true', () => {
                writer.line('let bytes: URLSession.AsyncBytes');
                writer.line('let response: URLResponse');
                writer.line('do { (bytes, response) = try await session.bytes(for: request) }');
                writer.line('catch is CancellationError { throw Failure.cancelled }');
                writer.line('catch let error as URLError where error.code == .cancelled { throw Failure.cancelled }');
                writer.line('catch {');
                writer.line('    if let policy, let delay = retryDelay(policy, attempt: attempt, response: nil) {');
                writer.line('        try await pause(delay, failure: Failure.self)');
                writer.line('        attempt += 1');
                writer.line('        continue');
                writer.line('    }');
                writer.line('    throw Failure.requestFailed(error)');
                writer.line('}');
                // A stream's body is read as it arrives, so the middleware sees the response with an empty body.
                writer.line('if let responseMiddleware { await responseMiddleware(request, Foundation.Data(), response) }');
                writer.line('guard let httpResponse = response as? HTTPURLResponse else { throw Failure.invalidResponse }');
                writer.line('if let policy, let delay = retryDelay(policy, attempt: attempt, response: httpResponse) {');
                writer.line('    bytes.task.cancel()');
                writer.line('    try await pause(delay, failure: Failure.self)');
                writer.line('    attempt += 1');
                writer.line('    continue');
                writer.line('}');
                writer.line('return (bytes, httpResponse.statusCode, httpResponse)');
            });
        }
    );
    writer.blank();
    writer.block(
        'static func collect<Failure: KizunaFailure>(_ bytes: URLSession.AsyncBytes, failure: Failure.Type) async throws(Failure) -> Foundation.Data',
        () => {
            writer.line('var data = Foundation.Data()');
            writer.line('do { for try await byte in bytes { data.append(byte) } }');
            writer.line('catch is CancellationError { throw Failure.cancelled }');
            writer.line('catch { throw Failure.requestFailed(error) }');
            writer.line('return data');
        }
    );
    writer.blank();
    // Lines split on LF, CR, and CRLF, blank lines included, which is what server-sent events dispatch on.
    writer.block('static func lines(_ bytes: URLSession.AsyncBytes) -> AsyncThrowingStream<String, Swift.Error>', () => {
        closure(writer, 'AsyncThrowingStream { continuation in', () => {
            writer.block('let task = Task', () => {
                writer.line('var buffer: [UInt8] = []');
                writer.line('var pendingCarriageReturn = false');
                writer.block('do', () => {
                    writer.block('for try await byte in bytes', () => {
                        writer.line('if pendingCarriageReturn {');
                        writer.line('    pendingCarriageReturn = false');
                        writer.line('    if byte == 0x0A { continue }');
                        writer.line('}');
                        writer.line('if byte == 0x0A || byte == 0x0D {');
                        writer.line('    pendingCarriageReturn = byte == 0x0D');
                        writer.line('    continuation.yield(String(decoding: buffer, as: UTF8.self))');
                        writer.line('    buffer.removeAll(keepingCapacity: true)');
                        writer.line('    continue');
                        writer.line('}');
                        writer.line('buffer.append(byte)');
                    });
                    writer.line('if !buffer.isEmpty { continuation.yield(String(decoding: buffer, as: UTF8.self)) }');
                    writer.line('continuation.finish()');
                });
                writer.line('catch { continuation.finish(throwing: error) }');
            });
            writer.line('continuation.onTermination = { _ in task.cancel() }');
        });
    });
    writer.blank();
    writer.block('static func chunks(_ bytes: URLSession.AsyncBytes) -> AsyncThrowingStream<Foundation.Data, Swift.Error>', () => {
        closure(writer, 'AsyncThrowingStream { continuation in', () => {
            writer.block('let task = Task', () => {
                writer.line('var buffer = Foundation.Data()');
                writer.block('do', () => {
                    writer.block('for try await byte in bytes', () => {
                        writer.line('buffer.append(byte)');
                        writer.line('if buffer.count >= 16_384 {');
                        writer.line('    continuation.yield(buffer)');
                        writer.line('    buffer = Foundation.Data()');
                        writer.line('}');
                    });
                    writer.line('if !buffer.isEmpty { continuation.yield(buffer) }');
                    writer.line('continuation.finish()');
                });
                writer.line('catch { continuation.finish(throwing: error) }');
            });
            writer.line('continuation.onTermination = { _ in task.cancel() }');
        });
    });
    writer.blank();
    writer.block(
        'static func serverSentEvents(_ first: URLSession.AsyncBytes, reconnect: Reconnection?) -> AsyncThrowingStream<ServerSentEvent, Swift.Error>',
        () => {
            closure(writer, 'AsyncThrowingStream { continuation in', () => {
                writer.block('let task = Task', () => {
                    writer.line('var lastEventId = ""');
                    writer.line('var reconnectionTime = reconnect?.policy.reconnectionTime ?? 3');
                    writer.line('var bytes: URLSession.AsyncBytes? = first');
                    writer.line('var attempts = 0');
                    writer.line('var failure: Swift.Error? = nil');
                    writer.block('while true', () => {
                        writer.block('if let current = bytes', () => {
                            writer.line('var eventType = ""');
                            writer.line('var dataLines: [String] = []');
                            writer.line('var pendingId = lastEventId');
                            writer.line('var retry: Int? = nil');
                            writer.line('var firstLine = true');
                            writer.block('do', () => {
                                writer.block('for try await received in lines(current)', () => {
                                    writer.line(
                                        'let line = firstLine && received.hasPrefix("\\u{FEFF}") ? String(received.dropFirst()) : received'
                                    );
                                    writer.line('firstLine = false');
                                    writer.line('if line.isEmpty {');
                                    writer.line('    lastEventId = pendingId');
                                    writer.line('    if !dataLines.isEmpty {');
                                    writer.line(
                                        '        continuation.yield(ServerSentEvent(event: eventType.isEmpty ? nil : eventType, data: dataLines.joined(separator: "\\n"), id: lastEventId.isEmpty ? nil : lastEventId, retry: retry))'
                                    );
                                    writer.line('        attempts = 0');
                                    writer.line('        failure = nil');
                                    writer.line('        dataLines = []');
                                    writer.line('        retry = nil');
                                    writer.line('    }');
                                    writer.line('    eventType = ""');
                                    writer.line('    continue');
                                    writer.line('}');
                                    writer.line('if line.hasPrefix(":") { continue }');
                                    writer.line('let field: Substring');
                                    writer.line('var value: Substring');
                                    writer.line('if let separator = line.firstIndex(of: ":") {');
                                    writer.line('    field = line[..<separator]');
                                    writer.line('    value = line[line.index(after: separator)...]');
                                    writer.line('    if value.hasPrefix(" ") { value = value.dropFirst() }');
                                    writer.line('} else {');
                                    writer.line('    field = Substring(line)');
                                    writer.line('    value = ""');
                                    writer.line('}');
                                    writer.line('switch field {');
                                    writer.line('case "event": eventType = String(value)');
                                    writer.line('case "data": dataLines.append(String(value))');
                                    writer.line('case "id": if !value.contains("\\0") { pendingId = String(value) }');
                                    writer.line(
                                        'case "retry": if !value.isEmpty, value.allSatisfy({ $0.isASCII && $0.isNumber }), let milliseconds = Int(value) { retry = milliseconds; reconnectionTime = min(TimeInterval(milliseconds) / 1000, 3600) }'
                                    );
                                    writer.line('default: break');
                                    writer.line('}');
                                });
                            });
                            writer.line('catch { failure = error }');
                        });
                        writer.line('guard let reconnect, !Task.isCancelled, attempts < reconnect.policy.maximumAttempts else {');
                        writer.line('    continuation.finish(throwing: failure)');
                        writer.line('    return');
                        writer.line('}');
                        writer.line('attempts += 1');
                        writer.line('let ceiling = min(reconnect.policy.maximumDelay, reconnectionTime * pow(2, Double(attempts - 1)))');
                        writer.line('let delay = max(0, reconnectionTime) + Double.random(in: 0...max(0, ceiling - reconnectionTime))');
                        writer.line('do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }');
                        writer.line('catch {');
                        writer.line('    continuation.finish(throwing: failure)');
                        writer.line('    return');
                        writer.line('}');
                        writer.block('do', () => {
                            writer.line('guard let reopened = try await reconnect.reopen(lastEventId) else {');
                            writer.line('    continuation.finish()');
                            writer.line('    return');
                            writer.line('}');
                            writer.line('bytes = reopened');
                        });
                        writer.block('catch let error as URLError', () => {
                            writer.line('failure = error');
                            writer.line('bytes = nil');
                        });
                        writer.block('catch', () => {
                            writer.line('continuation.finish(throwing: error)');
                            writer.line('return');
                        });
                    });
                });
                writer.line('continuation.onTermination = { _ in task.cancel() }');
            });
        }
    );
    writer.blank();
    writer.block(
        'static func events<Event: Sendable>(_ bytes: URLSession.AsyncBytes, using decoder: JSONDecoder, reconnect: Reconnection? = nil, _ decode: @escaping @Sendable (ServerSentEvent, JSONDecoder) throws -> Event?) -> AsyncThrowingStream<Event, Swift.Error>',
        () => {
            closure(writer, 'AsyncThrowingStream { continuation in', () => {
                writer.block('let task = Task', () => {
                    writer.block('do', () => {
                        writer.block('for try await event in serverSentEvents(bytes, reconnect: reconnect)', () => {
                            writer.line('if let decoded = try decode(event, decoder) { continuation.yield(decoded) }');
                        });
                        writer.line('continuation.finish()');
                    });
                    writer.line('catch { continuation.finish(throwing: error) }');
                });
                writer.line('continuation.onTermination = { _ in task.cancel() }');
            });
        }
    );
};

const emitKizunaNamespace = (
    writer: SwiftWriter,
    options: {
        multipart: boolean;
        urlencoded: boolean;
        multiError: boolean;
        streaming: boolean;
        responseHeaders: boolean;
        clientName: string;
    }
): void => {
    writer.blank();
    writer.block('private enum Kizuna', () => {
        writer.block('@Sendable static func decodeDate(_ decoder: Decoder) throws -> Date', () => {
            writer.line('let container = try decoder.singleValueContainer()');
            writer.line('let raw = try container.decode(String.self)');
            writer.line(
                'if let date = try? Date(raw, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return date }'
            );
            writer.line('if let date = try? Date(raw, strategy: Date.ISO8601FormatStyle()) { return date }');
            writer.line('throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid ISO8601 date: \\(raw)")');
        });
        writer.blank();
        writer.block('static func encodeDate(_ date: Date) -> String', () => {
            writer.line('date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))');
        });
        writer.blank();
        writer.block('static func makeJSONEncoder() -> JSONEncoder', () => {
            writer.line('let encoder = JSONEncoder()');
            writer.line('encoder.dateEncodingStrategy = .custom { date, encoder in');
            writer.line('    var container = encoder.singleValueContainer()');
            writer.line('    try container.encode(encodeDate(date))');
            writer.line('}');
            writer.line('return encoder');
        });
        writer.blank();
        writer.block('static func makeJSONDecoder() -> JSONDecoder', () => {
            writer.line('let decoder = JSONDecoder()');
            writer.line('decoder.dateDecodingStrategy = .custom(decodeDate)');
            writer.line('return decoder');
        });
        writer.blank();
        writer.line('private static let pathSegmentAllowed: CharacterSet = {');
        writer.line('    var allowed = CharacterSet.urlPathAllowed');
        writer.line('    allowed.remove(charactersIn: "/")');
        writer.line('    return allowed');
        writer.line('}()');
        writer.blank();
        writer.block('static func encodePathSegment<Value>(_ value: Value) -> String', () => {
            writer.line('let text = stringifyQueryValue(value).first ?? ""');
            writer.line('return text.addingPercentEncoding(withAllowedCharacters: pathSegmentAllowed) ?? text');
        });
        writer.blank();
        writer.block('static func appendPath(_ base: URL, _ path: String) -> URL', () => {
            writer.line('base.appending(path: path, directoryHint: .notDirectory)');
        });
        writer.blank();
        writer.block('static func stringifyQueryValue(_ value: Any) -> [String]', () => {
            writer.line('switch value {');
            writer.line('case let date as Date:');
            writer.line('    return [encodeDate(date)]');
            writer.line('case let array as [Any]:');
            writer.line('    return array.flatMap { stringifyQueryValue($0) }');
            writer.line('case let raw as any RawRepresentable where raw.rawValue is CustomStringConvertible:');
            writer.line('    return [String(describing: raw.rawValue)]');
            writer.line('case let convertible as CustomStringConvertible:');
            writer.line('    return [convertible.description]');
            writer.line('default:');
            writer.line('    return [String(describing: value)]');
            writer.line('}');
        });
        writer.blank();
        writer.block('static func queryItems<Value>(name: String, value: Value?) -> [URLQueryItem]', () => {
            writer.line('guard let value else { return [] }');
            writer.line('return stringifyQueryValue(value).map { URLQueryItem(name: name, value: $0) }');
        });
        writer.blank();
        writer.block(
            'static func jsonQueryItems<Value: Encodable, Failure: KizunaFailure>(name: String, value: Value?, failure: Failure.Type) throws(Failure) -> [URLQueryItem]',
            () => {
                writer.line('guard let value else { return [] }');
                writer.line('let encoder = makeJSONEncoder()');
                writer.line('encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]');
                writer.line('do { return [URLQueryItem(name: name, value: String(decoding: try encoder.encode(value), as: UTF8.self))] }');
                writer.line('catch { throw Failure.requestFailed(error) }');
            }
        );
        writer.blank();
        writer.block('static func setHeader<Value>(_ request: inout URLRequest, name: String, value: Value?)', () => {
            writer.line('guard let value else { return }');
            writer.line('request.setValue(stringifyQueryValue(value).joined(separator: ", "), forHTTPHeaderField: name)');
        });
        writer.blank();
        writer.block(
            'static func makeURL<Failure: KizunaFailure>(baseURL: URL, path: String, queryItems: [URLQueryItem], failure: Failure.Type) throws(Failure) -> URL',
            () => {
                writer.line('guard var components = URLComponents(url: appendPath(baseURL, path), resolvingAgainstBaseURL: false) else {');
                writer.line('    throw Failure.invalidRequest');
                writer.line('}');
                writer.line('if !queryItems.isEmpty { components.queryItems = queryItems }');
                writer.line('guard let url = components.url else { throw Failure.invalidRequest }');
                writer.line('return url');
            }
        );
        writer.blank();
        writer.block(
            'static func encodeBody<Value: Encodable, Failure: KizunaFailure>(_ request: inout URLRequest, value: Value, using encoder: JSONEncoder, failure: Failure.Type) throws(Failure)',
            () => {
                writer.line('do { request.httpBody = try encoder.encode(value) }');
                writer.line('catch { throw Failure.requestFailed(error) }');
            }
        );
        writer.blank();
        writer.block(
            `static func send<Failure: KizunaFailure>(_ request: inout URLRequest, session: URLSession, retry: ${options.clientName}.RetryPolicy?, requestMiddleware: (@Sendable (inout URLRequest) async throws -> Void)?, responseMiddleware: (@Sendable (URLRequest, Foundation.Data, URLResponse) async -> Void)?, failure: Failure.Type) async throws(Failure) -> (Foundation.Data, Int, HTTPURLResponse)`,
            () => {
                writer.line('if let requestMiddleware {');
                writer.line('    do { try await requestMiddleware(&request) }');
                writer.line('    catch is CancellationError { throw Failure.cancelled }');
                writer.line('    catch let error as URLError where error.code == .cancelled { throw Failure.cancelled }');
                writer.line('    catch { throw Failure.requestFailed(error) }');
                writer.line('}');
                writer.line('let policy = retryPolicy(for: request, retry)');
                writer.line('var attempt = 1');
                writer.block('while true', () => {
                    writer.line('let data: Foundation.Data');
                    writer.line('let response: URLResponse');
                    writer.line('do { (data, response) = try await session.data(for: request) }');
                    writer.line('catch is CancellationError { throw Failure.cancelled }');
                    writer.line('catch let error as URLError where error.code == .cancelled { throw Failure.cancelled }');
                    writer.line('catch {');
                    writer.line('    if let policy, let delay = retryDelay(policy, attempt: attempt, response: nil) {');
                    writer.line('        try await pause(delay, failure: Failure.self)');
                    writer.line('        attempt += 1');
                    writer.line('        continue');
                    writer.line('    }');
                    writer.line('    throw Failure.requestFailed(error)');
                    writer.line('}');
                    writer.line('if let responseMiddleware { await responseMiddleware(request, data, response) }');
                    writer.line('guard let httpResponse = response as? HTTPURLResponse else { throw Failure.invalidResponse }');
                    writer.line('if let policy, let delay = retryDelay(policy, attempt: attempt, response: httpResponse) {');
                    writer.line('    try await pause(delay, failure: Failure.self)');
                    writer.line('    attempt += 1');
                    writer.line('    continue');
                    writer.line('}');
                    writer.line('return (data, httpResponse.statusCode, httpResponse)');
                });
            }
        );
        writer.blank();
        writer.block(
            `static func retryPolicy(for request: URLRequest, _ retry: ${options.clientName}.RetryPolicy?) -> ${options.clientName}.RetryPolicy?`,
            () => {
                writer.line('let idempotent = ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"].contains(request.httpMethod ?? "GET")');
                writer.line('return idempotent && request.httpBodyStream == nil ? retry : nil');
            }
        );
        writer.blank();
        writer.block(
            `static func retryDelay(_ policy: ${options.clientName}.RetryPolicy, attempt: Int, response: HTTPURLResponse?) -> TimeInterval?`,
            () => {
                writer.line('guard attempt < policy.maximumAttempts else { return nil }');
                writer.line(
                    'let backoff = Double.random(in: 0...min(policy.maximumDelay, policy.initialDelay * pow(2, Double(attempt - 1))))'
                );
                writer.line('guard let response else { return backoff }');
                writer.line('guard [429, 503].contains(response.statusCode) else { return nil }');
                writer.line('guard let asked = retryAfter(response.value(forHTTPHeaderField: "Retry-After")) else { return backoff }');
                writer.line('return asked <= policy.maximumDelay ? asked : nil');
            }
        );
        writer.blank();
        writer.block('static func retryAfter(_ header: String?) -> TimeInterval?', () => {
            writer.line('guard let value = header?.trimmingCharacters(in: .whitespaces) else { return nil }');
            writer.line('if let seconds = Int(value), seconds >= 0 { return TimeInterval(seconds) }');
            writer.line('let formatter = DateFormatter()');
            writer.line('formatter.locale = Locale(identifier: "en_US_POSIX")');
            writer.line('formatter.timeZone = TimeZone(identifier: "GMT")');
            writer.line('formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"');
            writer.line('guard let date = formatter.date(from: value) else { return nil }');
            writer.line('return max(0, date.timeIntervalSinceNow)');
        });
        writer.blank();
        writer.block(
            'static func pause<Failure: KizunaFailure>(_ seconds: TimeInterval, failure: Failure.Type) async throws(Failure)',
            () => {
                writer.line('do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }');
                writer.line('catch { throw Failure.cancelled }');
            }
        );
        writer.blank();
        writer.block(
            'static func decode<Value: Decodable, Failure: KizunaDecodableFailure>(_ type: Value.Type, from data: Foundation.Data, using decoder: JSONDecoder, statusCode: Int, failure: Failure.Type) throws(Failure) -> Value',
            () => {
                writer.line('do { return try decoder.decode(Value.self, from: data) }');
                writer.line('catch { throw Failure.decoding(error, statusCode: statusCode, data: data) }');
            }
        );
        if (options.responseHeaders) {
            writer.blank();
            writer.block(
                'static func header<Value: Decodable, Failure: KizunaDecodableFailure>(_ type: Value.Type, named name: String, isString: Bool, in response: HTTPURLResponse, using decoder: JSONDecoder, data: Foundation.Data, failure: Failure.Type) throws(Failure) -> Value?',
                () => {
                    writer.line('guard let text = response.value(forHTTPHeaderField: name) else { return nil }');
                    writer.block('do', () => {
                        writer.line('let json = isString ? try JSONEncoder().encode(text) : Foundation.Data(text.utf8)');
                        writer.line('return try decoder.decode(Value.self, from: json)');
                    });
                    writer.line('catch { throw Failure.decoding(error, statusCode: response.statusCode, data: data) }');
                }
            );
            writer.blank();
            writer.block(
                'static func requiredHeader<Value: Decodable, Failure: KizunaDecodableFailure>(_ type: Value.Type, named name: String, isString: Bool, in response: HTTPURLResponse, using decoder: JSONDecoder, data: Foundation.Data, failure: Failure.Type) throws(Failure) -> Value',
                () => {
                    writer.line(
                        'if let value = try header(type, named: name, isString: isString, in: response, using: decoder, data: data, failure: failure) { return value }'
                    );
                    writer.line(
                        'let missing = DecodingError.valueNotFound(Value.self, .init(codingPath: [], debugDescription: "The response has no \\(name) header."))'
                    );
                    writer.line('throw Failure.decoding(missing, statusCode: response.statusCode, data: data)');
                }
            );
        }
        if (options.multiError) {
            // One status code, several candidate body types: return the first attempt that produces a
            // failure, else a `.decoding` error carrying the raw payload.
            writer.blank();
            writer.block(
                'static func firstError<Failure: KizunaDecodableFailure>(statusCode: Int, data: Foundation.Data, _ attempts: [() -> Failure?]) -> Failure',
                () => {
                    writer.line('for attempt in attempts {');
                    writer.line('    if let failure = attempt() { return failure }');
                    writer.line('}');
                    writer.line(
                        'return Failure.decoding(DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "No matching type for status \\(statusCode)")), statusCode: statusCode, data: data)'
                    );
                }
            );
        }
        if (options.streaming) emitKizunaStreaming(writer, options.clientName);
        if (options.urlencoded) {
            writer.blank();
            writer.line(
                'private static let formTextAllowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._ ")'
            );
            writer.blank();
            writer.block('static func encodeForm(_ items: [URLQueryItem]) -> Foundation.Data', () => {
                writer.line('let pairs = items.map { "\\(encodeFormText($0.name))=\\(encodeFormText($0.value ?? ""))" }');
                writer.line('return Foundation.Data(pairs.joined(separator: "&").utf8)');
            });
            writer.blank();
            writer.block('private static func encodeFormText(_ text: String) -> String', () => {
                writer.line('let encoded = text.addingPercentEncoding(withAllowedCharacters: formTextAllowed) ?? text');
                writer.line('return encoded.replacingOccurrences(of: " ", with: "+")');
            });
        }
        if (options.multipart) {
            writer.blank();
            writer.block('struct MultipartBuilder', () => {
                writer.line('let boundary: String');
                writer.line('private var data = Foundation.Data()');
                writer.blank();
                writer.block('init(boundary: String = "kizuna-\\(UUID().uuidString)")', () => {
                    writer.line('self.boundary = boundary');
                });
                writer.blank();
                writer.block('mutating func appendField<Value>(name: String, value: Value)', () => {
                    writer.block('for text in Kizuna.stringifyQueryValue(value)', () => {
                        writer.line('data.append("--\\(boundary)\\r\\n".data(using: .utf8)!)');
                        writer.line('data.append("Content-Disposition: form-data; name=\\"\\(name)\\"\\r\\n\\r\\n".data(using: .utf8)!)');
                        writer.line('data.append(text.data(using: .utf8)!)');
                        writer.line('data.append("\\r\\n".data(using: .utf8)!)');
                    });
                });
                writer.blank();
                writer.block(`mutating func appendFile(name: String, file: ${options.clientName}.MultipartFile)`, () => {
                    writer.line('data.append("--\\(boundary)\\r\\n".data(using: .utf8)!)');
                    writer.line(
                        'data.append("Content-Disposition: form-data; name=\\"\\(name)\\"; filename=\\"\\(file.filename)\\"\\r\\n".data(using: .utf8)!)'
                    );
                    writer.line('data.append("Content-Type: \\(file.mimeType)\\r\\n\\r\\n".data(using: .utf8)!)');
                    writer.line('data.append(file.data)');
                    writer.line('data.append("\\r\\n".data(using: .utf8)!)');
                });
                writer.blank();
                writer.block('func finalize() -> Foundation.Data', () => {
                    writer.line('var result = data');
                    writer.line('result.append("--\\(boundary)--\\r\\n".data(using: .utf8)!)');
                    writer.line('return result');
                });
                writer.blank();
                writer.block('var contentType: String', () => {
                    writer.line('"multipart/form-data; boundary=\\(boundary)"');
                });
            });
        }
    });
};

// ----- Struct-based call surface -----
//
// Each request group (params / query / headers / body) is emitted as a typed struct with a group-named
// static factory; a field reads back as `group.field`.

const pathParamFields = (method: RouteMethod): SwiftField[] =>
    method.pathParams.map((name) => {
        const declared = method.declaredPathParams.find((field) => field.wireName === name);
        return declared ? { ...declared, optional: false } : { name, wireName: name, type: 'String', optional: false };
    });

const registryStruct = (typeName: string, context: EmitContext): Extract<SwiftType, { kind: 'struct' }> | undefined => {
    const found = context.registry.get(typeName);
    return found && found.kind === 'struct' && found.fields.length > 0 ? found : undefined;
};

// How to read one field out of a group struct (`group.field`).
const groupMemberAccessor = (groupLabel: string, field: SwiftField): string => `${groupLabel}.${escapeKeyword(field.name)}`;

const groupTypeRef = (operationName: string, structName: string, context: EmitContext): string =>
    `${context.clientName}.${operationName}.${structName}`;

// The body's `Body` group type, or undefined when the body carries no call-site value (empty/void).
const bodyParamType = (method: RouteMethod, context: EmitContext): string | undefined => {
    if (!method.body || method.body.kind === 'json-empty') return undefined;
    return groupTypeRef(method.operationName, 'Body', context);
};

type MethodGroup = { varName: string; type: string; factory: string; required: boolean };

// The request groups of a method, required ones first. A group is required when it has any required field
// (path params and object bodies always do); optional groups sort last so they can carry trailing defaults.
const methodGroups = (method: RouteMethod, context: EmitContext): MethodGroup[] => {
    const operationName = method.operationName;
    const groups: MethodGroup[] = [];

    if (method.pathParams.length > 0) {
        groups.push({ varName: 'params', type: groupTypeRef(operationName, 'Params', context), factory: 'params', required: true });
    }
    const bodyType = bodyParamType(method, context);
    if (bodyType) {
        groups.push({ varName: 'body', type: bodyType, factory: 'body', required: true });
    }
    if (method.query.length > 0) {
        groups.push({
            varName: 'query',
            type: groupTypeRef(operationName, 'Query', context),
            factory: 'query',
            required: method.query.some((field) => !hasDefault(field)),
        });
    }
    if (method.headers.length > 0) {
        groups.push({
            varName: 'headers',
            type: groupTypeRef(operationName, 'Headers', context),
            factory: 'headers',
            required: method.headers.some((field) => !hasDefault(field)),
        });
    }

    return [...groups.filter((group) => group.required), ...groups.filter((group) => !group.required)];
};

// Each request group is a positional parameter typed as its group struct. Required groups are non-defaulted;
// optional groups get a `.factory()` default so they can be omitted.
const buildMethodParameters = (method: RouteMethod, context: EmitContext): string[] =>
    methodGroups(method, context).map((group) => `_ ${group.varName}: ${group.type}${group.required ? '' : ` = .${group.factory}()`}`);

const deprecatedAttribute = (message: string | undefined): string => {
    if (message === undefined || message === '') return '@available(*, deprecated)';
    return `@available(*, deprecated, message: ${stringLiteral(message)})`;
};

const failureRef = (method: RouteMethod, context: EmitContext): string =>
    `${context.clientName}.${method.operationName}.${method.failureEnumName}`;

/**
 * Statement that binds `name` to the decoded response body. JSON responses go
 * through `Kizuna.decode`; binary responses are the raw `Data`; other raw
 * (non-JSON) responses are read as a UTF-8 string.
 */
/**
 * Writes a `let` for each header a status declares, read as its declared type, and returns the
 * arguments that build `Headers`. A header the status leaves out is `nil`.
 */
const emitHeaderReads = (
    writer: SwiftWriter,
    method: RouteMethod,
    response: RouteMethod['successResponses'][number],
    context: EmitContext,
    failure: string,
    receiver: string,
    data: string,
    indent: string
): string => {
    const initArgs: string[] = [];
    for (const field of method.resultHeaderFields) {
        const name = escapeKeyword(field.name);
        const declared = response.responseHeaders.find((candidate) => candidate.name === field.name);
        if (declared === undefined) {
            initArgs.push(`${name}: nil`);
            continue;
        }
        const read = declared.optional ? 'header' : 'requiredHeader';
        const type = resolveType(declared.optional ? declared.type.replace(/\?$/, '') : declared.type, method.operationName, context);
        writer.line(
            `${indent}let ${name} = try Kizuna.${read}(${type}.self, named: ${stringLiteral(declared.wireName)}, isString: ${declared.isString === true}, in: httpResponse, using: ${receiver}decoder, data: ${data}, failure: ${failure}.self)`
        );
        initArgs.push(`${name}: ${name}`);
    }
    return initArgs.join(', ');
};

const decodeBodyStatement = (
    name: string,
    resolvedType: string,
    response: { isRaw: boolean; isBinary: boolean },
    failure: string,
    receiver = ''
): string => {
    if (response.isBinary) return `    let ${name} = data`;
    if (response.isRaw) return `    let ${name} = String(decoding: data, as: UTF8.self)`;
    return `    let ${name} = try Kizuna.decode(${resolvedType}.self, from: data, using: ${receiver}decoder, statusCode: statusCode, failure: ${failure}.self)`;
};

// Whether any status code maps to more than one error body type, the case that needs `Kizuna.firstError`.
const hasMultiErrorGroup = (method: RouteMethod): boolean => {
    const counts = new Map<number, number>();
    for (const errorCase of method.errorCases) {
        counts.set(errorCase.status, (counts.get(errorCase.status) ?? 0) + 1);
    }
    return [...counts.values()].some((count) => count > 1);
};

// `receiver` prefixes the stored properties the body reads (baseURL, session, encoder, …): empty inside the
// client itself, `client.` inside a sub-client struct that forwards to its parent client.
const emitMethodBody = (writer: SwiftWriter, method: RouteMethod, context: EmitContext, receiver = ''): void => {
    const failure = failureRef(method, context);
    const pathDecl = method.pathParams.length > 0 ? 'var' : 'let';
    writer.line(`${pathDecl} path = ${stringLiteral(method.pathTemplate)}`);
    for (const field of pathParamFields(method)) {
        const accessor = groupMemberAccessor('params', field);
        writer.line(
            `path = path.replacingOccurrences(of: ${stringLiteral(`:${field.name}`)}, with: Kizuna.encodePathSegment(${accessor}))`
        );
    }

    let queryItemsExpression = '[]';
    if (method.query.length > 0) {
        writer.line('var queryItems: [URLQueryItem] = []');
        for (const field of method.query) {
            const accessor = groupMemberAccessor('query', field);
            writer.line(
                field.json
                    ? `queryItems += try Kizuna.jsonQueryItems(name: ${stringLiteral(field.wireName)}, value: ${accessor}, failure: ${failure}.self)`
                    : `queryItems += Kizuna.queryItems(name: ${stringLiteral(field.wireName)}, value: ${accessor})`
            );
        }
        queryItemsExpression = 'queryItems';
    }

    writer.line(
        `let url = try Kizuna.makeURL(baseURL: ${receiver}baseURL, path: path, queryItems: ${queryItemsExpression}, failure: ${failure}.self)`
    );
    writer.line(`var request = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: ${receiver}timeout)`);
    writer.line(`request.httpMethod = ${stringLiteral(method.method)}`);
    if (context.requestContextFields.length > 0) {
        writer.line(`for (name, value) in ${receiver}requestContextHeaders { request.setValue(value, forHTTPHeaderField: name) }`);
    }

    if (method.body) {
        emitBodyEncoding(writer, method, context, receiver);
    }

    for (const field of method.headers) {
        const accessor = groupMemberAccessor('headers', field);
        writer.line(`Kizuna.setHeader(&request, name: ${stringLiteral(field.wireName)}, value: ${accessor})`);
    }

    const responseBinding = method.resultHeaderFields.length > 0 ? 'httpResponse' : '_';
    if (method.stream) {
        emitStreamMethodTail(writer, method, context, receiver, responseBinding);
        return;
    }
    writer.line(
        `let (data, statusCode, ${responseBinding}) = try await Kizuna.send(&request, session: ${receiver}session, retry: ${receiver}retry, requestMiddleware: ${receiver}requestMiddleware, responseMiddleware: ${receiver}responseMiddleware, failure: ${failure}.self)`
    );

    writer.line('switch statusCode {');
    for (const successResponse of method.successResponses) {
        writer.line(`case ${successResponse.status}:`);
        if (method.resultWrapperName) {
            const qualifiedResult = `${context.clientName}.${method.operationName}.${method.resultWrapperName}`;
            const hasHeaders = method.resultHeaderFields.length > 0;
            if (method.successSumEnumName) {
                const resolved = resolveType(successResponse.type, method.operationName, context);
                if (resolved === 'Void') {
                    const headersInitArgs = emitHeaderReads(writer, method, successResponse, context, failure, receiver, 'data', '    ');
                    if (hasHeaders) {
                        writer.line(
                            `    return ${qualifiedResult}(body: .status${successResponse.status}, headers: .init(${headersInitArgs}))`
                        );
                    } else {
                        writer.line(`    return ${qualifiedResult}(body: .status${successResponse.status})`);
                    }
                } else {
                    writer.line(decodeBodyStatement('payload', resolved, successResponse, failure, receiver));
                    const headersInitArgs = emitHeaderReads(writer, method, successResponse, context, failure, receiver, 'data', '    ');
                    if (hasHeaders) {
                        writer.line(
                            `    return ${qualifiedResult}(body: .status${successResponse.status}(payload), headers: .init(${headersInitArgs}))`
                        );
                    } else {
                        writer.line(`    return ${qualifiedResult}(body: .status${successResponse.status}(payload))`);
                    }
                }
            } else {
                const resolved = resolveType(successResponse.type, method.operationName, context);
                writer.line(decodeBodyStatement('body', resolved, successResponse, failure, receiver));
                const headersInitArgs = emitHeaderReads(writer, method, successResponse, context, failure, receiver, 'data', '    ');
                if (hasHeaders) {
                    writer.line(`    return ${qualifiedResult}(body: body, headers: .init(${headersInitArgs}))`);
                } else {
                    writer.line(`    return ${qualifiedResult}(body: body)`);
                }
            }
        } else {
            writer.line('    return');
        }
    }
    emitErrorCases(writer, method, context, receiver);
    writer.line('default:');
    writer.line(`    throw ${failure}.unexpectedStatus(statusCode, data)`);
    writer.line('}');
};

// The `case <status>:` arms for every declared error, reading the body from `data`. `prelude` runs first in
// each arm, which is how a streamed method collects the bytes it has not read yet.
const emitErrorCases = (writer: SwiftWriter, method: RouteMethod, context: EmitContext, receiver: string, prelude?: string): void => {
    const failure = failureRef(method, context);
    const grouped = new Map<number, typeof method.errorCases>();
    for (const errorCase of method.errorCases) {
        const existing = grouped.get(errorCase.status);
        if (existing) {
            existing.push(errorCase);
        } else {
            grouped.set(errorCase.status, [errorCase]);
        }
    }
    for (const [status, cases] of grouped) {
        writer.line(`case ${status}:`);
        if (prelude) writer.line(`    ${prelude}`);
        const firstCase = cases[0];
        if (cases.length === 1 && firstCase) {
            if (firstCase.type === 'Void') {
                writer.line(`    throw ${failure}.${escapeKeyword(firstCase.caseName)}`);
            } else {
                const resolved = resolveType(firstCase.type, method.operationName, context);
                writer.line(decodeBodyStatement('payload', resolved, firstCase, failure, receiver));
                writer.line(`    throw ${failure}.${escapeKeyword(firstCase.caseName)}(payload)`);
            }
        } else {
            writer.line(`    throw Kizuna.firstError(statusCode: statusCode, data: data, [`);
            for (const errorCase of cases) {
                const caseRef = `${failure}.${escapeKeyword(errorCase.caseName)}`;
                if (errorCase.type === 'Void') {
                    writer.line(`        { ${caseRef} },`);
                } else if (errorCase.isBinary) {
                    writer.line(`        { ${caseRef}(data) },`);
                } else if (errorCase.isRaw) {
                    writer.line(`        { ${caseRef}(String(decoding: data, as: UTF8.self)) },`);
                } else {
                    const resolved = resolveType(errorCase.type, method.operationName, context);
                    writer.line(`        { (try? ${receiver}decoder.decode(${resolved}.self, from: data)).map(${caseRef}) },`);
                }
            }
            writer.line('    ])');
        }
    }
};

const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

/**
 * Writes the closure that reopens an event stream and returns the argument handing it to `Kizuna.events`, or nothing
 * for a method a client may not resend.
 */
const emitReopen = (writer: SwiftWriter, method: RouteMethod, receiver: string, failure: string, status: number): string => {
    if (!IDEMPOTENT_METHODS.has(method.method)) return '';
    closure(
        writer,
        `let reopen: @Sendable (String) async throws -> URLSession.AsyncBytes? = { [request, session = ${receiver}session, retry = ${receiver}retry, requestMiddleware = ${receiver}requestMiddleware, responseMiddleware = ${receiver}responseMiddleware] lastEventId in`,
        () => {
            writer.line('var again = request');
            writer.line('if !lastEventId.isEmpty { again.setValue(lastEventId, forHTTPHeaderField: "Last-Event-ID") }');
            writer.line('let reopened: (URLSession.AsyncBytes, Int, HTTPURLResponse)');
            writer.line(
                `do { reopened = try await Kizuna.open(&again, session: session, retry: retry, requestMiddleware: requestMiddleware, responseMiddleware: responseMiddleware, failure: ${failure}.self) }`
            );
            writer.line(`catch let failure as ${failure} {`);
            writer.line('    if case .requestFailed(let underlying) = failure { throw underlying }');
            writer.line('    throw failure');
            writer.line('}');
            writer.line('if reopened.1 == 204 { return nil }');
            writer.line(`guard reopened.1 == ${status} else { throw ${failure}.unexpectedStatus(reopened.1, Foundation.Data()) }`);
            writer.line(
                `guard reopened.2.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("text/event-stream") == true else { throw ${failure}.invalidResponse }`
            );
            writer.line('return reopened.0');
        }
    );
    return `, reconnect: ${receiver}reconnect.map { Kizuna.Reconnection(policy: $0, reopen: reopen) }`;
};

const emitStreamMethodTail = (
    writer: SwiftWriter,
    method: RouteMethod,
    context: EmitContext,
    receiver: string,
    responseBinding: string
): void => {
    const failure = failureRef(method, context);
    const stream = method.stream!;
    const successResponse = method.successResponses.find((candidate) => candidate.status === stream.status)!;
    const qualifiedResult = `${context.clientName}.${method.operationName}.${method.resultWrapperName}`;
    const hasHeaders = method.resultHeaderFields.length > 0;
    const collect = `let data = try await Kizuna.collect(bytes, failure: ${failure}.self)`;
    writer.line(
        `let (bytes, statusCode, ${responseBinding}) = try await Kizuna.open(&request, session: ${receiver}session, retry: ${receiver}retry, requestMiddleware: ${receiver}requestMiddleware, responseMiddleware: ${receiver}responseMiddleware, failure: ${failure}.self)`
    );
    writer.line('switch statusCode {');
    writer.line(`case ${stream.status}:`);
    writer.indent(() => {
        if (stream.mode === 'text') {
            writer.line('let body = Kizuna.lines(bytes)');
        } else if (stream.mode === 'binary') {
            writer.line('let body = Kizuna.chunks(bytes)');
        } else if (stream.events) {
            const events = stream.events;
            const elementType = streamElementType(method, context, 'actor');
            const reconnect = emitReopen(writer, method, receiver, failure, stream.status);
            closure(
                writer,
                `let body = Kizuna.events(bytes, using: ${receiver}decoder${reconnect}) { event, decoder -> ${elementType}? in`,
                () => {
                    writer.line('switch event.event {');
                    for (const event of events) {
                        const payloadType = resolveType(event.type, method.operationName, context);
                        writer.line(
                            `case ${stringLiteral(event.name)}: return .${escapeKeyword(event.caseName)}(try decoder.decode(${payloadType}.self, from: Foundation.Data(event.data.utf8)))`
                        );
                    }
                    writer.line('default: return nil');
                    writer.line('}');
                }
            );
        } else {
            const elementType = streamElementType(method, context, 'actor');
            const reconnect = emitReopen(writer, method, receiver, failure, stream.status);
            closure(
                writer,
                `let body = Kizuna.events(bytes, using: ${receiver}decoder${reconnect}) { event, decoder -> ${elementType}? in`,
                () => {
                    writer.line(`try decoder.decode(${elementType}.self, from: Foundation.Data(event.data.utf8))`);
                }
            );
        }
        const headersInitArgs = emitHeaderReads(writer, method, successResponse, context, failure, receiver, 'Foundation.Data()', '');
        if (hasHeaders) {
            writer.line(`return ${qualifiedResult}(body: body, headers: .init(${headersInitArgs}))`);
        } else {
            writer.line(`return ${qualifiedResult}(body: body)`);
        }
    });
    emitErrorCases(writer, method, context, receiver, collect);
    writer.line('default:');
    writer.line(`    ${collect}`);
    writer.line(`    throw ${failure}.unexpectedStatus(statusCode, data)`);
    writer.line('}');
};

const methodSuccessType = (method: RouteMethod, context: EmitContext): string => {
    const { clientName } = context;
    if (method.resultWrapperName) {
        return `${clientName}.${method.operationName}.${method.resultWrapperName}`;
    }
    if (method.successReturnType === 'Void') {
        return 'Void';
    }
    if (method.successSumEnumName) {
        return `${clientName}.${method.operationName}.Success`;
    }
    return resolveType(method.successReturnType, method.operationName, context);
};

const buildMethodSignature = (method: RouteMethod, context: EmitContext): string => {
    const failure = failureRef(method, context);
    const params = buildMethodParameters(method, context);
    const successType = methodSuccessType(method, context);
    const returnType = successType === 'Void' ? '' : ` -> ${successType}`;
    return `public func ${escapeKeyword(method.name)}(${params.join(', ')}) async throws(${failure})${returnType}`;
};

const emitMethod = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    writer.docComment(method.summary ?? method.description);
    if (method.deprecated) {
        writer.line(deprecatedAttribute(method.deprecationMessage));
    }
    writer.block(buildMethodSignature(method, context), () => {
        emitMethodBody(writer, method, context);
    });
};

const emitSubClientMethod = (writer: SwiftWriter, method: RouteMethod, context: EmitContext): void => {
    writer.docComment(method.summary ?? method.description);
    if (method.deprecated) {
        writer.line(deprecatedAttribute(method.deprecationMessage));
    }
    writer.block(buildMethodSignature(method, context), () => {
        emitMethodBody(writer, method, context, 'client.');
    });
};

const emitSubClientStruct = (writer: SwiftWriter, group: RouteGroup, clientName: string, context: EmitContext): void => {
    writer.blank();
    writer.block(`public struct ${group.structName}: Sendable`, () => {
        writer.line(`private let client: ${clientName}`);
        writer.blank();
        writer.block(`init(client: ${clientName})`, () => {
            writer.line('self.client = client');
        });
        for (const method of group.methods) {
            writer.blank();
            emitSubClientMethod(writer, method, context);
        }
    });
};

const emitBodyEncoding = (writer: SwiftWriter, method: RouteMethod, context: EmitContext, receiver = ''): void => {
    if (!method.body) return;
    const body = method.body;
    const failure = failureRef(method, context);

    if (body.kind === 'multipart') {
        writer.line('var multipart = Kizuna.MultipartBuilder()');
        for (const field of body.formFields) {
            const flattenedField = body.flattened.find((candidate) => candidate.name === field.name);
            const isFile = field.isFile || flattenedField?.isFile === true;
            const append = (accessor: string): void => {
                if (!isFile) {
                    writer.line(`multipart.appendField(name: ${stringLiteral(field.wireName)}, value: ${accessor})`);
                } else if (flattenedField?.type.startsWith('[')) {
                    writer.block(`for file in ${accessor}`, () => {
                        writer.line(`multipart.appendFile(name: ${stringLiteral(field.wireName)}, file: file)`);
                    });
                } else {
                    writer.line(`multipart.appendFile(name: ${stringLiteral(field.wireName)}, file: ${accessor})`);
                }
            };
            if (flattenedField?.optional === true) {
                writer.block(`if let value = body.${escapeKeyword(field.name)}`, () => {
                    append('value');
                });
            } else {
                append(`body.${escapeKeyword(field.name)}`);
            }
        }
        writer.line('request.httpBody = multipart.finalize()');
        writer.line('request.setValue(multipart.contentType, forHTTPHeaderField: "Content-Type")');
        return;
    }

    if (body.kind === 'urlencoded') {
        writer.line('var form: [URLQueryItem] = []');
        for (const field of body.flattened) {
            writer.line(`form += Kizuna.queryItems(name: ${stringLiteral(field.wireName)}, value: body.${escapeKeyword(field.name)})`);
        }
        writer.line('request.httpBody = Kizuna.encodeForm(form)');
        writer.line('request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")');
        return;
    }

    writer.line('request.setValue("application/json", forHTTPHeaderField: "Content-Type")');
    if (body.kind === 'json-empty') {
        writer.line('request.httpBody = Data("{}".utf8)');
        return;
    }
    // Object / non-object / union bodies: the `Body` group wraps the Codable payload.
    writer.line(`try Kizuna.encodeBody(&request, value: body.payload, using: ${receiver}encoder, failure: ${failure}.self)`);
};

const emitClient = (
    writer: SwiftWriter,
    config: { clientName: string; anyCodable: boolean },
    partition: RoutesPartition,
    context: EmitContext,
    typesByOperation: Map<string, SwiftType[]>
): void => {
    const { clientName } = config;
    const { flatMethods, groups } = partition;
    const allMethods = [...flatMethods, ...groups.flatMap((group) => group.methods)];

    const usesMultipart = allMethods.some((method) => method.body?.kind === 'multipart');

    const contextFields = context.requestContextFields;
    const contextRequired = contextFields.some((field) => !hasDefault(field));

    writer.blank();
    writer.block(`public final class ${clientName}: Sendable`, () => {
        if (contextFields.length > 0) {
            writer.blank();
            writer.docComment("Values sent as headers on every request, from the api's request context.");
            writer.block('public struct RequestContext: Sendable, Equatable', () => {
                for (const field of contextFields) {
                    writer.line(`public var ${escapeKeyword(field.name)}: ${field.type}`);
                }
                writer.blank();
                const initParams = contextFields
                    .map((field) => `${escapeKeyword(field.name)}: ${field.type}${defaultArgument(field)}`)
                    .join(', ');
                writer.block(`public init(${initParams})`, () => {
                    for (const field of contextFields) {
                        writer.line(`self.${escapeKeyword(field.name)} = ${escapeKeyword(field.name)}`);
                    }
                });
                writer.blank();
                writer.block('var headerFields: [String: String]', () => {
                    writer.line('var fields: [String: String] = [:]');
                    for (const field of contextFields) {
                        if (field.optional) {
                            writer.line(
                                `if let ${escapeKeyword(field.name)} { fields[${stringLiteral(field.wireName)}] = ${escapeKeyword(field.name)} }`
                            );
                        } else {
                            writer.line(`fields[${stringLiteral(field.wireName)}] = ${escapeKeyword(field.name)}`);
                        }
                    }
                    writer.line('return fields');
                });
            });
        }
        writer.blank();
        writer.docComment(
            'Retries a GET, HEAD, OPTIONS, PUT or DELETE that failed on the network or was answered 429 or 503, waiting what Retry-After asks or backing off.'
        );
        writer.block('public struct RetryPolicy: Sendable', () => {
            writer.docComment('Attempts in all, the first included.');
            writer.line('public var maximumAttempts: Int');
            writer.docComment('Seconds the first backoff waits at most.');
            writer.line('public var initialDelay: TimeInterval');
            writer.docComment('Seconds any wait may take.');
            writer.line('public var maximumDelay: TimeInterval');
            writer.blank();
            writer.block('public init(maximumAttempts: Int = 3, initialDelay: TimeInterval = 0.5, maximumDelay: TimeInterval = 30)', () => {
                writer.line('self.maximumAttempts = maximumAttempts');
                writer.line('self.initialDelay = initialDelay');
                writer.line('self.maximumDelay = maximumDelay');
            });
        });
        writer.blank();
        writer.docComment(
            'Reconnects an event stream on a GET, HEAD, OPTIONS, PUT or DELETE when its connection drops, sending the id of the last event as Last-Event-ID.'
        );
        writer.block('public struct ReconnectPolicy: Sendable', () => {
            writer.docComment('Reconnections in a row before the stream fails. An event received resets the count.');
            writer.line('public var maximumAttempts: Int');
            writer.docComment('Seconds to wait before reconnecting, until the server sends a retry field.');
            writer.line('public var reconnectionTime: TimeInterval');
            writer.docComment('Seconds the wait may grow to after reconnections in a row that fail.');
            writer.line('public var maximumDelay: TimeInterval');
            writer.blank();
            writer.block(
                'public init(maximumAttempts: Int = 5, reconnectionTime: TimeInterval = 3, maximumDelay: TimeInterval = 30)',
                () => {
                    writer.line('self.maximumAttempts = maximumAttempts');
                    writer.line('self.reconnectionTime = reconnectionTime');
                    writer.line('self.maximumDelay = maximumDelay');
                }
            );
        });
        if (usesMultipart) {
            writer.blank();
            writer.block('public struct MultipartFile: Sendable, Equatable', () => {
                writer.line('public let data: Foundation.Data');
                writer.line('public let filename: String');
                writer.line('public let mimeType: String');
                writer.blank();
                writer.block('public init(data: Data, filename: String, mimeType: String = "application/octet-stream")', () => {
                    writer.line('self.data = data');
                    writer.line('self.filename = filename');
                    writer.line('self.mimeType = mimeType');
                });
            });
        }
        const hasValidation = allMethods.some((method) => method.errorCases.some((c) => c.type === 'ValidationError'));
        if (hasValidation) {
            writer.blank();
            writer.block('public struct ValidationError: Codable, Sendable, Equatable', () => {
                writer.line('public let type: String');
                writer.line('public let title: String');
                writer.line('public let status: Int');
                writer.line('public let detail: String');
                writer.line('public let errors: [ValidationIssue]');
                writer.blank();
                writer.block('public init(type: String, title: String, status: Int, detail: String, errors: [ValidationIssue])', () => {
                    writer.line('self.type = type');
                    writer.line('self.title = title');
                    writer.line('self.status = status');
                    writer.line('self.detail = detail');
                    writer.line('self.errors = errors');
                });
            });
            writer.blank();
            writer.block('public struct ValidationIssue: Codable, Sendable, Equatable', () => {
                writer.line('public let code: String');
                writer.line('public let path: [String]');
                writer.line('public let message: String');
                writer.blank();
                writer.block('public init(code: String, path: [String], message: String)', () => {
                    writer.line('self.code = code');
                    writer.line('self.path = path');
                    writer.line('self.message = message');
                });
            });
        }
        if (config.anyCodable) {
            writer.blank();
            writer.docComment('A decoded JSON value of unknown shape. Codable and correctly Equatable by structure.');
            writer.block('public enum JSONValue: Codable, Sendable, Equatable', () => {
                writer.line('case null');
                writer.line('case bool(Bool)');
                writer.line('case int(Int)');
                writer.line('case double(Double)');
                writer.line('case string(String)');
                writer.line('case array([JSONValue])');
                writer.line('case object([String: JSONValue])');
                writer.blank();
                writer.block('public init(from decoder: Decoder) throws', () => {
                    writer.line('let container = try decoder.singleValueContainer()');
                    writer.line('if container.decodeNil() {');
                    writer.line('    self = .null');
                    writer.line('} else if let value = try? container.decode(Bool.self) {');
                    writer.line('    self = .bool(value)');
                    writer.line('} else if let value = try? container.decode(Int.self) {');
                    writer.line('    self = .int(value)');
                    writer.line('} else if let value = try? container.decode(Double.self) {');
                    writer.line('    self = .double(value)');
                    writer.line('} else if let value = try? container.decode(String.self) {');
                    writer.line('    self = .string(value)');
                    writer.line('} else if let value = try? container.decode([JSONValue].self) {');
                    writer.line('    self = .array(value)');
                    writer.line('} else if let value = try? container.decode([String: JSONValue].self) {');
                    writer.line('    self = .object(value)');
                    writer.line('} else {');
                    writer.line('    throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")');
                    writer.line('}');
                });
                writer.blank();
                writer.block('public func encode(to encoder: Encoder) throws', () => {
                    writer.line('var container = encoder.singleValueContainer()');
                    writer.line('switch self {');
                    writer.line('case .null: try container.encodeNil()');
                    writer.line('case .bool(let value): try container.encode(value)');
                    writer.line('case .int(let value): try container.encode(value)');
                    writer.line('case .double(let value): try container.encode(value)');
                    writer.line('case .string(let value): try container.encode(value)');
                    writer.line('case .array(let value): try container.encode(value)');
                    writer.line('case .object(let value): try container.encode(value)');
                    writer.line('}');
                });
            });
        }
        writer.line('public let baseURL: URL');
        writer.line('public let session: URLSession');
        writer.line('public let timeout: TimeInterval');
        if (contextFields.length > 0) {
            writer.line('let requestContextHeaders: [String: String]');
        }
        writer.line('public let requestMiddleware: (@Sendable (inout URLRequest) async throws -> Void)?');
        writer.line('public let responseMiddleware: (@Sendable (URLRequest, Foundation.Data, URLResponse) async -> Void)?');
        writer.line('public let retry: RetryPolicy?');
        writer.line('public let reconnect: ReconnectPolicy?');
        writer.line('let encoder: JSONEncoder');
        writer.line('let decoder: JSONDecoder');
        writer.blank();
        const contextInitParam =
            contextFields.length > 0 ? `, requestContext: RequestContext${contextRequired ? '' : ' = RequestContext()'}` : '';
        writer.block(
            `public init(baseURL: URL, session: URLSession = .shared, timeout: TimeInterval = 30, retry: RetryPolicy? = nil, reconnect: ReconnectPolicy? = nil${contextInitParam}, requestMiddleware: (@Sendable (inout URLRequest) async throws -> Void)? = nil, responseMiddleware: (@Sendable (URLRequest, Foundation.Data, URLResponse) async -> Void)? = nil)`,
            () => {
                writer.line('self.baseURL = baseURL');
                writer.line('self.session = session');
                writer.line('self.timeout = timeout');
                writer.line('self.retry = retry');
                writer.line('self.reconnect = reconnect');
                if (contextFields.length > 0) {
                    writer.line('self.requestContextHeaders = requestContext.headerFields');
                }
                writer.line('self.requestMiddleware = requestMiddleware');
                writer.line('self.responseMiddleware = responseMiddleware');
                writer.line('self.encoder = Kizuna.makeJSONEncoder()');
                writer.line('self.decoder = Kizuna.makeJSONDecoder()');
            }
        );

        if (groups.length > 0) {
            for (const group of groups) {
                writer.blank();
                writer.block(`public var ${escapeKeyword(group.propertyName)}: ${group.structName}`, () => {
                    writer.line(`${group.structName}(client: self)`);
                });
            }
        }

        for (const method of allMethods) {
            const localTypes = (typesByOperation.get(method.operationName) ?? []).map((type) =>
                localizeType(type, method.operationName, context)
            );
            writer.blank();
            writer.block(`public enum ${method.operationName}`, () => {
                emitTypes(writer, localTypes, context);
                emitRequestGroupStructs(writer, method, context);
                emitSuccessSumEnum(writer, method, context);
                emitEventEnum(writer, method, context);
                emitToolTracking(writer, method);
                emitResultStruct(writer, method, context);
                emitFailureEnum(writer, method, context);
            });
        }

        for (const method of flatMethods) {
            writer.blank();
            emitMethod(writer, method, context);
        }
    });
};

const renderSwiftClient = (api: ApiDefinition, partition: RoutesPartition, registry: TypeRegistry, options: SwiftConfig): string => {
    const { namespaceName } = options;

    const allMethods = [...partition.flatMethods, ...partition.groups.flatMap((group: RouteGroup) => group.methods)];

    const operationTypeMap = buildOperationTypeMap(allMethods, registry);
    const clientName = `${namespaceName}Client`;

    const writer = new SwiftWriter();
    writer.line('// Generated by @kizunajs/swift. Do not edit by hand.');
    writer.blank();
    writer.line('import Foundation');
    writer.line('#if canImport(FoundationNetworking)');
    writer.line('import FoundationNetworking');
    writer.line('#endif');
    writer.blank();

    const usesMultipart = allMethods.some((method) => method.body?.kind === 'multipart');
    const usesMultiError = allMethods.some(hasMultiErrorGroup);

    // Split registry types:
    //   - operation-local → per-operation enum inside the actor
    //   - all shared named types (structs + enums) → API. namespace (user-visible models)
    //   - AnyCodable → file level only (implementation helper, not a model)
    const sharedTypes: SwiftType[] = [];
    const typesByOperation = new Map<string, SwiftType[]>();
    for (const type of registry.all()) {
        const owningOp = operationTypeMap.get(type.name);
        if (owningOp !== undefined) {
            const bucket = typesByOperation.get(owningOp) ?? [];
            if (bucket.length === 0) typesByOperation.set(owningOp, bucket);
            bucket.push(type);
        } else {
            sharedTypes.push(type);
        }
    }
    const fileLevelTypeNames = new Set<string>();

    const allStructNames = sharedTypes.filter((type) => type.kind === 'struct').map((type) => type.name);
    const ownedTypeMap = new Map<string, string>();
    const sharedTypeNames = new Set(sharedTypes.map((type) => type.name));
    for (const type of sharedTypes) {
        if (registry.isExplicitId(type.name)) continue;
        // A synthesized union variant belongs to its union. Prefer that over the prefix guess, which
        // would hand it to whichever unrelated struct happens to share a name prefix.
        const unionOwner = registry.unionVariantOwner(type.name);
        if (unionOwner !== undefined && sharedTypeNames.has(unionOwner)) {
            ownedTypeMap.set(type.name, unionOwner);
            continue;
        }
        let bestMatch: string | undefined;
        for (const structName of allStructNames) {
            if (structName === type.name) continue;
            if (isHintPrefix(type.name, structName) && (!bestMatch || structName.length > bestMatch.length)) {
                bestMatch = structName;
            }
        }
        if (bestMatch !== undefined) ownedTypeMap.set(type.name, bestMatch);
    }

    const requestContextFields: SwiftField[] = [];
    for (const declaration of Object.values(api.requestContext ?? {})) {
        const headersSchema = (declaration as { headers?: z.ZodType }).headers;
        if (!headersSchema) continue;
        requestContextFields.push(...collectObjectFields(headersSchema, registry, 'RequestContext'));
    }

    const context: EmitContext = {
        namespaceName,
        clientName,
        operationTypeMap,
        fileLevelTypeNames,
        ownedTypeMap,
        registry,
        requestContextFields,
    };

    const modelTypes = sharedTypes.map((type) => qualifyModelFields(type, context));
    const ownedTypeLookup = new Map(modelTypes.filter((type) => ownedTypeMap.has(type.name)).map((type) => [type.name, type]));
    const topLevelSharedTypes = modelTypes.filter((type) => !ownedTypeMap.has(type.name));

    writer.block(`public enum ${namespaceName}`, () => {
        emitTypes(writer, topLevelSharedTypes, context, ownedTypeMap, ownedTypeLookup);
        for (const brand of registry.allBrands()) {
            writer.blank();
            emitBrand(writer, brand);
        }
    });

    emitClient(writer, { clientName, anyCodable: registry.usesAnyCodable }, partition, context, typesByOperation);

    for (const group of partition.groups) {
        emitSubClientStruct(writer, group, clientName, context);
    }

    emitKizunaFailureProtocols(writer);

    emitKizunaNamespace(writer, {
        multipart: usesMultipart,
        urlencoded: allMethods.some((method) => method.body?.kind === 'urlencoded'),
        multiError: usesMultiError,
        streaming: allMethods.some((method) => method.stream !== undefined),
        responseHeaders: allMethods.some((method) => method.resultWrapperName !== undefined && method.resultHeaderFields.length > 0),
        clientName,
    });

    for (const warning of registry.warnings()) {
        process.stderr.write(`[kizuna/swift] AnyCodable fallback at ${warning}\n`);
    }

    return writer.toString();
};

/**
 * The Swift client's walk: the routes into a partition, then the file.
 */
export const swiftClientWalk = (api: ApiDefinition, options: SwiftConfig): GeneratorWalk => {
    const registry = new TypeRegistry(options.camelCaseProperties ?? false, options.unknownEnumCase ?? false);
    const routes = swiftRoutesWalk({
        namespaceName: options.namespaceName,
        registry,
    });
    return {
        processRoute: routes.processRoute,
        finalize: () => renderSwiftClient(api, routes.finalize(), registry, options),
    };
};

/**
 * Generate a Swift API client from a kizuna config.
 *
 *   - `namespaceName`: the actor class. Defaults to `APIClient`.
 */
export const generateSwiftClient = (api: ApiDefinition, options: SwiftConfig): string =>
    walkApi(api, swiftClientWalk(api, options), {
        skipHidden: true,
    });
