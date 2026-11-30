import type { EmbeddingsCondition, EmbeddingsStore, EmbeddingsStoreMatch, IndexedEntry } from './embeddings-store.js';

/**
 * Turns text into numbers that capture its meaning, so text can be found by what it says.
 *
 * @example
 * const embedder: Embedder = {
 *     model: 'voyage-4',
 *     dimensions: 1024,
 *     embed: async (values, kind) => {
 *         const response = await fetch('https://api.voyageai.com/v1/embeddings', {
 *             method: 'POST',
 *             headers: {
 *                 authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
 *                 'content-type': 'application/json',
 *             },
 *             body: JSON.stringify({
 *                 model: 'voyage-4',
 *                 input: values,
 *                 input_type: kind,
 *             }),
 *         });
 *         const { data } = await response.json();
 *         return data.map((item: { embedding: number[] }) => item.embedding);
 *     },
 * };
 */
export interface Embedder {
    /**
     * The model's name. Changing it embeds each entry again the next time it is added.
     *
     * @example
     * model: 'voyage-4',
     */
    model: string;
    /**
     * How many numbers the model returns for each text.
     */
    dimensions: number;
    /**
     * The most texts sent in one call to `embed`.
     *
     * @default 96
     */
    maxBatchSize?: number;
    /**
     * Returns one embedding for each value, in the same order. `kind` is `'document'` when adding and `'query'` when
     * searching, for models that embed the two differently.
     */
    embed: (values: string[], kind: 'document' | 'query') => Promise<number[][]>;
}

/**
 * The kind of a field an app filters on: one text, a list of texts, a number, or true or false.
 */
export type EmbeddingsFieldKind = 'text' | 'texts' | 'number' | 'boolean';

/**
 * The fields an app filters on, by name.
 *
 * @example
 * fields: {
 *     venue: 'text',
 *     tags: 'texts',
 *     price: 'number',
 *     free: 'boolean',
 * },
 */
export type EmbeddingsFields = Readonly<Record<string, EmbeddingsFieldKind>>;

type ValueOfKind<Kind extends EmbeddingsFieldKind> = Kind extends 'text'
    ? string
    : Kind extends 'texts'
      ? readonly string[]
      : Kind extends 'number'
        ? number
        : boolean;

type FilterOfKind<Kind extends EmbeddingsFieldKind> = Kind extends 'text'
    ? string | { in: readonly string[] }
    : Kind extends 'texts'
      ? { contains: string } | { containsAny: readonly string[] }
      : Kind extends 'number'
        ? number | { gt?: number; gte?: number; lt?: number; lte?: number }
        : boolean;

/**
 * The values of an entry's fields.
 */
export type EmbeddingsFieldValues<Fields extends EmbeddingsFields = EmbeddingsFields> = {
    [Name in keyof Fields]?: ValueOfKind<Fields[Name]>;
};

/**
 * What an entry's fields must match. Every field named must match.
 *
 * @example
 * where: {
 *     venue: 'oslo',
 *     price: {
 *         lte: 300,
 *     },
 * },
 */
export type EmbeddingsWhere<Fields extends EmbeddingsFields = EmbeddingsFields> = {
    [Name in keyof Fields]?: FilterOfKind<Fields[Name]>;
};

/**
 * A part of an entry's text, with an optional heading.
 */
export interface EmbeddingsSection {
    /**
     * The heading the text sits under.
     */
    heading?: string;
    /**
     * The text. A blank line starts a new paragraph.
     */
    text: string;
}

/**
 * Something to search, like an event or a help page.
 */
export interface EmbeddingsEntry<Fields extends EmbeddingsFields = EmbeddingsFields> {
    /**
     * The group the entry belongs to, like `events`.
     */
    namespace: string;
    /**
     * The entry's id in your data.
     */
    key: string;
    /**
     * The entry's language, like `nb`.
     */
    locale?: string;
    /**
     * A number your app raises on every change to the entry. An add with an older revision than the index holds is
     * skipped.
     */
    revision?: number;
    /**
     * The entry's title. It counts extra in keyword search.
     */
    title: string;
    /**
     * The entry's text, when it has no headings.
     */
    text?: string;
    /**
     * The entry's text, under headings.
     */
    sections?: readonly EmbeddingsSection[];
    /**
     * Values to filter on, as the config declares them.
     */
    fields?: EmbeddingsFieldValues<Fields>;
}

/**
 * Which entry to delete. Without a `locale`, every locale is deleted.
 */
export interface EmbeddingsEntryKey {
    namespace: string;
    key: string;
    locale?: string;
    /**
     * The entry's revision when it was deleted. An add with this revision or an older one is then skipped.
     */
    revision?: number;
}

/**
 * What to find.
 */
export interface EmbeddingsSearch<Fields extends EmbeddingsFields = EmbeddingsFields> {
    /**
     * The question.
     */
    query: string;
    /**
     * Only entries in these namespaces.
     */
    namespaces?: readonly string[];
    /**
     * Only entries in this locale.
     */
    locale?: string;
    /**
     * Only entries whose fields match.
     */
    where?: EmbeddingsWhere<Fields>;
    /**
     * The most entries to return, up to 100.
     *
     * @default 10
     */
    limit?: number;
}

/**
 * A piece of an entry's text.
 */
export interface EmbeddingsChunk {
    /**
     * The chunk's place in its entry, from 0.
     */
    position: number;
    /**
     * The heading the chunk sits under.
     */
    heading?: string;
    text: string;
}

/**
 * An entry that matched, with its best chunks.
 */
export interface EmbeddingsResult<Fields extends EmbeddingsFields = EmbeddingsFields> {
    namespace: string;
    key: string;
    locale?: string;
    /**
     * The title as it was indexed. Show the current one from your own data.
     */
    title: string;
    /**
     * The revision the entry was added with. A record in your data with a newer revision has changed since, so its
     * chunks may hold old text.
     */
    revision?: number;
    fields: EmbeddingsFieldValues<Fields>;
    /**
     * How well the entry matched. Only compare it within one search.
     */
    score: number;
    /**
     * Up to three chunks, best first.
     */
    chunks: EmbeddingsChunk[];
}

/**
 * What `add` did: `'written'` when the entry was added or changed, `'unchanged'` when nothing changed, and `'stale'`
 * when the index already holds a newer revision.
 */
export type EmbeddingsAddStatus = 'written' | 'unchanged' | 'stale';

/**
 * Adds entries and searches them.
 */
export interface Embeddings<Fields extends EmbeddingsFields = EmbeddingsFields> {
    /**
     * Adds an entry, or replaces the one with the same namespace, key and locale.
     */
    add: (entry: EmbeddingsEntry<Fields>) => Promise<{ status: EmbeddingsAddStatus }>;
    /**
     * Deletes an entry.
     */
    delete: (entry: EmbeddingsEntryKey) => Promise<void>;
    /**
     * Returns the entries that best match a question.
     */
    search: (search: EmbeddingsSearch<Fields>) => Promise<EmbeddingsResult<Fields>[]>;
    /**
     * Lists every entry in a namespace, so a job can compare the index with your data.
     */
    entries: (options: { namespace: string; locale?: string }) => AsyncIterable<IndexedEntry>;
    /**
     * Clears the markers deleted entries leave behind, and returns how many it cleared.
     */
    prune: (options: { deletedBefore: Date }) => Promise<number>;
}

/**
 * How one key under `embeddings` keeps and embeds its entries.
 */
export interface EmbeddingsConfig<Fields extends EmbeddingsFields = EmbeddingsFields> {
    /**
     * Where entries are kept, like `pgvectorStore({ pool })`.
     */
    store: EmbeddingsStore;
    /**
     * The model that finds entries by meaning. Without one, search is by keyword only.
     */
    embedder?: Embedder;
    /**
     * The fields entries can be filtered on.
     */
    fields?: Fields;
    /**
     * The most characters in one chunk.
     *
     * @default 1200
     */
    chunkSize?: number;
    /**
     * Splits an entry into chunks your own way.
     *
     * @example
     * chunk: (entry) =>
     *     (entry.sections ?? []).map((section) => ({
     *         heading: section.heading,
     *         text: section.text,
     *     })),
     */
    chunk?(entry: EmbeddingsEntry<Fields>): readonly EmbeddingsSection[];
}

/**
 * What every handler receives as `embeddings`, by key.
 */
export type EmbeddingsByKey = Readonly<Record<string, Embeddings>>;

const DEFAULT_CHUNK_SIZE = 1200;
const MIN_CHUNK_SIZE = 100;
const DEFAULT_BATCH_SIZE = 96;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const CANDIDATES = 50;
const CHUNKS_PER_RESULT = 3;
const KEY = /^[a-z][A-Za-z0-9]*$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]*$/;
const FIELD_KINDS: readonly EmbeddingsFieldKind[] = ['text', 'texts', 'number', 'boolean'];
const RANGE_BOUNDS = ['gt', 'gte', 'lt', 'lte'] as const;

type FieldValue = string | readonly string[] | number | boolean;

const paragraphsOf = (text: string): string[] =>
    text
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
        .filter((paragraph) => paragraph.length > 0);

const wordRunsOf = (sentence: string, size: number): string[] => {
    const runs: string[] = [];
    let current = '';
    for (const word of sentence.split(' ')) {
        if (current.length > 0 && current.length + 1 + word.length > size) {
            runs.push(current);
            current = '';
        }
        current = current.length === 0 ? word.slice(0, size) : `${current} ${word}`;
    }
    if (current.length > 0) runs.push(current);
    return runs;
};

const piecesOf = (paragraph: string, size: number): string[] => {
    if (paragraph.length <= size) return [paragraph];
    const sentences = paragraph.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((sentence) => sentence.trim()) ?? [paragraph];
    const pieces: string[] = [];
    let current = '';
    for (const sentence of sentences) {
        for (const part of sentence.length <= size ? [sentence] : wordRunsOf(sentence, size)) {
            if (current.length > 0 && current.length + 1 + part.length > size) {
                pieces.push(current);
                current = '';
            }
            current = current.length === 0 ? part : `${current} ${part}`;
        }
    }
    if (current.length > 0) pieces.push(current);
    return pieces;
};

const checkChunkSize = (size: number): void => {
    if (!Number.isInteger(size) || size < MIN_CHUNK_SIZE) {
        throw new Error(`\`chunkSize\` is a whole number of characters, ${MIN_CHUNK_SIZE} or more. Got ${size}.`);
    }
};

/**
 * Splits text into chunks, keeping paragraphs whole while they fit.
 *
 * @example
 * chunksOf([
 *     {
 *         heading: 'Tickets',
 *         text: 'Tickets go on sale in May.',
 *     },
 * ]);
 */
export const chunksOf = (sections: readonly EmbeddingsSection[], size: number = DEFAULT_CHUNK_SIZE): EmbeddingsChunk[] => {
    checkChunkSize(size);
    const chunks: EmbeddingsChunk[] = [];
    let heading: string | undefined;
    let current = '';

    const close = (): void => {
        if (current.length === 0) return;
        chunks.push({
            position: chunks.length,
            ...(heading === undefined
                ? {}
                : {
                      heading,
                  }),
            text: current,
        });
        current = '';
        heading = undefined;
    };

    for (const section of sections) {
        const sectionHeading = section.heading?.trim() || undefined;
        const pieces = paragraphsOf(section.text).flatMap((paragraph) => piecesOf(paragraph, size));
        pieces.forEach((piece, index) => {
            // A heading that starts partway into a chunk stays in its text, so the chunk reads in order.
            const labelled = index === 0 && sectionHeading !== undefined ? `${sectionHeading}: ${piece}` : piece;
            if (current.length > 0 && current.length + 2 + labelled.length > size) close();
            if (current.length === 0) {
                heading = sectionHeading;
                current = piece;
                return;
            }
            current = `${current}\n\n${labelled}`;
        });
    }
    close();
    return chunks;
};

const sectionsOf = (entry: EmbeddingsEntry): readonly EmbeddingsSection[] => [
    ...(entry.text === undefined
        ? []
        : [
              {
                  text: entry.text,
              },
          ]),
    ...(entry.sections ?? []),
];

const hashOf = async (value: string): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const embeddingInputOf = (title: string, chunk: EmbeddingsChunk): string =>
    [title, chunk.heading, chunk.text].filter((part) => part !== undefined && part.length > 0).join('\n\n');

const checkEmbedder = (embedder: Embedder): void => {
    if (!embedder.model) throw new Error('The embedder needs a `model`.');
    if (!Number.isInteger(embedder.dimensions) || embedder.dimensions < 1) {
        throw new Error(`The embedder's \`dimensions\` is a whole number above 0. Got ${embedder.dimensions}.`);
    }
    if (embedder.maxBatchSize !== undefined && (!Number.isInteger(embedder.maxBatchSize) || embedder.maxBatchSize < 1)) {
        throw new Error(`The embedder's \`maxBatchSize\` is a whole number above 0. Got ${embedder.maxBatchSize}.`);
    }
};

const checkFields = (key: string, fields: EmbeddingsFields): void => {
    for (const [name, kind] of Object.entries(fields)) {
        if (!FIELD_NAME.test(name)) {
            throw new Error(`\`embeddings.${key}\` declares the field '${name}'. A field name is letters and digits, like \`venue\`.`);
        }
        if (!FIELD_KINDS.includes(kind)) {
            throw new Error(`\`embeddings.${key}\` declares the field '${name}' as '${kind}'. Use one of ${FIELD_KINDS.join(', ')}.`);
        }
    }
};

const checkEntryKey = (entry: { namespace: string; key: string; revision?: number }): void => {
    if (!entry.namespace) throw new Error('An entry needs a `namespace`.');
    if (!entry.key) throw new Error(`An entry in '${entry.namespace}' needs a \`key\`.`);
    if (entry.revision !== undefined && !Number.isSafeInteger(entry.revision)) {
        throw new Error(`The revision of '${entry.namespace}/${entry.key}' is a whole number. Got ${entry.revision}.`);
    }
};

const isOfKind = (value: unknown, kind: EmbeddingsFieldKind): boolean => {
    if (kind === 'text') return typeof value === 'string';
    if (kind === 'texts') return Array.isArray(value) && value.every((item) => typeof item === 'string');
    if (kind === 'number') return typeof value === 'number' && Number.isFinite(value);
    return typeof value === 'boolean';
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const conditionOf = (name: string, kind: EmbeddingsFieldKind, filter: unknown): EmbeddingsCondition | undefined => {
    if (kind === 'text') {
        if (typeof filter === 'string') {
            return {
                field: name,
                kind,
                in: [filter],
            };
        }
        if (isRecord(filter) && Array.isArray(filter.in) && filter.in.length > 0 && filter.in.every((item) => typeof item === 'string')) {
            return {
                field: name,
                kind,
                in: [...(filter.in as string[])],
            };
        }
        return undefined;
    }
    if (kind === 'texts') {
        if (isRecord(filter) && typeof filter.contains === 'string') {
            return {
                field: name,
                kind,
                containsAny: [filter.contains],
            };
        }
        if (
            isRecord(filter) &&
            Array.isArray(filter.containsAny) &&
            filter.containsAny.length > 0 &&
            filter.containsAny.every((item) => typeof item === 'string')
        ) {
            return {
                field: name,
                kind,
                containsAny: [...(filter.containsAny as string[])],
            };
        }
        return undefined;
    }
    if (kind === 'number') {
        if (isFiniteNumber(filter)) {
            return {
                field: name,
                kind,
                gte: filter,
                lte: filter,
            };
        }
        if (!isRecord(filter) || Object.keys(filter).length === 0) return undefined;
        const range: { gt?: number; gte?: number; lt?: number; lte?: number } = {};
        for (const [bound, value] of Object.entries(filter)) {
            if (!(RANGE_BOUNDS as readonly string[]).includes(bound) || !isFiniteNumber(value)) return undefined;
            range[bound as (typeof RANGE_BOUNDS)[number]] = value;
        }
        return {
            field: name,
            kind,
            ...range,
        };
    }
    if (typeof filter === 'boolean') {
        return {
            field: name,
            kind,
            equals: filter,
        };
    }
    return undefined;
};

const resultsOf = (matches: readonly EmbeddingsStoreMatch[], limit: number): EmbeddingsResult[] => {
    const results = new Map<string, EmbeddingsResult>();
    for (const match of matches) {
        const id = JSON.stringify([match.namespace, match.key, match.locale ?? '']);
        let result = results.get(id);
        if (!result) {
            if (results.size === limit) continue;
            result = {
                namespace: match.namespace,
                key: match.key,
                ...(match.locale === undefined
                    ? {}
                    : {
                          locale: match.locale,
                      }),
                title: match.title,
                ...(match.revision === undefined
                    ? {}
                    : {
                          revision: match.revision,
                      }),
                fields: match.fields,
                score: match.score,
                chunks: [],
            };
            results.set(id, result);
        }
        if (result.chunks.length === CHUNKS_PER_RESULT) continue;
        result.chunks.push({
            position: match.position,
            ...(match.heading === undefined
                ? {}
                : {
                      heading: match.heading,
                  }),
            text: match.text,
        });
    }
    return [...results.values()];
};

/**
 * Builds the `embeddings` for one key, for use outside a Kizuna.js api, like in a script.
 *
 * @example
 * const content = createEmbeddings(
 *     {
 *         store: memoryStore(),
 *     },
 *     'content'
 * );
 */
export const createEmbeddings = <Fields extends EmbeddingsFields = EmbeddingsFields>(
    config: EmbeddingsConfig<Fields>,
    key: string = 'default'
): Embeddings<Fields> => {
    if (!KEY.test(key)) {
        throw new Error(`An \`embeddings\` key is camelCase letters and digits, like \`content\`. Got '${key}'.`);
    }
    const { store, embedder } = config;
    if (!store || typeof store.search !== 'function') {
        throw new Error(`\`embeddings.${key}\` needs a \`store\`, like \`pgvectorStore({ pool })\` from \`@kizunajs/pgvector\`.`);
    }
    if (embedder) checkEmbedder(embedder);
    if (config.chunkSize !== undefined) checkChunkSize(config.chunkSize);
    const fields: EmbeddingsFields = config.fields ?? {};
    checkFields(key, fields);
    store.claim?.(key);
    const batchSize = embedder?.maxBatchSize ?? DEFAULT_BATCH_SIZE;

    let ready: Promise<void> | undefined;
    const prepare = (): Promise<void> =>
        (ready ??= Promise.resolve(
            store.prepare?.({
                dimensions: embedder?.dimensions,
                fields,
            })
        ).catch((error: unknown) => {
            ready = undefined;
            throw error;
        }));

    const fieldValuesOf = (entry: EmbeddingsEntry<Fields>): Record<string, FieldValue> => {
        const values: Record<string, FieldValue> = {};
        for (const [name, value] of Object.entries(entry.fields ?? {})) {
            if (value === undefined) continue;
            const kind = fields[name];
            if (kind === undefined) {
                throw new Error(`'${entry.namespace}/${entry.key}' has the field '${name}', which \`embeddings.${key}\` does not declare.`);
            }
            if (!isOfKind(value, kind)) {
                throw new Error(
                    `'${entry.namespace}/${entry.key}' has '${name}' as ${JSON.stringify(value)}, and '${name}' is declared as '${kind}'.`
                );
            }
            values[name] = value as FieldValue;
        }
        return values;
    };

    const conditionsOf = (where: EmbeddingsWhere<Fields> | undefined): EmbeddingsCondition[] =>
        Object.entries(where ?? {}).flatMap(([name, filter]) => {
            if (filter === undefined) return [];
            const kind = fields[name];
            if (kind === undefined) throw new Error(`A search filters on '${name}', which \`embeddings.${key}\` does not declare.`);
            const condition = conditionOf(name, kind, filter);
            if (!condition) {
                throw new Error(`A search filters '${name}' with ${JSON.stringify(filter)}, which does not fit its kind '${kind}'.`);
            }
            return [condition];
        });

    const chunksFor = (entry: EmbeddingsEntry<Fields>): EmbeddingsChunk[] => {
        if (!config.chunk) return chunksOf(sectionsOf(entry), config.chunkSize);
        return config
            .chunk(entry)
            .map((section) => ({
                heading: section.heading?.trim() || undefined,
                text: section.text.trim(),
            }))
            .filter((section) => section.text.length > 0)
            .map((section, position) => ({
                position,
                ...(section.heading === undefined
                    ? {}
                    : {
                          heading: section.heading,
                      }),
                text: section.text,
            }));
    };

    const embed = async (values: string[], kind: 'document' | 'query'): Promise<number[][]> => {
        const vectors: number[][] = [];
        for (let start = 0; start < values.length; start += batchSize) {
            const batch = values.slice(start, start + batchSize);
            const embedded = await embedder!.embed(batch, kind);
            if (embedded.length !== batch.length) {
                throw new Error(`The embedder returned ${embedded.length} embeddings for ${batch.length} values.`);
            }
            for (const vector of embedded) {
                if (vector.length !== embedder!.dimensions || !vector.every(Number.isFinite)) {
                    throw new Error(
                        `The embedder returned an embedding of ${vector.length} numbers, and \`dimensions\` says ${embedder!.dimensions}.`
                    );
                }
                vectors.push(vector);
            }
        }
        return vectors;
    };

    const add = async (entry: EmbeddingsEntry<Fields>): Promise<{ status: EmbeddingsAddStatus }> => {
        checkEntryKey(entry);
        const values = fieldValuesOf(entry);
        await prepare();
        const chunks = chunksFor(entry);
        const inputs = chunks.map((chunk) => embeddingInputOf(entry.title, chunk));
        const hashes = await Promise.all(inputs.map(hashOf));
        const entryHash = await hashOf(
            JSON.stringify([
                entry.title,
                embedder?.model ?? null,
                Object.entries(values).sort(([first], [second]) => first.localeCompare(second)),
                hashes,
            ])
        );
        let embeddings: (number[] | undefined)[] = chunks.map(() => undefined);
        if (embedder && chunks.length > 0) {
            const known = await store.embeddingsOf(entry, embedder.model);
            const missing = hashes.flatMap((hash, position) => (known.has(hash) ? [] : [position]));
            const fresh = await embed(
                missing.map((position) => inputs[position]!),
                'document'
            );
            missing.forEach((position, order) => known.set(hashes[position]!, fresh[order]!));
            embeddings = hashes.map((hash) => known.get(hash));
        }
        const status = await store.write(
            {
                namespace: entry.namespace,
                key: entry.key,
                ...(entry.locale === undefined
                    ? {}
                    : {
                          locale: entry.locale,
                      }),
                ...(entry.revision === undefined
                    ? {}
                    : {
                          revision: entry.revision,
                      }),
                title: entry.title,
                hash: entryHash,
                fields: values,
            },
            chunks.map((chunk) => ({
                ...chunk,
                hash: hashes[chunk.position]!,
                ...(embeddings[chunk.position] === undefined
                    ? {}
                    : {
                          embedding: embeddings[chunk.position],
                      }),
            })),
            embedder?.model
        );
        return {
            status,
        };
    };

    const remove = async (entry: EmbeddingsEntryKey): Promise<void> => {
        checkEntryKey(entry);
        await prepare();
        await store.delete(entry);
    };

    const search = async (search: EmbeddingsSearch<Fields>): Promise<EmbeddingsResult<Fields>[]> => {
        const text = search.query.trim();
        const limit = search.limit ?? DEFAULT_LIMIT;
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
            throw new Error(`A search's \`limit\` is a whole number from 1 to ${MAX_LIMIT}. Got ${limit}.`);
        }
        const conditions = conditionsOf(search.where);
        if (text.length === 0) return [];
        await prepare();
        const matches = await store.search({
            text,
            ...(embedder
                ? {
                      embedding: (await embed([text], 'query'))[0],
                      model: embedder.model,
                  }
                : {}),
            ...(search.namespaces === undefined
                ? {}
                : {
                      namespaces: search.namespaces,
                  }),
            ...(search.locale === undefined
                ? {}
                : {
                      locale: search.locale,
                  }),
            conditions,
            candidates: Math.max(CANDIDATES, limit * CHUNKS_PER_RESULT),
        });
        return resultsOf(matches, limit) as EmbeddingsResult<Fields>[];
    };

    const entries = (options: { namespace: string; locale?: string }): AsyncIterable<IndexedEntry> => ({
        [Symbol.asyncIterator]: async function* () {
            await prepare();
            yield* store.entries(options);
        },
    });

    const prune = async (options: { deletedBefore: Date }): Promise<number> => {
        await prepare();
        return store.prune(options);
    };

    return {
        add,
        delete: remove,
        search,
        entries,
        prune,
    };
};
