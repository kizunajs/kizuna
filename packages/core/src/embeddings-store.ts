import type { EmbeddingsAddStatus, EmbeddingsChunk, EmbeddingsEntryKey, EmbeddingsFields } from './embeddings.js';

/**
 * A chunk as a store keeps it.
 */
export interface StoredChunk extends EmbeddingsChunk {
    /**
     * A hash of the chunk's text, so an unchanged chunk keeps its embedding.
     */
    hash: string;
    /**
     * The chunk's embedding, when there is an embedder.
     */
    embedding?: number[];
}

/**
 * An entry as a store keeps it, without its text.
 */
export interface StoredEntry {
    namespace: string;
    key: string;
    locale?: string;
    revision?: number;
    title: string;
    /**
     * A hash of everything the entry holds, so an unchanged entry is skipped.
     */
    hash: string;
    fields: Readonly<Record<string, string | readonly string[] | number | boolean>>;
}

/**
 * One field filter, checked against the declared fields before it reaches a store.
 */
export type EmbeddingsCondition =
    | {
          field: string;
          kind: 'text';
          /**
           * The values the field may have.
           */
          in: readonly string[];
      }
    | {
          field: string;
          kind: 'texts';
          /**
           * The values the field's list must hold at least one of.
           */
          containsAny: readonly string[];
      }
    | {
          field: string;
          kind: 'number';
          gt?: number;
          gte?: number;
          lt?: number;
          lte?: number;
      }
    | {
          field: string;
          kind: 'boolean';
          equals: boolean;
      };

/**
 * What a store is asked to find.
 */
export interface EmbeddingsStoreSearch {
    /**
     * The question, for keyword search.
     */
    text: string;
    /**
     * The question's embedding, for search by meaning.
     */
    embedding?: number[];
    /**
     * The model that made `embedding`. Only chunks embedded by this model are compared with it.
     */
    model?: string;
    namespaces?: readonly string[];
    locale?: string;
    /**
     * Filters every chunk must pass, in both kinds of search.
     */
    conditions: readonly EmbeddingsCondition[];
    /**
     * How many chunks to take from each kind of search before they are merged.
     */
    candidates: number;
}

/**
 * A chunk a store found, with its entry's title and fields.
 */
export interface EmbeddingsStoreMatch extends EmbeddingsChunk {
    namespace: string;
    key: string;
    locale?: string;
    title: string;
    revision?: number;
    fields: Readonly<Record<string, string | readonly string[] | number | boolean>>;
    /**
     * How well the chunk matched. Higher is better, within this search only.
     */
    score: number;
}

/**
 * An entry the index holds, as `entries` lists it.
 */
export interface IndexedEntry {
    namespace: string;
    key: string;
    locale?: string;
    revision?: number;
    /**
     * The model that embedded the entry, or `undefined` without an embedder.
     */
    model?: string;
    /**
     * When the entry last changed in the index.
     */
    indexedAt: Date;
}

/**
 * Where an `embeddings` key keeps its entries. Every store passes `testEmbeddingsStore`.
 */
export interface EmbeddingsStore {
    /**
     * The store's name, for error messages.
     */
    name: string;
    /**
     * Called with each key the store is used under, when the config is assembled. Throws when two keys would share
     * its entries.
     */
    claim?: (key: string) => void;
    /**
     * Prepares the store before its first use.
     */
    prepare?: (settings: { dimensions: number | undefined; fields: EmbeddingsFields }) => Promise<void> | void;
    /**
     * Returns the embeddings an entry already has from this model, by chunk hash.
     */
    embeddingsOf: (entry: EmbeddingsEntryKey, model: string) => Promise<Map<string, number[]>>;
    /**
     * Writes an entry and its chunks, unless the index holds a newer revision or the same entry.
     */
    write: (entry: StoredEntry, chunks: readonly StoredChunk[], model: string | undefined) => Promise<EmbeddingsAddStatus>;
    /**
     * Deletes an entry. With a revision, it remembers the revision so an older add is skipped.
     */
    delete: (entry: EmbeddingsEntryKey) => Promise<void>;
    /**
     * Returns the best chunks, best first.
     */
    search: (search: EmbeddingsStoreSearch) => Promise<EmbeddingsStoreMatch[]>;
    /**
     * Lists the entries in a namespace, in key order, without deleted ones.
     */
    entries: (options: { namespace: string; locale?: string }) => AsyncIterable<IndexedEntry>;
    /**
     * Forgets deleted entries deleted before a time, and returns how many.
     */
    prune: (options: { deletedBefore: Date }) => Promise<number>;
}

/**
 * Defines a store for `embeddings`.
 *
 * @example
 * export const sqliteStore = (database: Database) =>
 *     defineEmbeddingsStore({
 *         name: 'sqlite',
 *         embeddingsOf: async (entry, model) => new Map(),
 *         write: async (entry, chunks, model) => 'written',
 *         delete: async (entry) => {},
 *         search: async (search) => [],
 *         entries: async function* (options) {},
 *         prune: async (options) => 0,
 *     });
 */
export const defineEmbeddingsStore = (definition: EmbeddingsStore): EmbeddingsStore => {
    if (!definition.name) throw new Error('defineEmbeddingsStore needs a `name`.');
    return definition;
};

/**
 * Merges keyword and meaning results by position. A chunk scores 1 / (60 + its position) in each list, so a chunk
 * both lists rank well beats one that only one list ranks first.
 */
const RANK_OFFSET = 60;

const passesConditions = (
    fields: Readonly<Record<string, string | readonly string[] | number | boolean>>,
    conditions: readonly EmbeddingsCondition[]
): boolean =>
    conditions.every((condition) => {
        const value = fields[condition.field];
        if (condition.kind === 'text') return typeof value === 'string' && condition.in.includes(value);
        if (condition.kind === 'texts') return Array.isArray(value) && value.some((item) => condition.containsAny.includes(item));
        if (condition.kind === 'boolean') return value === condition.equals;
        if (typeof value !== 'number') return false;
        return (
            (condition.gt === undefined || value > condition.gt) &&
            (condition.gte === undefined || value >= condition.gte) &&
            (condition.lt === undefined || value < condition.lt) &&
            (condition.lte === undefined || value <= condition.lte)
        );
    });

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const cosineOf = (first: readonly number[], second: readonly number[]): number => {
    let dot = 0;
    let firstLength = 0;
    let secondLength = 0;
    for (let index = 0; index < first.length; index += 1) {
        dot += first[index]! * second[index]!;
        firstLength += first[index]! * first[index]!;
        secondLength += second[index]! * second[index]!;
    }
    return firstLength === 0 || secondLength === 0 ? 0 : dot / Math.sqrt(firstLength * secondLength);
};

interface MemoryEntry {
    entry: StoredEntry;
    model: string | undefined;
    deletedAt: Date | undefined;
    indexedAt: Date;
    chunks: {
        chunk: StoredChunk;
        words: Set<string>;
    }[];
}

/**
 * Keeps entries in memory, for tests. Keyword search matches whole words only.
 *
 * @example
 * export const embeddings = k.embeddings({
 *     content: {
 *         store: memoryStore(),
 *     },
 * });
 */
export const memoryStore = (): EmbeddingsStore => {
    const entries = new Map<string, MemoryEntry>();
    const idOf = (entry: { namespace: string; key: string; locale?: string }): string =>
        JSON.stringify([entry.namespace, entry.key, entry.locale ?? '']);

    const write = async (entry: StoredEntry, chunks: readonly StoredChunk[], model: string | undefined): Promise<EmbeddingsAddStatus> => {
        const stored = entries.get(idOf(entry));
        if (stored && entry.revision !== undefined && stored.entry.revision !== undefined) {
            const newer = stored.deletedAt ? stored.entry.revision >= entry.revision : stored.entry.revision > entry.revision;
            if (newer) return 'stale';
        }
        if (stored && !stored.deletedAt && stored.entry.hash === entry.hash) {
            stored.entry = {
                ...stored.entry,
                ...(entry.revision === undefined
                    ? {}
                    : {
                          revision: entry.revision,
                      }),
            };
            return 'unchanged';
        }
        entries.set(idOf(entry), {
            entry,
            model,
            deletedAt: undefined,
            indexedAt: new Date(),
            chunks: chunks.map((chunk) => ({
                chunk,
                words: new Set(wordsOf([entry.title, chunk.heading ?? '', chunk.text].join(' '))),
            })),
        });
        return 'written';
    };

    const remove = async (entry: EmbeddingsEntryKey): Promise<void> => {
        const targets = [...entries.values()].filter(
            (stored) =>
                stored.entry.namespace === entry.namespace &&
                stored.entry.key === entry.key &&
                (entry.locale === undefined || (stored.entry.locale ?? '') === entry.locale)
        );
        if (entry.revision === undefined) {
            for (const stored of targets) entries.delete(idOf(stored.entry));
            return;
        }
        if (targets.length === 0 && entry.locale !== undefined) {
            entries.set(idOf(entry), {
                entry: {
                    namespace: entry.namespace,
                    key: entry.key,
                    locale: entry.locale,
                    revision: entry.revision,
                    title: '',
                    hash: '',
                    fields: {},
                },
                model: undefined,
                deletedAt: new Date(),
                indexedAt: new Date(),
                chunks: [],
            });
            return;
        }
        for (const stored of targets) {
            if (stored.entry.revision !== undefined && stored.entry.revision > entry.revision) continue;
            stored.entry = {
                ...stored.entry,
                revision: entry.revision,
                hash: '',
            };
            stored.deletedAt = new Date();
            stored.chunks = [];
        }
    };

    const search = async (search: EmbeddingsStoreSearch) => {
        const candidates = [...entries.values()]
            .filter(
                (stored) =>
                    !stored.deletedAt &&
                    (search.namespaces === undefined || search.namespaces.includes(stored.entry.namespace)) &&
                    (search.locale === undefined || stored.entry.locale === search.locale) &&
                    passesConditions(stored.entry.fields, search.conditions)
            )
            .flatMap((stored) =>
                stored.chunks.map((chunk) => ({
                    stored,
                    chunk,
                }))
            );
        const queryWords = wordsOf(search.text);
        const keyword = candidates
            .map((candidate) => ({
                candidate,
                relevance: queryWords.filter((word) => candidate.chunk.words.has(word)).length,
            }))
            .filter((ranked) => ranked.relevance > 0)
            .sort((first, second) => second.relevance - first.relevance)
            .slice(0, search.candidates)
            .map((ranked) => ranked.candidate);
        const meaning =
            search.embedding === undefined
                ? []
                : candidates
                      .filter((candidate) => candidate.stored.model === search.model && candidate.chunk.chunk.embedding !== undefined)
                      .map((candidate) => ({
                          candidate,
                          similarity: cosineOf(search.embedding!, candidate.chunk.chunk.embedding!),
                      }))
                      .sort((first, second) => second.similarity - first.similarity)
                      .slice(0, search.candidates)
                      .map((ranked) => ranked.candidate);

        const scores = new Map<(typeof candidates)[number], number>();
        for (const ranking of [keyword, meaning]) {
            ranking.forEach((candidate, index) => {
                scores.set(candidate, (scores.get(candidate) ?? 0) + 1 / (RANK_OFFSET + index + 1));
            });
        }
        return [...scores]
            .sort((first, second) => second[1] - first[1])
            .map(([{ stored, chunk }, score]) => ({
                namespace: stored.entry.namespace,
                key: stored.entry.key,
                ...(stored.entry.locale === undefined
                    ? {}
                    : {
                          locale: stored.entry.locale,
                      }),
                title: stored.entry.title,
                ...(stored.entry.revision === undefined
                    ? {}
                    : {
                          revision: stored.entry.revision,
                      }),
                fields: stored.entry.fields,
                position: chunk.chunk.position,
                ...(chunk.chunk.heading === undefined
                    ? {}
                    : {
                          heading: chunk.chunk.heading,
                      }),
                text: chunk.chunk.text,
                score,
            }));
    };

    return defineEmbeddingsStore({
        name: 'memory',
        embeddingsOf: async (entry, model) => {
            const stored = entries.get(idOf(entry));
            if (!stored || stored.model !== model) return new Map();
            return new Map(stored.chunks.flatMap(({ chunk }) => (chunk.embedding === undefined ? [] : [[chunk.hash, chunk.embedding]])));
        },
        write,
        delete: remove,
        search,
        entries: async function* (options) {
            const listed = [...entries.values()]
                .filter(
                    (stored) =>
                        !stored.deletedAt &&
                        stored.entry.namespace === options.namespace &&
                        (options.locale === undefined || stored.entry.locale === options.locale)
                )
                .sort((first, second) =>
                    first.entry.key === second.entry.key
                        ? (first.entry.locale ?? '').localeCompare(second.entry.locale ?? '')
                        : first.entry.key < second.entry.key
                          ? -1
                          : 1
                );
            for (const stored of listed) {
                yield {
                    namespace: stored.entry.namespace,
                    key: stored.entry.key,
                    ...(stored.entry.locale === undefined
                        ? {}
                        : {
                              locale: stored.entry.locale,
                          }),
                    ...(stored.entry.revision === undefined
                        ? {}
                        : {
                              revision: stored.entry.revision,
                          }),
                    ...(stored.model === undefined
                        ? {}
                        : {
                              model: stored.model,
                          }),
                    indexedAt: stored.indexedAt,
                };
            }
        },
        prune: async ({ deletedBefore }) => {
            let pruned = 0;
            for (const [id, stored] of entries) {
                if (stored.deletedAt && stored.deletedAt < deletedBefore) {
                    entries.delete(id);
                    pruned += 1;
                }
            }
            return pruned;
        },
    });
};
