import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Kizuna, type GeneratedFile } from 'kizunajs';
import { defineConfig } from 'kizunajs';
import { checkFiles, formatStale, writeFiles } from './generate-clients.js';

const k = new Kizuna();

const contract = defineConfig({
    routes: [
        k.routes({
            users: {
                getUser: k.route({
                    method: 'GET',
                    path: '/users/:id',
                    responses: { 200: z.object({ id: z.string() }) },
                }),
            },
        }),
    ],
}).api;

const directories: string[] = [];

afterEach(() => {
    while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

const workspace = () => {
    const directory = mkdtempSync(join(tmpdir(), 'kizuna-generate-'));
    directories.push(directory);
    return directory;
};

const target = (outputFile: string, body = 'generated'): GeneratedFile => ({
    outputFile,
    render: () => body,
});

describe('writeFiles', () => {
    it('writes each client and says it changed', () => {
        const outputFile = join(workspace(), 'client.ts');
        const written = writeFiles(contract, [target(outputFile)]);

        expect(written).toEqual([
            {
                outputFile,
                changed: true,
            },
        ]);
        expect(readFileSync(outputFile, 'utf8')).toBe('generated');
    });

    it('creates the directory a client asks for', () => {
        const outputFile = join(workspace(), 'nested', 'deeper', 'client.ts');
        writeFiles(contract, [target(outputFile)]);

        expect(readFileSync(outputFile, 'utf8')).toBe('generated');
    });

    it('leaves a file alone when it already matches', () => {
        const outputFile = join(workspace(), 'client.ts');
        writeFiles(contract, [target(outputFile)]);
        const first = statSync(outputFile).mtimeMs;

        const second = writeFiles(contract, [target(outputFile)]);

        expect(second[0]?.changed).toBe(false);
        expect(statSync(outputFile).mtimeMs).toBe(first);
    });
});

describe('checkFiles', () => {
    it('says nothing when every client matches', () => {
        const outputFile = join(workspace(), 'client.ts');
        writeFiles(contract, [target(outputFile)]);

        expect(checkFiles(contract, [target(outputFile)])).toEqual([]);
    });

    it('reports a client that was never generated', () => {
        const outputFile = join(workspace(), 'client.ts');

        expect(checkFiles(contract, [target(outputFile)])).toEqual([{ outputFile, reason: 'missing' }]);
    });

    it('reports a client that has fallen behind', () => {
        const outputFile = join(workspace(), 'client.ts');
        writeFileSync(outputFile, 'what the contract used to say');

        expect(checkFiles(contract, [target(outputFile)])).toEqual([{ outputFile, reason: 'outdated' }]);
    });

    it('writes nothing while checking', () => {
        const outputFile = join(workspace(), 'client.ts');
        writeFileSync(outputFile, 'stale');

        checkFiles(contract, [target(outputFile)]);

        expect(readFileSync(outputFile, 'utf8')).toBe('stale');
    });
});

describe('formatStale', () => {
    it('names the command rather than printing a diff', () => {
        const outputFile = join(workspace(), 'client.ts');
        const message = formatStale([{ outputFile, reason: 'outdated' }]);

        expect(message).toContain('is behind the config');
        expect(message).toContain('Run `kizuna generate` and commit the result.');
    });

    it('says which of several is at fault', () => {
        const directory = workspace();
        const message = formatStale([
            { outputFile: join(directory, 'client.ts'), reason: 'outdated' },
            { outputFile: join(directory, 'APIClient.swift'), reason: 'missing' },
        ]);

        expect(message).toContain('2 generated files are out of date');
        expect(message).toContain('has not been generated');
    });
});
