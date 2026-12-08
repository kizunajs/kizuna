import { describe, expect, it } from 'vitest';
import { reactView } from './react.js';

const userCard = new URL('./user-card.fixture.tsx', import.meta.url);

describe('reactView', () => {
    it('bundles the component with React into one page', async () => {
        const html = await reactView(userCard)();

        expect(html).toMatch(/^<!doctype html>/);
        expect(html).toContain('<div id="root"></div>');
        expect(html).toContain('<script type="module">');
        expect(html).toContain('createRoot');
        expect(html).toMatch(/<style>\.title\{font-weight:600\}\s*<\/style>/);
    });

    it('keeps a closing script tag in the component from ending the page script', async () => {
        const html = await reactView(userCard)();

        expect(html.match(/<\/script/g)).toHaveLength(1);
    });

    it('resolves a path from the directory the app runs in', async () => {
        const html = await reactView('./packages/mcp/src/user-card.fixture.tsx')();

        expect(html).toContain('<div id="root"></div>');
    });

    it('builds the page once', async () => {
        const html = reactView(userCard);

        expect(html()).toBe(html());
    });
});
