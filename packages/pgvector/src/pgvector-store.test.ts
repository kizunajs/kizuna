import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { createEmbeddings } from 'kizunajs';
import { afterAll, describe, expect, it } from 'vitest';
import { fakeEmbedder, testEmbeddingsStore } from '../../core/src/embeddings-testing/index.js';
import { pgvectorStore } from './pgvector-store.js';

const database = new PGlite({
    extensions: {
        vector,
    },
});
let tables = 0;
const nextTable = () => `test_${++tables}_embeddings`;

afterAll(async () => {
    await database.close();
});

testEmbeddingsStore('pgvector', () =>
    pgvectorStore({
        pool: database,
        table: nextTable(),
    })
);

describe('pgvectorStore', () => {
    it('matches word forms in the entry language', async () => {
        const embeddings = createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table: nextTable(),
            }),
        });
        await embeddings.add({
            namespace: 'events',
            key: '3',
            locale: 'nb',
            title: 'Sommerkonsert',
            text: 'Billettene til konserten selges i mai.',
        });
        const [result] = await embeddings.search({
            query: 'billett',
            locale: 'nb',
        });
        expect(result?.key).toBe('3');
        expect(
            await embeddings.search({
                query: 'billett',
            })
        ).toHaveLength(1);
        expect(
            await embeddings.search({
                query: 'billett',
                locale: 'en',
            })
        ).toEqual([]);
    });

    it('searches a locale with a text search configuration the database has', async () => {
        await database.exec('create text search configuration test_norwegian (copy = norwegian)');
        const embeddings = createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table: nextTable(),
                textSearch: {
                    no: 'test_norwegian',
                },
            }),
        });
        await embeddings.add({
            namespace: 'events',
            key: '1',
            locale: 'no',
            title: 'Konsert',
            text: 'Billettene selges i mai.',
        });
        expect(
            await embeddings.search({
                query: 'billett',
                locale: 'no',
            })
        ).toHaveLength(1);
    });

    it('refuses a text search configuration the database does not have', async () => {
        const embeddings = createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table: nextTable(),
                textSearch: {
                    pl: 'polish_hunspell',
                },
            }),
        });
        await expect(
            embeddings.search({
                query: 'bilet',
            })
        ).rejects.toThrow("The text search configuration 'polish_hunspell' for 'pl' is not in the database.");
    });

    it('returns every match of a narrow search by meaning, not just the first few the index scans', async () => {
        const embeddings = createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table: nextTable(),
            }),
            embedder: fakeEmbedder(),
        });
        for (let index = 0; index < 60; index += 1) {
            for (const namespace of ['events', 'tasks']) {
                await embeddings.add({
                    namespace,
                    key: String(index),
                    title: `Item ${index}`,
                    text: 'A concert in the park.',
                });
            }
        }
        await database.exec('set enable_seqscan = off');
        try {
            const results = await embeddings.search({
                query: 'show',
                namespaces: ['events'],
                limit: 100,
            });
            expect(results).toHaveLength(60);
        } finally {
            await database.exec('reset enable_seqscan');
        }
    });

    it('refuses an embedder whose size differs from the stored embeddings', async () => {
        const table = nextTable();
        await createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table,
            }),
            embedder: fakeEmbedder(),
        }).add({
            namespace: 'events',
            key: '1',
            title: 'Concert',
            text: 'The concert begins at seven.',
        });
        const embeddings = createEmbeddings({
            store: pgvectorStore({
                pool: database,
                table,
            }),
            embedder: {
                ...fakeEmbedder(),
                dimensions: 8,
            },
        });
        await expect(
            embeddings.search({
                query: 'concert',
            })
        ).rejects.toThrow(`The table "${table}" keeps embeddings as halfvec(5), and the embedder makes halfvec(8).`);
    });

    it('keeps each key in the table it names', async () => {
        const table = nextTable();
        await createEmbeddings(
            {
                store: pgvectorStore({
                    pool: database,
                    table,
                }),
            },
            'helpPages'
        ).add({
            namespace: 'pages',
            key: '1',
            title: 'Help',
            text: 'How to reset a password.',
        });
        const tableNames = (
            await database.query<{
                tablename: string;
            }>('select tablename from pg_tables where tablename like $1 order by tablename', [`${table}%`])
        ).rows.map((row) => row.tablename);
        expect(tableNames).toEqual([table, `${table}_entries`]);
    });

    it('refuses two keys that use one table', () => {
        const table = nextTable();
        createEmbeddings(
            {
                store: pgvectorStore({
                    pool: database,
                    table,
                }),
            },
            'content'
        );
        expect(() =>
            createEmbeddings(
                {
                    store: pgvectorStore({
                        pool: database,
                        table,
                    }),
                },
                'images'
            )
        ).toThrow(`\`embeddings.content\` and \`embeddings.images\` both use the table "${table}". Give one of them its own \`table\`.`);
    });

    it('lets a key claim its table again, as a reload does', () => {
        const table = nextTable();
        for (let load = 0; load < 2; load += 1) {
            createEmbeddings(
                {
                    store: pgvectorStore({
                        pool: database,
                        table,
                    }),
                },
                'content'
            );
        }
    });

    it('refuses one store under two keys', () => {
        const store = pgvectorStore({
            pool: database,
            table: nextTable(),
        });
        createEmbeddings(
            {
                store,
            },
            'content'
        );
        expect(() =>
            createEmbeddings(
                {
                    store,
                },
                'images'
            )
        ).toThrow('`embeddings.content` and `embeddings.images` share one pgvector store. Give each its own `pgvectorStore`.');
    });

    it('refuses a pool that cannot open transactions', () => {
        expect(() =>
            pgvectorStore({
                pool: {
                    query: async () => ({
                        rows: [],
                    }),
                } as never,
            })
        ).toThrow('The pgvector store needs a pool that opens transactions, like a node-postgres `Pool` or PGlite.');
    });

    it('refuses a table name that is not a plain identifier', () => {
        expect(() =>
            pgvectorStore({
                pool: database,
                table: 'Bad-Table',
            })
        ).toThrow("The pgvector store's `table` is lowercase letters, digits and underscores. Got 'Bad-Table'.");
    });
});
