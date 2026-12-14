# @kizunajs/cli

The `kizuna` command, which writes the `Config` your `kizuna.config.ts` implies and every client it declares. The package also exports the config loader the Swift and Kotlin generators share.

## Installation

```sh
pnpm add -D @kizunajs/cli
```

## Usage

```sh
kizuna generate
```

Writes `kizuna.types.ts` beside your config, and every target under `clients`. A file that already matches is left alone.

```sh
kizuna generate --check
```

The same work without writing. Names whatever has fallen behind and exits `1`, for a pipeline to fail on.

```sh
kizuna sandbox -- next dev
```

Runs a command that can't reach another machine, so a test never sends a real email. Pass `--allow <host>` to let one through.

## Documentation

[Configuration](https://kizunajs.com/docs/configuration)

[Testing](https://kizunajs.com/docs/testing)
