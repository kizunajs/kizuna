import {
    defineEmbeddingsStore,
    type EmbeddingsAddStatus,
    type EmbeddingsCondition,
    type EmbeddingsEntryKey,
    type EmbeddingsFields,
    type EmbeddingsStore,
    type EmbeddingsStoreMatch,
    type EmbeddingsStoreSearch,
    type IndexedEntry,
    type StoredChunk,
    type StoredEntry,
} from 'kizunajs';
import { textSearchConfigOf } from './text-search.js';

/**
 * A database connection that runs a statement with parameters.
 */
export interface PgvectorQueryable {
    query: (
        text: string,
        values?: unknown[]
    ) => Promise<{
        rows: unknown[];
    }>;
}

/**
 * A node-postgres `Pool`, a PGlite database, or anything else that runs statements and opens transactions.
 */
export type PgvectorPool = PgvectorQueryable &
    (
        | {
              connect: () => Promise<
                  PgvectorQueryable & {
                      release: () => void;
                  }
              >;
          }
        | {
              transaction: <Result>(callback: (transaction: PgvectorQueryable) => Promise<Result>) => Promise<Result>;
          }
    );

/**
 * Where entries are kept in Postgres.
 */
export interface PgvectorStoreOptions {
    /**
     * The connection to Postgres, like a node-postgres `Pool` or a PGlite database.
     */
    pool: PgvectorPool;
    /**
     * The table chunks are kept in. Entries are kept in the same name with `_entries` added. Two keys on one database
     * need different tables.
     *
     * @default 'kizuna_embeddings'
     *
     * @example
     * table: 'kizuna_image_embeddings',
     */
    table?: string;
    /**
     * The text search configuration for a locale, where the built-in choice is wrong or missing.
     *
     * @example
     * textSearch: {
     *     nb: 'norwegian_unaccent',
     * },
     */
    textSearch?: Readonly<Record<string, string>>;
}

interface ChunkRow {
    namespace: string;
    key: string;
    locale: string;
    position: number;
    title: string;
    revision: string | null;
    heading: string | null;
    content: string;
    fields: Record<string, string | string[] | number | boolean>;
    score: number;
}

interface EntryRow {
    locale: string;
    revision: string | null;
    hash: string;
    deleted_at: unknown;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]*$/;
const MAX_HALFVEC_DIMENSIONS = 4000;
const MIN_PGVECTOR_VERSION = [0, 8, 0];
const MAX_EF_SEARCH = 1000;
const ENTRIES_PAGE = 500;

/**
 * Merges keyword and meaning results by position. A chunk scores 1 / (60 + its position) in each list, so a chunk
 * both lists rank well beats one that only one list ranks first.
 */
const RANK_OFFSET = 60;

/**
 * Which key uses each table, per connection, so two keys never share one.
 */
const claimedTables = new WeakMap<PgvectorPool, Map<string, string>>();

const vectorTextOf = (vector: readonly number[]): string => `[${vector.join(',')}]`;

const revisionOf = (revision: string | null): number | undefined => (revision === null ? undefined : Number(revision));

const isOlderVersion = (version: string, minimum: readonly number[]): boolean => {
    const parts = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
    for (let index = 0; index < minimum.length; index += 1) {
        const part = parts[index] ?? 0;
        if (part !== minimum[index]) return part < minimum[index]!;
    }
    return false;
};

/**
 * Keeps entries in Postgres, searched by keyword and, with pgvector, by meaning.
 *
 * @example
 * export const embeddings = k.embeddings({
 *     content: {
 *         store: pgvectorStore({
 *             pool,
 *         }),
 *         embedder,
 *     },
 * });
 */
export const pgvectorStore = (options: PgvectorStoreOptions): EmbeddingsStore => {
    const { pool } = options;
    if (!('transaction' in pool) && !('connect' in pool)) {
        throw new Error('The pgvector store needs a pool that opens transactions, like a node-postgres `Pool` or PGlite.');
    }
    const tableName = options.table ?? 'kizuna_embeddings';
    if (!IDENTIFIER.test(tableName)) {
        throw new Error(`The pgvector store's \`table\` is lowercase letters, digits and underscores. Got '${tableName}'.`);
    }
    const chunksTable = `"${tableName}"`;
    const entriesTable = `"${tableName}_entries"`;
    let embeds = false;
    let claimedBy: string | undefined;

    const configOf = (locale: string | undefined): string => textSearchConfigOf(locale, options.textSearch);

    const inTransaction = async <Result>(work: (connection: PgvectorQueryable) => Promise<Result>): Promise<Result> => {
        if ('transaction' in pool) return pool.transaction(work);
        const client = await pool.connect();
        try {
            await client.query('begin');
            const result = await work(client);
            await client.query('commit');
            return result;
        } catch (error) {
            await client.query('rollback').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    };

    const lockEntry = (connection: PgvectorQueryable, entry: { namespace: string; key: string }): Promise<unknown> =>
        connection.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
            JSON.stringify([tableName, entry.namespace, entry.key]),
        ]);

    const claim = (key: string): void => {
        if (claimedBy !== undefined && claimedBy !== key) {
            throw new Error(
                `\`embeddings.${claimedBy}\` and \`embeddings.${key}\` share one pgvector store. Give each its own \`pgvectorStore\`.`
            );
        }
        const claims = claimedTables.get(pool) ?? new Map<string, string>();
        claimedTables.set(pool, claims);
        const holder = claims.get(tableName);
        if (holder !== undefined && holder !== key) {
            throw new Error(
                `\`embeddings.${holder}\` and \`embeddings.${key}\` both use the table ${chunksTable}. Give one of them its own \`table\`.`
            );
        }
        claims.set(tableName, key);
        claimedBy = key;
    };

    const prepare = async ({ dimensions, fields }: { dimensions: number | undefined; fields: EmbeddingsFields }): Promise<void> => {
        if (dimensions !== undefined && dimensions > MAX_HALFVEC_DIMENSIONS) {
            throw new Error(
                `pgvector indexes embeddings of up to ${MAX_HALFVEC_DIMENSIONS} numbers, and the embedder makes ${dimensions}.`
            );
        }
        for (const [locale, config] of Object.entries(options.textSearch ?? {})) {
            try {
                await pool.query('select $1::regconfig', [textSearchConfigOf(locale, options.textSearch)]);
            } catch (error) {
                throw new Error(
                    `The text search configuration '${config}' for '${locale}' is not in the database. Create it, or name one that is.`,
                    {
                        cause: error,
                    }
                );
            }
        }
        await pool.query(`create table if not exists ${entriesTable} (
            namespace text not null,
            key text not null,
            locale text not null default '',
            revision bigint,
            hash text not null,
            title text not null,
            model text,
            deleted_at timestamptz,
            indexed_at timestamptz not null default now(),
            primary key (namespace, key, locale)
        )`);
        await pool.query(`create table if not exists ${chunksTable} (
            namespace text not null,
            key text not null,
            locale text not null default '',
            position integer not null,
            heading text,
            content text not null,
            hash text not null,
            fields jsonb not null default '{}',
            language regconfig not null,
            search tsvector not null,
            model text,
            primary key (namespace, key, locale, position),
            foreign key (namespace, key, locale) references ${entriesTable} (namespace, key, locale) on delete cascade
        )`);
        await pool.query(`create index if not exists "${tableName}_search" on ${chunksTable} using gin (search)`);
        await pool.query(`create index if not exists "${tableName}_fields" on ${chunksTable} using gin (fields jsonb_path_ops)`);
        for (const [name, kind] of Object.entries(fields)) {
            if (kind !== 'number') continue;
            if (!FIELD_NAME.test(name)) throw new Error(`'${name}' is not a field name the pgvector store can index.`);
            await pool.query(
                `create index if not exists "${tableName}_field_${name.toLowerCase()}" on ${chunksTable} (((fields ->> '${name}')::numeric))`
            );
        }
        if (dimensions === undefined) return;

        try {
            await pool.query('create extension if not exists vector');
        } catch (error) {
            throw new Error(
                'An embedder needs the pgvector extension, and it could not be turned on. Turn on `vector` in your database, or run `create extension vector` as a user allowed to.',
                {
                    cause: error,
                }
            );
        }
        const version = (
            (await pool.query(`select extversion from pg_extension where extname = 'vector'`)).rows[0] as
                | {
                      extversion: string;
                  }
                | undefined
        )?.extversion;
        if (version !== undefined && isOlderVersion(version, MIN_PGVECTOR_VERSION)) {
            throw new Error(`The pgvector store needs pgvector 0.8 or newer, and the database has ${version}. Update the extension.`);
        }
        await pool.query(`alter table ${chunksTable} add column if not exists embedding halfvec(${dimensions})`);
        const column = (
            await pool.query(
                `select format_type(atttypid, atttypmod) as type from pg_attribute where attrelid = $1::regclass and attname = 'embedding'`,
                [chunksTable]
            )
        ).rows[0] as
            | {
                  type: string;
              }
            | undefined;
        const expected = `halfvec(${dimensions})`;
        if (column?.type !== expected) {
            throw new Error(
                `The table ${chunksTable} keeps embeddings as ${column?.type ?? 'nothing'}, and the embedder makes ${expected}. Drop the old ones with \`alter table ${chunksTable} drop column embedding\`, then add every entry again.`
            );
        }
        await pool.query(`create index if not exists "${tableName}_embedding" on ${chunksTable} using hnsw (embedding halfvec_cosine_ops)`);
        embeds = true;
    };

    const embeddingsOf = async (entry: EmbeddingsEntryKey, model: string): Promise<Map<string, number[]>> => {
        const rows = (
            await pool.query(
                `select hash, embedding::text as embedding from ${chunksTable}
                where namespace = $1 and key = $2 and locale = $3 and model = $4 and embedding is not null`,
                [entry.namespace, entry.key, entry.locale ?? '', model]
            )
        ).rows as {
            hash: string;
            embedding: string;
        }[];
        return new Map(rows.map((row) => [row.hash, JSON.parse(row.embedding) as number[]]));
    };

    const write = (entry: StoredEntry, chunks: readonly StoredChunk[], model: string | undefined): Promise<EmbeddingsAddStatus> =>
        inTransaction(async (connection) => {
            const locale = entry.locale ?? '';
            await lockEntry(connection, entry);
            const stored = (
                await connection.query(
                    `select locale, revision::text as revision, hash, deleted_at from ${entriesTable} where namespace = $1 and key = $2 and locale = $3`,
                    [entry.namespace, entry.key, locale]
                )
            ).rows[0] as EntryRow | undefined;
            const storedRevision = stored ? revisionOf(stored.revision) : undefined;
            const deleted = stored !== undefined && stored.deleted_at !== null;
            if (entry.revision !== undefined && storedRevision !== undefined) {
                if (deleted ? storedRevision >= entry.revision : storedRevision > entry.revision) return 'stale';
            }
            if (stored && !deleted && stored.hash === entry.hash) {
                if (entry.revision !== undefined) {
                    await connection.query(`update ${entriesTable} set revision = $4 where namespace = $1 and key = $2 and locale = $3`, [
                        entry.namespace,
                        entry.key,
                        locale,
                        entry.revision,
                    ]);
                }
                return 'unchanged';
            }
            await connection.query(
                `insert into ${entriesTable} (namespace, key, locale, revision, hash, title, model, deleted_at, indexed_at)
                values ($1, $2, $3, $4, $5, $6, $7, null, now())
                on conflict (namespace, key, locale) do update set
                    revision = excluded.revision,
                    hash = excluded.hash,
                    title = excluded.title,
                    model = excluded.model,
                    deleted_at = null,
                    indexed_at = now()`,
                [entry.namespace, entry.key, locale, entry.revision ?? null, entry.hash, entry.title, model ?? null]
            );
            await connection.query(`delete from ${chunksTable} where namespace = $1 and key = $2 and locale = $3 and position >= $4`, [
                entry.namespace,
                entry.key,
                locale,
                chunks.length,
            ]);
            if (chunks.length === 0) return 'written';
            const withEmbeddings = embeds && chunks.every((chunk) => chunk.embedding !== undefined);
            await connection.query(
                `insert into ${chunksTable} (namespace, key, locale, position, heading, content, hash, fields, language, search, model${withEmbeddings ? ', embedding' : ''})
                select $1, $2, $3, incoming.position, incoming.heading, incoming.content, incoming.hash, $4::jsonb, $5::regconfig,
                    setweight(to_tsvector($5::regconfig, $6), 'A')
                    || setweight(to_tsvector($5::regconfig, coalesce(incoming.heading, '')), 'B')
                    || to_tsvector($5::regconfig, incoming.content),
                    $7${withEmbeddings ? ', incoming.embedding::halfvec' : ''}
                from unnest($8::integer[], $9::text[], $10::text[], $11::text[]${withEmbeddings ? ', $12::text[]' : ''})
                    as incoming(position, heading, content, hash${withEmbeddings ? ', embedding' : ''})
                on conflict (namespace, key, locale, position) do update set
                    heading = excluded.heading,
                    content = excluded.content,
                    hash = excluded.hash,
                    fields = excluded.fields,
                    language = excluded.language,
                    search = excluded.search,
                    model = excluded.model${withEmbeddings ? ',\n                    embedding = excluded.embedding' : ''}`,
                [
                    entry.namespace,
                    entry.key,
                    locale,
                    JSON.stringify(entry.fields),
                    configOf(entry.locale),
                    entry.title,
                    withEmbeddings ? (model ?? null) : null,
                    chunks.map((chunk) => chunk.position),
                    chunks.map((chunk) => chunk.heading ?? null),
                    chunks.map((chunk) => chunk.text),
                    chunks.map((chunk) => chunk.hash),
                    ...(withEmbeddings ? [chunks.map((chunk) => vectorTextOf(chunk.embedding!))] : []),
                ]
            );
            return 'written';
        });

    const remove = (entry: EmbeddingsEntryKey): Promise<void> =>
        inTransaction(async (connection) => {
            await lockEntry(connection, entry);
            const byLocale = entry.locale === undefined ? '' : ' and locale = $3';
            const keyValues = entry.locale === undefined ? [entry.namespace, entry.key] : [entry.namespace, entry.key, entry.locale];
            if (entry.revision === undefined) {
                await connection.query(`delete from ${entriesTable} where namespace = $1 and key = $2${byLocale}`, keyValues);
                return;
            }
            const rows = (
                await connection.query(
                    `select locale, revision::text as revision, hash, deleted_at from ${entriesTable} where namespace = $1 and key = $2${byLocale}`,
                    keyValues
                )
            ).rows as EntryRow[];
            if (rows.length === 0 && entry.locale !== undefined) {
                await connection.query(
                    `insert into ${entriesTable} (namespace, key, locale, revision, hash, title, deleted_at) values ($1, $2, $3, $4, '', '', now())`,
                    [entry.namespace, entry.key, entry.locale, entry.revision]
                );
                return;
            }
            for (const row of rows) {
                const storedRevision = revisionOf(row.revision);
                if (storedRevision !== undefined && storedRevision > entry.revision) continue;
                await connection.query(`delete from ${chunksTable} where namespace = $1 and key = $2 and locale = $3`, [
                    entry.namespace,
                    entry.key,
                    row.locale,
                ]);
                await connection.query(
                    `update ${entriesTable} set revision = $4, hash = '', deleted_at = now() where namespace = $1 and key = $2 and locale = $3`,
                    [entry.namespace, entry.key, row.locale, entry.revision]
                );
            }
        });

    const search = (search: EmbeddingsStoreSearch): Promise<EmbeddingsStoreMatch[]> =>
        inTransaction(async (connection) => {
            const values: unknown[] = [search.candidates];
            const parameter = (value: unknown): string => {
                values.push(value);
                return `$${values.length}`;
            };
            const filters = [
                ...(search.namespaces === undefined ? [] : [`namespace = any(${parameter([...search.namespaces])}::text[])`]),
                ...(search.locale === undefined ? [] : [`locale = ${parameter(search.locale)}`]),
                ...search.conditions.map((condition) => sqlOf(condition, parameter)),
            ]
                .map((filter) => ` and ${filter}`)
                .join('');

            const configs =
                search.locale === undefined
                    ? [
                          ...new Set(
                              (
                                  (
                                      await connection.query(
                                          `select distinct locale from ${entriesTable} where deleted_at is null${
                                              search.namespaces === undefined ? '' : ' and namespace = any($1::text[])'
                                          }`,
                                          search.namespaces === undefined ? [] : [[...search.namespaces]]
                                      )
                                  ).rows as {
                                      locale: string;
                                  }[]
                              ).map((row) => configOf(row.locale === '' ? undefined : row.locale))
                          ),
                      ]
                    : [configOf(search.locale)];
            // Each language stems the question its own way. Any stem may match, and more matches rank higher.
            const stemmed = (
                (
                    await connection.query(
                        'select config, tsvector_to_array(to_tsvector(config::regconfig, $1)) as stems from unnest($2::text[]) as config',
                        [search.text, configs]
                    )
                ).rows as {
                    config: string;
                    stems: string[];
                }[]
            ).filter((row) => row.stems.length > 0);
            const keywordQueries = stemmed.map((row) => ({
                config: parameter(row.config),
                query: `to_tsquery('simple', ${parameter(anyOf(row.stems))})`,
            }));
            const keywordMatch =
                keywordQueries.length === 0
                    ? 'false'
                    : `(${keywordQueries.map(({ config, query }) => `(language = ${config}::regconfig and search @@ ${query})`).join(' or ')})`;
            const keywordRank =
                keywordQueries.length === 0
                    ? '0'
                    : `ts_rank_cd(search, case language ${keywordQueries.map(({ config, query }) => `when ${config}::regconfig then ${query}`).join(' ')} end)`;

            const meaning =
                embeds && search.embedding !== undefined && search.model !== undefined
                    ? {
                          vector: parameter(vectorTextOf(search.embedding)),
                          model: parameter(search.model),
                      }
                    : undefined;
            if (meaning) {
                // Filters run after the vector index is scanned, so keep scanning until enough rows pass them.
                await connection.query(`set local hnsw.iterative_scan = relaxed_order`);
                await connection.query(`set local hnsw.ef_search = ${Math.min(MAX_EF_SEARCH, Math.max(40, search.candidates))}`);
            }

            const rows = (
                await connection.query(
                    `with keyword as (
                        select namespace, key, locale, position, row_number() over (order by relevance desc) as rank from (
                            select namespace, key, locale, position, ${keywordRank} as relevance
                            from ${chunksTable}
                            where ${keywordMatch}${filters}
                            order by relevance desc
                            limit $1
                        ) matched
                    ),
                    nearest as materialized (
                        ${
                            meaning
                                ? `select namespace, key, locale, position, embedding <=> ${meaning.vector}::halfvec as distance
                        from ${chunksTable}
                        where model = ${meaning.model} and embedding is not null${filters}
                        order by embedding <=> ${meaning.vector}::halfvec
                        limit $1`
                                : `select null::text as namespace, null::text as key, null::text as locale, null::integer as position, null::float8 as distance where false`
                        }
                    ),
                    meaning as (
                        select namespace, key, locale, position, row_number() over (order by distance) as rank from nearest
                    ),
                    fused as (
                        select
                            coalesce(keyword.namespace, meaning.namespace) as namespace,
                            coalesce(keyword.key, meaning.key) as key,
                            coalesce(keyword.locale, meaning.locale) as locale,
                            coalesce(keyword.position, meaning.position) as position,
                            coalesce(1.0 / (${RANK_OFFSET} + keyword.rank), 0) + coalesce(1.0 / (${RANK_OFFSET} + meaning.rank), 0) as score
                        from keyword
                        full outer join meaning
                            on meaning.namespace = keyword.namespace
                            and meaning.key = keyword.key
                            and meaning.locale = keyword.locale
                            and meaning.position = keyword.position
                    )
                    select chunk.namespace, chunk.key, chunk.locale, chunk.position, entry.title, entry.revision::text as revision, chunk.heading, chunk.content, chunk.fields,
                        fused.score::float8 as score
                    from fused
                    join ${chunksTable} chunk
                        on chunk.namespace = fused.namespace
                        and chunk.key = fused.key
                        and chunk.locale = fused.locale
                        and chunk.position = fused.position
                    join ${entriesTable} entry
                        on entry.namespace = chunk.namespace
                        and entry.key = chunk.key
                        and entry.locale = chunk.locale
                    order by fused.score desc, chunk.namespace, chunk.key, chunk.position`,
                    values
                )
            ).rows as ChunkRow[];

            return rows.map((row) => {
                const revision = revisionOf(row.revision);
                return {
                    namespace: row.namespace,
                    key: row.key,
                    ...(row.locale === ''
                        ? {}
                        : {
                              locale: row.locale,
                          }),
                    title: row.title,
                    ...(revision === undefined
                        ? {}
                        : {
                              revision,
                          }),
                    fields: row.fields,
                    position: row.position,
                    ...(row.heading === null
                        ? {}
                        : {
                              heading: row.heading,
                          }),
                    text: row.content,
                    score: row.score,
                };
            });
        });

    async function* entries(options: { namespace: string; locale?: string }): AsyncIterable<IndexedEntry> {
        let after: [string, string] | undefined;
        for (;;) {
            const values: unknown[] = [options.namespace];
            const parameter = (value: unknown): string => {
                values.push(value);
                return `$${values.length}`;
            };
            const byLocale = options.locale === undefined ? '' : ` and locale = ${parameter(options.locale)}`;
            const afterKey = after === undefined ? '' : ` and (key, locale) > (${parameter(after[0])}, ${parameter(after[1])})`;
            const rows = (
                await pool.query(
                    `select key, locale, revision::text as revision, model, indexed_at from ${entriesTable}
                    where namespace = $1 and deleted_at is null${byLocale}${afterKey}
                    order by key, locale
                    limit ${ENTRIES_PAGE}`,
                    values
                )
            ).rows as {
                key: string;
                locale: string;
                revision: string | null;
                model: string | null;
                indexed_at: Date | string;
            }[];
            for (const row of rows) {
                const revision = revisionOf(row.revision);
                yield {
                    namespace: options.namespace,
                    key: row.key,
                    ...(row.locale === ''
                        ? {}
                        : {
                              locale: row.locale,
                          }),
                    ...(revision === undefined
                        ? {}
                        : {
                              revision,
                          }),
                    ...(row.model === null
                        ? {}
                        : {
                              model: row.model,
                          }),
                    indexedAt: new Date(row.indexed_at),
                };
            }
            if (rows.length < ENTRIES_PAGE) return;
            const last = rows[rows.length - 1]!;
            after = [last.key, last.locale];
        }
    }

    const prune = async ({ deletedBefore }: { deletedBefore: Date }): Promise<number> => {
        const row = (
            await pool.query(
                `with pruned as (delete from ${entriesTable} where deleted_at < $1 returning 1) select count(*)::int as count from pruned`,
                [deletedBefore.toISOString()]
            )
        ).rows[0] as {
            count: number;
        };
        return row.count;
    };

    return defineEmbeddingsStore({
        name: 'pgvector',
        claim,
        prepare,
        embeddingsOf,
        write,
        delete: remove,
        search,
        entries,
        prune,
    });
};

const anyOf = (stems: readonly string[]): string =>
    stems.map((stem) => `'${stem.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`).join(' | ');

const sqlOf = (condition: EmbeddingsCondition, parameter: (value: unknown) => string): string => {
    if (!FIELD_NAME.test(condition.field)) throw new Error(`'${condition.field}' is not a field name the pgvector store can filter on.`);
    const contains = (value: unknown): string =>
        `fields @> ${parameter(
            JSON.stringify({
                [condition.field]: value,
            })
        )}::jsonb`;
    if (condition.kind === 'text') return `(${condition.in.map((value) => contains(value)).join(' or ')})`;
    if (condition.kind === 'texts') return `(${condition.containsAny.map((value) => contains([value])).join(' or ')})`;
    if (condition.kind === 'boolean') return contains(condition.equals);
    const field = `((fields ->> '${condition.field}')::numeric)`;
    const bounds = [
        ...(condition.gt === undefined ? [] : [`${field} > ${parameter(condition.gt)}`]),
        ...(condition.gte === undefined ? [] : [`${field} >= ${parameter(condition.gte)}`]),
        ...(condition.lt === undefined ? [] : [`${field} < ${parameter(condition.lt)}`]),
        ...(condition.lte === undefined ? [] : [`${field} <= ${parameter(condition.lte)}`]),
    ];
    return `(${bounds.join(' and ')})`;
};
