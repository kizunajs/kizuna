export interface AdapterFeatureMeta {
    summary: string;
}

export const ADAPTER_FEATURES = {
    'routing.pathParams': {
        summary: 'A path param reaches the handler decoded from the URL.',
    },
    'routing.methodDispatch': {
        summary: 'Methods sharing a path dispatch to their own handler.',
    },
    'routing.methodMismatch': {
        summary: 'A method the api does not declare on a known path is refused.',
    },
    'routing.notFound': {
        summary: 'An undeclared path is refused.',
    },
    'routing.sharedSegmentParams': {
        summary: 'Several params in one segment split at the last separator, so the last param takes what follows it.',
    },
    'routing.sharedSegmentMismatch': {
        summary: 'A path that leaves a param of a shared segment empty is refused.',
    },
    'routing.malformedEscape': {
        summary: 'A param with a percent-encoding that does not decode answers 400.',
    },
    'routing.subRouterComposition': {
        summary: 'Routes composed from a sub-router mount at their declared path.',
    },
    'routing.allMethods': {
        summary: 'Every method the contract can declare registers and dispatches.',
    },
    'routing.headStripsBody': {
        summary: 'A declared HEAD route answers with its status but no body.',
    },
    'routing.headViaGet': {
        summary: 'A HEAD request to a GET-only path answers with GET’s status and headers but no content.',
    },
    'routing.headInAllow': {
        summary: 'HEAD rides along GET in every `Allow` header kizuna sends.',
    },
    'routing.optionsAllow': {
        summary: 'A declared OPTIONS route carries an `Allow` header listing every method on the path.',
    },
    'query.defaults': {
        summary: 'A query param the request omits falls back to its schema default.',
    },
    'query.coercion': {
        summary: 'Query strings coerce to the declared types before validation.',
    },
    'query.singleValueArray': {
        summary: 'A single value for a list query param arrives as a one-item list.',
    },
    'query.repeatedKeys': {
        summary: 'A repeated query key arrives as a list of every value.',
    },
    'query.methodOverride': {
        summary:
            'With `methodOverride: true`, a POST with `X-HTTP-Method-Override: GET` and a form body is answered as the GET on that path, the body read as its query. A POST without the header still reaches the POST route.',
    },
    'query.methodOverrideOff': {
        summary: 'Without `methodOverride`, a POST with `X-HTTP-Method-Override: GET` reaches the POST route on that path.',
    },
    'query.methodOverrideLimit': {
        summary:
            "A method-override POST whose form body is over the GET route's body limit is refused with 413, with a `Content-Length` and sent in chunks.",
    },
    'query.jsonObject': {
        summary: 'An object query param arrives parsed from its JSON text, and text that is not JSON answers 400.',
    },
    'body.json': {
        summary: 'A JSON body validates and reaches the handler typed.',
    },
    'body.invalid400': {
        summary: 'A body that fails schema validation is refused.',
    },
    'body.optionalFields': {
        summary: 'An optional body field may be omitted, but is validated when present.',
    },
    'body.rawBody': {
        summary: 'A route with `rawBody: true` receives the body exactly as sent, beside the validated body.',
    },
    'body.formSingleFileArray': {
        summary: 'One file for a list field of a multipart body arrives as a one-item list.',
    },
    'body.formSingleValueArray': {
        summary: 'One value for a list field of a multipart or urlencoded body arrives as a one-item list.',
    },
    'body.formCoercion': {
        summary: 'The text in a multipart or urlencoded body coerces to the declared types before validation.',
    },
    'body.malformedMultipart400': {
        summary: 'A multipart body that cannot be read as a form answers 400 Problem Details.',
    },
    'body.limitMultipart': {
        summary: 'A multipart body over the limit is refused with 413, with a `Content-Length` or in chunks.',
    },
    'body.limit413': {
        summary: 'A body one byte over the limit is refused with 413 Problem Details and a closed connection, and one at the limit passes.',
    },
    'body.limitChunked': {
        summary: 'A body sent in chunks with no `Content-Length` is refused once it passes the limit.',
    },
    'body.limitPerRoute': {
        summary: "A route's own `bodyLimit` takes a body the config's limit refuses.",
    },
    'body.limitRawBody': {
        summary: 'A `rawBody: true` route refuses a body over the limit the same way.',
    },
    'body.nesting400': {
        summary: 'A JSON body one level deeper than the nesting limit answers 400, and one at the limit passes.',
    },
    'body.deepNesting400': {
        summary: 'A JSON body 10,000 levels deep answers 400 at once, never a stack overflow.',
    },
    'query.nesting400': {
        summary:
            'A JSON query value one level deeper than the nesting limit answers 400 that names the parameter, and one at the limit passes.',
    },
    'query.deepNesting400': {
        summary: 'A JSON query value deep enough to overflow a recursive schema answers 400, never 500.',
    },
    'query.nestingPerRoute': {
        summary: "A route's own `nestingLimit` takes a value the config's limit refuses.",
    },
    'body.compressed415': {
        summary: 'A body sent with a `Content-Encoding` is refused with 415 and `Accept-Encoding: identity`.',
    },
    'handler.waitUntil': {
        summary: 'Work a handler passes to `waitUntil` finishes after the response is sent.',
    },
    'handler.waitUntilFailure': {
        summary: 'Work passed to `waitUntil` that fails is logged with the route, and the response stands.',
    },
    'errors.declaredProblemDetails': {
        summary: 'A declared error response is sent as `application/problem+json`.',
    },
    'errors.unsupportedMediaType415': {
        summary: 'A body sent with an undeclared content type is refused before validation.',
    },
    'errors.notAcceptable406': {
        summary: 'A request accepting no type the route can produce is refused.',
    },
    'errors.validationProblemDetails': {
        summary: 'A validation failure carries an `errors` array in the Problem Details body.',
    },
    'errors.validationIssueCodes': {
        summary: 'Each issue crosses the wire as exactly `code`, `path` and `message`.',
    },
    'guards.publicRoute': {
        summary: 'A route the contract marks public runs without credentials.',
    },
    'guards.denied': {
        summary: 'A guarded route without credentials is denied.',
    },
    'guards.context': {
        summary: 'A guard’s returned context reaches the handler as `auth`.',
    },
    'guards.requires': {
        summary: 'A route’s `requires` refuses a role that does not hold it.',
    },
    'guards.roles': {
        summary: 'A route’s `roles` refuses a caller whose role is not among them.',
    },
    'guards.multiIdentity': {
        summary: 'A route requiring two identities merges both contexts, and denies until both are present.',
    },
    'guards.identityParams': {
        summary: 'A guard gets the path params its identity declares, parsed, and a value the schema rejects is 400.',
    },
    'guards.authFailureModes': {
        summary: 'An unresolved credential is 401 with a challenge; a resolved one missing a permission is 403 without.',
    },
    'responses.declaredContentType': {
        summary: 'A route declaring a non-JSON content type sends its body raw under it.',
    },
    'responses.binary': {
        summary: 'A binary body is sent as bytes under `application/octet-stream`.',
    },
    'responses.void': {
        summary: 'A void response sends no body and no content type.',
    },
    'responses.validation': {
        summary: 'With `responseValidation` on, a body the contract disallows fails as a 500.',
    },
    'deprecation.deprecationHeader': {
        summary: 'A route with a deprecation date announces it in `Deprecation`, with its documentation link in `Link`.',
    },
    'deprecation.sunsetHeader': {
        summary: 'A route with a sunset timestamp announces it as an HTTP date in `Sunset`, with its retirement link in `Link`.',
    },
    'deprecation.errorResponses': {
        summary: 'Deprecation and sunset headers ride on error responses from the route too.',
    },
    'cache.cacheControlHeader': {
        summary: 'A response with a cache policy sends it as `Cache-Control`.',
    },
    'cache.varyHeader': {
        summary: 'The request headers a cache policy declares under `vary` reach the `Vary` header.',
    },
    'cache.undeclaredStatus': {
        summary: 'A response declaring no cache policy carries no `Cache-Control`, even where another status on the route declares one.',
    },
    'cache.errorResponseCache': {
        summary: 'A cache policy declared on an error response reaches that response.',
    },
    'cache.declarationWins': {
        summary: "A response's declared policy wins over a `cache-control` header the handler returned.",
    },
    'cache.frameworkRaisedStatus': {
        summary: 'A policy declared on a status kizuna raises itself, a validation failure or a guard denial, reaches that response.',
    },
    'cache.etagHeader': {
        summary: 'A response declaring `etag` sends an `ETag`, and the same body sends the same one.',
    },
    'cache.etagNotModified': {
        summary: 'A matching `If-None-Match` answers `304` with no body, keeping the `ETag` and the cache headers.',
    },
    'cache.etagMismatchSendsBody': {
        summary: 'A non-matching `If-None-Match` answers `200` with the body.',
    },
    'plugins.routesServed': {
        summary: 'A plugin route is served by `api.mount`, in the same pipeline as the contract’s own.',
    },
    'plugins.exportsReachHandlers': {
        summary: 'What a plugin exports reaches every handler under `plugins`.',
    },
    'plugins.contractWinsOverlap': {
        summary: 'A contract route wins a path a plugin route also matches, such as a static path against the plugin’s param.',
    },
    'plugins.rawResponse': {
        summary: 'A plugin route answering with `rawResponse` sends its response untouched by validation or rendering.',
    },
    'plugins.rawResponseStreamError': {
        summary: 'A `rawResponse` body that fails partway ends that response, and the server goes on serving.',
    },
    'streams.sseFraming': {
        summary: 'A streamed status writes each yield as a server-sent event under `text/event-stream` with `Cache-Control: no-store`.',
    },
    'streams.lastEventId': {
        summary: 'An event stream handler reads the `Last-Event-ID` a reconnecting client sends.',
    },
    'streams.unnamedData': {
        summary: 'A stream of one schema writes `data` lines alone.',
    },
    'streams.incrementalDelivery': {
        summary: 'The first message reaches the client before the generator has finished.',
    },
    'streams.clientDisconnectSignal': {
        summary: 'The generator’s `signal` fires when the client goes away.',
    },
    'streams.rawChunks': {
        summary: 'A `text/*` stream writes each yield as-is, with no framing.',
    },
    'streams.headNoBody': {
        summary: 'A HEAD of a streamed GET answers its headers and no body.',
    },
    'streams.errorStatusBuffered': {
        summary: 'A non-stream status on a streaming route is sent whole, as Problem Details.',
    },
    'streams.midStreamErrorTruncates': {
        summary: 'A throw after the first message ends the connection, so the client’s read fails.',
    },
    'streams.toolsRunAsCaller': {
        summary: 'A tool a stream runs passes its guard with the credentials of the request that is streaming.',
    },
    'streams.itemValidation': {
        summary: 'With `responseValidation` on, a message failing its schema ends the stream.',
    },
    'inProcess.answers': {
        summary: '`api.fetch` answers a request with a JSON body, refuses an invalid one and misses an undeclared path, with no server.',
    },
    'inProcess.guards': {
        summary: '`api.fetch` runs the guard: no token answers 401 and a valid one reaches the handler.',
    },
    'inProcess.streams': {
        summary: '`api.fetch` hands each message of a stream on as it is written.',
    },
    'inProcess.besideTransport': {
        summary: 'A request over the transport after `api.fetch` in the same process answers as it would alone.',
    },
    'testFetch.as': {
        summary: '`createTestFetch` answers a guard with what `as` gives it, and `requires` still refuses a role it leaves out.',
    },
    'testFetch.realGuard': {
        summary: '`createTestFetch` runs the real guard of an identity `as` leaves out, on the headers the request sends.',
    },
    'testFetch.plugins': {
        summary: '`createTestFetch` hands handlers a plugin export it replaces and keeps the others.',
    },
    'testFetch.jobs': {
        summary: '`createTestFetch` hands handlers a job it replaces, and the api itself still runs the real one.',
    },
} as const satisfies Record<string, AdapterFeatureMeta>;

export type AdapterFeature = keyof typeof ADAPTER_FEATURES;

export const ADAPTER_NAMES = ['express', 'fastify', 'hono', 'next'] as const;

export type AdapterName = (typeof ADAPTER_NAMES)[number];

export interface AdapterBehaviour {
    /**
     * Only adapters where kizuna does the routing can answer 405; where the framework routes, its own 404 wins before
     * kizuna sees the request.
     */
    methodMismatchStatus: 404 | 405;
}

/**
 * Where the adapters legitimately differ. Everything not named here is identical across all of them.
 */
export const ADAPTER_BEHAVIOUR: Record<AdapterName, AdapterBehaviour> = {
    express: {
        methodMismatchStatus: 404,
    },
    fastify: {
        methodMismatchStatus: 404,
    },
    hono: {
        methodMismatchStatus: 404,
    },
    next: {
        methodMismatchStatus: 405,
    },
};

const featureIds = () => Object.keys(ADAPTER_FEATURES) as AdapterFeature[];

export const featureGroup = (feature: AdapterFeature): string => feature.slice(0, feature.indexOf('.'));

export const featureGroups = (): string[] => [...new Set(featureIds().map(featureGroup))];

export const featuresInGroup = (group: string): AdapterFeature[] => featureIds().filter((feature) => featureGroup(feature) === group);
