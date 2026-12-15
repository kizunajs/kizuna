import { expect, test } from 'vitest';
import { isSandbox } from './sandbox.js';
import { createTestFetch } from './test-fetch.js';
import { config } from './test-fetch.fixture.js';

test('refuses to run outside the sandbox', () => {
    expect(isSandbox()).toBe(false);
    expect(() => createTestFetch(config.api)).toThrow(
        "createTestFetch runs only in the sandbox, so a handler under test can't reach a real service. Run your tests with `kizuna sandbox -- vitest`."
    );
});
