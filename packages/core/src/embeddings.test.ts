import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { JOBS_META, jobFnAt, jobRunnerFrom, type JobsMeta } from './adapter.js';
import { defineConfig } from './define-config.js';
import { memoryStore } from './embeddings-store.js';
import { chunksOf, createEmbeddings, type Embedder, type EmbeddingsByKey } from './embeddings.js';
import { Kizuna } from './kizuna.js';
import { testEmbeddingsStore } from './embeddings-testing/index.js';

const k = new Kizuna();

/**
 * Words that mean the same thing share a dimension, so a question finds text that says it in other words.
 */
const MEANINGS: Record<string, number> = {
    dog: 0,
    pets: 0,
    kids: 1,
    family: 1,
};

const fakeEmbedder: Embedder = {
    model: 'fake',
    dimensions: 3,
    embed: async (values) =>
        values.map((value) => {
            const numbers = [0, 0, 0.01];
            for (const word of value.toLowerCase().match(/[a-z]+/g) ?? []) {
                const dimension = MEANINGS[word];
                if (dimension !== undefined) numbers[dimension]! += 1;
            }
            return numbers;
        }),
};

describe('chunksOf', () => {
    it('keeps short text as one chunk, with later headings inline', () => {
        expect(
            chunksOf([
                {
                    heading: 'Tickets',
                    text: 'Tickets go on sale in May.',
                },
                {
                    heading: 'Doors',
                    text: 'Doors open at six.',
                },
            ])
        ).toEqual([
            {
                position: 0,
                heading: 'Tickets',
                text: 'Tickets go on sale in May.\n\nDoors: Doors open at six.',
            },
        ]);
    });

    it('starts a new chunk when the next paragraph does not fit', () => {
        const paragraph = 'word '.repeat(30).trim();
        const chunks = chunksOf(
            [
                {
                    heading: 'Notes',
                    text: `${paragraph}\n\n${paragraph}`,
                },
            ],
            200
        );
        expect(chunks.map((chunk) => [chunk.heading, chunk.text])).toEqual([
            ['Notes', paragraph],
            ['Notes', paragraph],
        ]);
    });

    it('splits a long paragraph at its sentences', () => {
        const sentence = `${'long '.repeat(15).trim()}.`;
        const chunks = chunksOf(
            [
                {
                    text: Array.from(
                        {
                            length: 6,
                        },
                        () => sentence
                    ).join(' '),
                },
            ],
            200
        );
        expect(chunks.length).toBeGreaterThan(1);
        for (const chunk of chunks) {
            expect(chunk.text.length).toBeLessThanOrEqual(200);
            expect(chunk.text.endsWith('.')).toBe(true);
        }
    });

    it('refuses a size too small to hold a sentence', () => {
        expect(() => chunksOf([], 10)).toThrow('`chunkSize` is a whole number of characters, 100 or more. Got 10.');
    });
});

testEmbeddingsStore('memory', memoryStore);

describe('createEmbeddings', () => {
    it('finds entries by keyword without an embedder', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
        });
        await embeddings.add({
            namespace: 'places',
            key: '1',
            title: 'City hall',
            text: 'Free parking next to the entrance.',
        });
        expect(
            await embeddings.search({
                query: 'parking',
            })
        ).toEqual([
            {
                namespace: 'places',
                key: '1',
                title: 'City hall',
                fields: {},
                score: expect.any(Number),
                chunks: [
                    {
                        position: 0,
                        text: 'Free parking next to the entrance.',
                    },
                ],
            },
        ]);
    });

    it('finds a question asked in other words with an embedder', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
            embedder: fakeEmbedder,
        });
        await embeddings.add({
            namespace: 'places',
            key: '1',
            title: 'City hall',
            text: 'Pets are welcome at every venue.',
        });
        await embeddings.add({
            namespace: 'events',
            key: '2',
            title: 'Workshop',
            text: 'A family workshop on Saturday.',
        });
        const [result] = await embeddings.search({
            query: 'Can I bring my dog?',
        });
        expect(result?.key).toBe('1');
    });

    it('takes both text and sections, text first', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
        });
        await embeddings.add({
            namespace: 'events',
            key: '1',
            title: 'Concert',
            text: 'An evening of jazz.',
            sections: [
                {
                    heading: 'Tickets',
                    text: 'Tickets cost 250 kr.',
                },
            ],
        });
        const [result] = await embeddings.search({
            query: 'jazz',
        });
        expect(result?.chunks).toEqual([
            {
                position: 0,
                text: 'An evening of jazz.\n\nTickets: Tickets cost 250 kr.',
            },
        ]);
    });

    it('splits text the app’s own way with `chunk`', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
            chunk: (entry) =>
                (entry.sections ?? []).map((section) => ({
                    heading: section.heading,
                    text: section.text,
                })),
        });
        await embeddings.add({
            namespace: 'events',
            key: '1',
            title: 'Concert',
            sections: [
                {
                    heading: 'Music',
                    text: 'An evening of jazz.',
                },
                {
                    heading: 'Tickets',
                    text: 'Tickets cost 250 kr.',
                },
            ],
        });
        const [result] = await embeddings.search({
            query: 'tickets',
        });
        expect(result?.chunks).toEqual([
            {
                position: 1,
                heading: 'Tickets',
                text: 'Tickets cost 250 kr.',
            },
        ]);
    });

    it('deletes an entry', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
        });
        await embeddings.add({
            namespace: 'events',
            key: '1',
            title: 'Concert',
            text: 'An evening of jazz.',
        });
        await embeddings.delete({
            namespace: 'events',
            key: '1',
        });
        expect(
            await embeddings.search({
                query: 'jazz',
            })
        ).toEqual([]);
    });

    it('refuses an entry without a namespace or a key', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
        });
        await expect(
            embeddings.add({
                namespace: '',
                key: '1',
                title: 'Concert',
            })
        ).rejects.toThrow('An entry needs a `namespace`.');
        await expect(
            embeddings.add({
                namespace: 'events',
                key: '',
                title: 'Concert',
            })
        ).rejects.toThrow("An entry in 'events' needs a `key`.");
    });

    it('refuses a limit out of range', async () => {
        const embeddings = createEmbeddings({
            store: memoryStore(),
        });
        await expect(
            embeddings.search({
                query: 'jazz',
                limit: 101,
            })
        ).rejects.toThrow("A search's `limit` is a whole number from 1 to 100. Got 101.");
    });

    it('refuses a field with a kind it does not know', () => {
        expect(() =>
            createEmbeddings(
                {
                    store: memoryStore(),
                    fields: {
                        venue: 'place' as never,
                    },
                },
                'content'
            )
        ).toThrow("`embeddings.content` declares the field 'venue' as 'place'. Use one of text, texts, number, boolean.");
    });

    it('refuses a field name that is not letters and digits', () => {
        expect(() =>
            createEmbeddings(
                {
                    store: memoryStore(),
                    fields: {
                        'venue-name': 'text',
                    },
                },
                'content'
            )
        ).toThrow("`embeddings.content` declares the field 'venue-name'. A field name is letters and digits, like `venue`.");
    });

    it('refuses an embedder without dimensions', () => {
        expect(() =>
            createEmbeddings({
                store: memoryStore(),
                embedder: {
                    ...fakeEmbedder,
                    dimensions: 0,
                },
            })
        ).toThrow("The embedder's `dimensions` is a whole number above 0. Got 0.");
    });
});

describe('embeddings on the config', () => {
    it('hands every job handler `embeddings`', async () => {
        const found: string[][] = [];
        const jobs = k.jobs({
            addPlace: k
                .job({
                    input: z.object({
                        name: z.string(),
                    }),
                })
                .handler(async (args) => {
                    const { embeddings } = args as unknown as {
                        embeddings: EmbeddingsByKey;
                    };
                    await embeddings.places!.add({
                        namespace: 'places',
                        key: '1',
                        title: args.input.name,
                        text: 'Free parking next to the entrance.',
                    });
                    const results = await embeddings.places!.search({
                        query: 'parking',
                    });
                    found.push(results.map((result) => result.title));
                }),
        });
        const { api } = defineConfig({
            routes: [],
            jobs,
            jobRunner: {
                mode: 'long-running',
                transport: false,
            },
            embeddings: k.embeddings({
                places: {
                    store: memoryStore(),
                },
            }),
        });

        const runner = jobRunnerFrom((api as unknown as Record<typeof JOBS_META, JobsMeta>)[JOBS_META]);
        await jobFnAt(runner, 'addPlace')?.run({
            name: 'City hall',
        });

        expect(found).toEqual([['City hall']]);
    });

    it('keeps each key apart', async () => {
        const searched: number[] = [];
        const jobs = k.jobs({
            addPlace: k.job({}).handler(async (args) => {
                const { embeddings } = args as unknown as {
                    embeddings: EmbeddingsByKey;
                };
                await embeddings.content!.add({
                    namespace: 'places',
                    key: '1',
                    title: 'City hall',
                    text: 'Free parking next to the entrance.',
                });
                for (const searchable of [embeddings.images!, embeddings.content!]) {
                    searched.push(
                        (
                            await searchable.search({
                                query: 'parking',
                            })
                        ).length
                    );
                }
            }),
        });
        const { api } = defineConfig({
            routes: [],
            jobs,
            jobRunner: {
                mode: 'long-running',
                transport: false,
            },
            embeddings: k.embeddings({
                content: {
                    store: memoryStore(),
                },
                images: {
                    store: memoryStore(),
                },
            }),
        });

        const runner = jobRunnerFrom((api as unknown as Record<typeof JOBS_META, JobsMeta>)[JOBS_META]);
        await jobFnAt(runner, 'addPlace')?.run();

        expect(searched).toEqual([0, 1]);
    });

    it('refuses a key without a store', () => {
        expect(() =>
            defineConfig({
                routes: [],
                embeddings: {
                    content: {} as never,
                },
            })
        ).toThrow('`embeddings.content` needs a `store`, like `pgvectorStore({ pool })` from `@kizunajs/pgvector`.');
    });

    it('refuses a key that is not camelCase', () => {
        expect(() =>
            defineConfig({
                routes: [],
                embeddings: {
                    'help-pages': {
                        store: memoryStore(),
                    },
                },
            })
        ).toThrow("An `embeddings` key is camelCase letters and digits, like `content`. Got 'help-pages'.");
    });
});
