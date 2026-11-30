# @kizunajs/pgvector

`@kizunajs/pgvector` keeps the chunks of Kizuna.js `embeddings` in your Postgres database, and finds them by keyword and, with the pgvector extension, by meaning. It works on Supabase, Neon, Amazon RDS and any other Postgres.

## Installation

```sh
pnpm add @kizunajs/pgvector pg
```

## Usage

```ts
// kizuna.config.ts
import pg from 'pg';
import { pgvectorStore } from '@kizunajs/pgvector';

const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
});

export default defineConfig({
    adapter: expressAdapter(),
    routes,
    jobs,
    embeddings: {
        store: pgvectorStore({
            pool,
        }),
        embedder,
    },
});
```

## Documentation

[Embeddings](https://kizunajs.com/docs/embeddings)
