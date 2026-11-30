import { describe, expect, it, vi } from 'vitest';
import { createEmbeddings, type Embedder, type EmbeddingsConfig, type EmbeddingsEntry } from '../embeddings.js';
import type { EmbeddingsStore } from '../embeddings-store.js';

/**
 * Words that mean the same thing share a dimension, so a question finds text that says it in other words.
 */
const MEANINGS: Record<string, number> = {
    start: 0,
    starts: 0,
    begin: 0,
    begins: 0,
    show: 1,
    concert: 1,
    gig: 1,
    roadmap: 2,
    plan: 2,
    meeting: 3,
    review: 3,
};

/**
 * An embedder that needs no model, for tests. It records every text it embeds.
 */
export const fakeEmbedder = (model = 'fake-1'): Embedder & { embedded: string[] } => {
    const embedded: string[] = [];
    return {
        model,
        dimensions: 5,
        embedded,
        embed: async (values) => {
            embedded.push(...values);
            return values.map((value) => {
                const numbers = [0, 0, 0, 0, 0.01];
                for (const word of value.toLowerCase().match(/[a-z]+/g) ?? []) {
                    const dimension = MEANINGS[word];
                    if (dimension !== undefined) numbers[dimension]! += 1;
                }
                return numbers;
            });
        },
    };
};

const FIELDS = {
    venue: 'text',
    tags: 'texts',
    price: 'number',
    free: 'boolean',
} as const;

const concert: EmbeddingsEntry<typeof FIELDS> = {
    namespace: 'events',
    key: '1',
    title: 'Summer concert',
    sections: [
        {
            heading: 'Times',
            text: 'The concert begins at seven. Doors open at six.',
        },
    ],
    fields: {
        venue: 'oslo',
        tags: ['music', 'outdoor'],
        price: 250,
        free: false,
    },
};

const meeting: EmbeddingsEntry<typeof FIELDS> = {
    namespace: 'events',
    key: '2',
    title: 'Team meeting',
    text: 'We review the roadmap every Monday.',
    fields: {
        venue: 'bergen',
        tags: ['work'],
        price: 0,
        free: true,
    },
};

const task: EmbeddingsEntry<typeof FIELDS> = {
    namespace: 'tasks',
    key: '1',
    title: 'Write the roadmap',
    text: 'Draft the plan for next quarter.',
};

/**
 * Runs the tests every `embeddings` store passes. `createStore` returns a store with nothing in it, each time.
 */
export const testEmbeddingsStore = (name: string, createStore: () => EmbeddingsStore): void => {
    const embeddingsWith = (
        config: Omit<EmbeddingsConfig<typeof FIELDS>, 'store' | 'fields'> = {},
        store: EmbeddingsStore = createStore()
    ) =>
        createEmbeddings(
            {
                ...config,
                store,
                fields: FIELDS,
            },
            'content'
        );

    describe(`${name} store`, () => {
        describe('search', () => {
            it('finds entries by keyword', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add(concert);
                await embeddings.add(meeting);
                expect(
                    await embeddings.search({
                        query: 'roadmap',
                    })
                ).toEqual([
                    {
                        namespace: 'events',
                        key: '2',
                        title: 'Team meeting',
                        fields: meeting.fields,
                        score: expect.any(Number),
                        chunks: [
                            {
                                position: 0,
                                text: 'We review the roadmap every Monday.',
                            },
                        ],
                    },
                ]);
            });

            it('finds a question asked in other words with an embedder', async () => {
                const embeddings = embeddingsWith({
                    embedder: fakeEmbedder(),
                });
                await embeddings.add(concert);
                await embeddings.add(meeting);
                const [result] = await embeddings.search({
                    query: 'When does the show start?',
                });
                expect(result?.key).toBe('1');
                expect(result?.chunks).toEqual([
                    {
                        position: 0,
                        heading: 'Times',
                        text: 'The concert begins at seven. Doors open at six.',
                    },
                ]);
            });

            it('ranks an entry found both ways above one found one way', async () => {
                const embeddings = embeddingsWith({
                    embedder: fakeEmbedder(),
                });
                await embeddings.add(meeting);
                await embeddings.add(task);
                const results = await embeddings.search({
                    query: 'roadmap review',
                });
                expect(results.map((result) => result.namespace)).toEqual(['events', 'tasks']);
            });

            it('narrows by namespace and locale', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add(meeting);
                await embeddings.add(task);
                await embeddings.add({
                    ...task,
                    locale: 'en',
                });
                expect(
                    (
                        await embeddings.search({
                            query: 'roadmap',
                            namespaces: ['tasks'],
                            locale: 'en',
                        })
                    ).map((result) => [result.namespace, result.key, result.locale])
                ).toEqual([['tasks', '1', 'en']]);
            });

            it('returns nothing for an empty question', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add(meeting);
                expect(
                    await embeddings.search({
                        query: '  ',
                    })
                ).toEqual([]);
            });
        });

        describe('fields', () => {
            const seeded = async () => {
                const embeddings = embeddingsWith();
                await embeddings.add(concert);
                await embeddings.add(meeting);
                return embeddings;
            };
            const keysWhere = async (
                embeddings: Awaited<ReturnType<typeof seeded>>,
                where: Parameters<typeof embeddings.search>[0]['where']
            ) =>
                (
                    await embeddings.search({
                        query: 'concert roadmap',
                        where,
                    })
                )
                    .map((result) => result.key)
                    .sort();

            it('filters a text field by value or by a list of values', async () => {
                const embeddings = await seeded();
                expect(
                    await keysWhere(embeddings, {
                        venue: 'oslo',
                    })
                ).toEqual(['1']);
                expect(
                    await keysWhere(embeddings, {
                        venue: {
                            in: ['oslo', 'bergen'],
                        },
                    })
                ).toEqual(['1', '2']);
            });

            it('filters a list of texts by what it contains', async () => {
                const embeddings = await seeded();
                expect(
                    await keysWhere(embeddings, {
                        tags: {
                            contains: 'outdoor',
                        },
                    })
                ).toEqual(['1']);
            });

            it('filters a list of texts by any of several values', async () => {
                const embeddings = await seeded();
                expect(
                    await keysWhere(embeddings, {
                        tags: {
                            containsAny: ['work', 'outdoor'],
                        },
                    })
                ).toEqual(['1', '2']);
            });

            it('filters a number by value or by range', async () => {
                const embeddings = await seeded();
                expect(
                    await keysWhere(embeddings, {
                        price: 0,
                    })
                ).toEqual(['2']);
                expect(
                    await keysWhere(embeddings, {
                        price: {
                            gt: 100,
                            lte: 250,
                        },
                    })
                ).toEqual(['1']);
            });

            it('filters a boolean, and needs every filter to match', async () => {
                const embeddings = await seeded();
                expect(
                    await keysWhere(embeddings, {
                        free: true,
                    })
                ).toEqual(['2']);
                expect(
                    await keysWhere(embeddings, {
                        free: true,
                        venue: 'oslo',
                    })
                ).toEqual([]);
            });

            it('refuses fields it was not told about', async () => {
                const embeddings = await seeded();
                await expect(
                    embeddings.add({
                        ...meeting,
                        fields: {
                            room: 'b2',
                        } as never,
                    })
                ).rejects.toThrow("'events/2' has the field 'room', which `embeddings.content` does not declare.");
                await expect(
                    embeddings.search({
                        query: 'roadmap',
                        where: {
                            room: 'b2',
                        } as never,
                    })
                ).rejects.toThrow("A search filters on 'room', which `embeddings.content` does not declare.");
            });

            it('refuses a value of the wrong kind', async () => {
                const embeddings = await seeded();
                await expect(
                    embeddings.add({
                        ...meeting,
                        fields: {
                            price: 'free',
                        } as never,
                    })
                ).rejects.toThrow(`'events/2' has 'price' as "free", and 'price' is declared as 'number'.`);
                await expect(
                    embeddings.search({
                        query: 'roadmap',
                        where: {
                            free: 'yes',
                        } as never,
                    })
                ).rejects.toThrow(`A search filters 'free' with "yes", which does not fit its kind 'boolean'.`);
            });
        });

        describe('add', () => {
            it('reports a written entry, then an unchanged one, without embedding it again', async () => {
                const embedder = fakeEmbedder();
                const embeddings = embeddingsWith({
                    embedder,
                });
                expect(await embeddings.add(concert)).toEqual({
                    status: 'written',
                });
                const embedded = embedder.embedded.length;
                expect(await embeddings.add(concert)).toEqual({
                    status: 'unchanged',
                });
                expect(embedder.embedded).toHaveLength(embedded);
            });

            it('embeds only the chunks that changed', async () => {
                const embedder = fakeEmbedder();
                const embeddings = embeddingsWith({
                    embedder,
                    chunkSize: 100,
                });
                const entry: EmbeddingsEntry<typeof FIELDS> = {
                    namespace: 'events',
                    key: '4',
                    title: 'Planning day',
                    sections: [
                        {
                            text: 'We review the roadmap together in the morning before lunch is served.',
                        },
                        {
                            text: 'The show for the whole team begins after lunch in the big room upstairs.',
                        },
                    ],
                };
                await embeddings.add(entry);
                expect(embedder.embedded).toHaveLength(2);
                await embeddings.add({
                    ...entry,
                    sections: [
                        entry.sections![0]!,
                        {
                            text: 'The gig for the whole team begins after lunch in the big room downstairs.',
                        },
                    ],
                });
                expect(embedder.embedded).toHaveLength(3);
            });

            it('writes changed fields without embedding again', async () => {
                const embedder = fakeEmbedder();
                const embeddings = embeddingsWith({
                    embedder,
                });
                await embeddings.add(concert);
                const embedded = embedder.embedded.length;
                expect(
                    await embeddings.add({
                        ...concert,
                        fields: {
                            ...concert.fields,
                            price: 300,
                        },
                    })
                ).toEqual({
                    status: 'written',
                });
                expect(embedder.embedded).toHaveLength(embedded);
                const [result] = await embeddings.search({
                    query: 'concert',
                });
                expect(result?.fields.price).toBe(300);
            });

            it('drops the chunks a shorter entry no longer has', async () => {
                const embeddings = embeddingsWith({
                    chunkSize: 100,
                });
                await embeddings.add({
                    namespace: 'events',
                    key: '5',
                    title: 'Long day',
                    sections: [
                        {
                            text: 'The roadmap meeting runs all morning and takes most of the day for everyone.',
                        },
                        {
                            text: 'The concert begins in the evening and runs late into the night for the team.',
                        },
                    ],
                });
                await embeddings.add({
                    namespace: 'events',
                    key: '5',
                    title: 'Short day',
                    text: 'The roadmap meeting is cancelled.',
                });
                expect(
                    await embeddings.search({
                        query: 'concert',
                    })
                ).toEqual([]);
            });

            it('leaves chunks from another model out of search by meaning until they are added again', async () => {
                const store = createStore();
                await embeddingsWith(
                    {
                        embedder: fakeEmbedder('fake-1'),
                    },
                    store
                ).add(concert);
                const embedder = fakeEmbedder('fake-2');
                const embeddings = embeddingsWith(
                    {
                        embedder,
                    },
                    store
                );
                expect(
                    await embeddings.search({
                        query: 'show start',
                    })
                ).toEqual([]);
                expect(await embeddings.add(concert)).toEqual({
                    status: 'written',
                });
                const [result] = await embeddings.search({
                    query: 'show start',
                });
                expect(result?.key).toBe('1');
            });

            it('sends at most a batch of texts to each embed call', async () => {
                const embed = vi.fn(async (values: string[]) => values.map(() => [1, 0, 0, 0, 0]));
                const embeddings = embeddingsWith({
                    chunkSize: 100,
                    embedder: {
                        model: 'batched',
                        dimensions: 5,
                        maxBatchSize: 2,
                        embed,
                    },
                });
                await embeddings.add({
                    namespace: 'events',
                    key: '6',
                    title: 'Many parts',
                    sections: Array.from(
                        {
                            length: 5,
                        },
                        (_, index) => ({
                            text: `Part ${index} of the programme, long enough to need a chunk of its own here.`,
                        })
                    ),
                });
                expect(embed.mock.calls.map(([values]) => values.length)).toEqual([2, 2, 1]);
            });
        });

        describe('revisions', () => {
            it('returns the revision each match was added with', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 3,
                });
                await embeddings.add(concert);
                const results = await embeddings.search({
                    query: 'roadmap concert',
                });
                expect(results.map((result) => [result.key, result.revision])).toEqual(
                    expect.arrayContaining([
                        ['2', 3],
                        ['1', undefined],
                    ])
                );
            });

            it('skips an add older than the revision it holds', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 2,
                });
                expect(
                    await embeddings.add({
                        ...meeting,
                        revision: 1,
                        text: 'We plan the roadmap on Fridays.',
                    })
                ).toEqual({
                    status: 'stale',
                });
                const [result] = await embeddings.search({
                    query: 'roadmap',
                });
                expect(result?.chunks[0]?.text).toBe('We review the roadmap every Monday.');
            });

            it('writes an equal revision when the text changed', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 2,
                });
                expect(
                    await embeddings.add({
                        ...meeting,
                        revision: 2,
                        text: 'We plan the roadmap on Fridays.',
                    })
                ).toEqual({
                    status: 'written',
                });
            });

            it('keeps a deleted entry from coming back with an older or equal revision', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 1,
                });
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                    revision: 2,
                });
                for (const revision of [1, 2]) {
                    expect(
                        await embeddings.add({
                            ...meeting,
                            revision,
                        })
                    ).toEqual({
                        status: 'stale',
                    });
                }
                expect(
                    await embeddings.search({
                        query: 'roadmap',
                    })
                ).toEqual([]);
                expect(
                    await embeddings.add({
                        ...meeting,
                        revision: 3,
                    })
                ).toEqual({
                    status: 'written',
                });
            });

            it('remembers a delete for a locale it never held', async () => {
                const embeddings = embeddingsWith();
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                    locale: 'nb',
                    revision: 5,
                });
                expect(
                    await embeddings.add({
                        ...meeting,
                        locale: 'nb',
                        revision: 4,
                    })
                ).toEqual({
                    status: 'stale',
                });
            });

            it('ignores a delete older than the revision it holds', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 3,
                });
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                    revision: 2,
                });
                expect(
                    await embeddings.search({
                        query: 'roadmap',
                    })
                ).toHaveLength(1);
            });
        });

        describe('delete', () => {
            it('deletes an entry in one locale, or in every locale', async () => {
                const embeddings = embeddingsWith();
                for (const locale of ['en', 'nb']) {
                    await embeddings.add({
                        ...meeting,
                        locale,
                    });
                }
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                    locale: 'nb',
                });
                expect(
                    (
                        await embeddings.search({
                            query: 'roadmap',
                        })
                    ).map((result) => result.locale)
                ).toEqual(['en']);
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                });
                expect(
                    await embeddings.search({
                        query: 'roadmap',
                    })
                ).toEqual([]);
            });

            it('forgets an entry deleted without a revision, so any add writes it again', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 5,
                });
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                });
                expect(
                    await embeddings.add({
                        ...meeting,
                        revision: 1,
                    })
                ).toEqual({
                    status: 'written',
                });
            });
        });

        describe('entries and prune', () => {
            it('lists the entries in a namespace in key order, without deleted ones', async () => {
                const embeddings = embeddingsWith({
                    embedder: fakeEmbedder(),
                });
                await embeddings.add({
                    ...meeting,
                    revision: 7,
                });
                await embeddings.add(concert);
                await embeddings.add(task);
                await embeddings.add({
                    ...concert,
                    key: '3',
                });
                await embeddings.delete({
                    namespace: 'events',
                    key: '3',
                    revision: 1,
                });
                const listed = [];
                for await (const entry of embeddings.entries({
                    namespace: 'events',
                })) {
                    listed.push(entry);
                }
                expect(listed).toEqual([
                    {
                        namespace: 'events',
                        key: '1',
                        model: 'fake-1',
                        indexedAt: expect.any(Date),
                    },
                    {
                        namespace: 'events',
                        key: '2',
                        revision: 7,
                        model: 'fake-1',
                        indexedAt: expect.any(Date),
                    },
                ]);
            });

            it('prunes delete markers older than a time, after which an older add writes again', async () => {
                const embeddings = embeddingsWith();
                await embeddings.add({
                    ...meeting,
                    revision: 1,
                });
                await embeddings.delete({
                    namespace: 'events',
                    key: '2',
                    revision: 2,
                });
                expect(
                    await embeddings.prune({
                        deletedBefore: new Date(Date.now() - 60_000),
                    })
                ).toBe(0);
                expect(
                    await embeddings.prune({
                        deletedBefore: new Date(Date.now() + 60_000),
                    })
                ).toBe(1);
                expect(
                    await embeddings.add({
                        ...meeting,
                        revision: 1,
                    })
                ).toEqual({
                    status: 'written',
                });
            });
        });
    });
};
