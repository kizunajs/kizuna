import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Returns a view's `html` that renders a React component as the page. The
 * component is bundled with React into one HTML document the first time a host
 * reads it.
 *
 * A path or package name resolves from the directory the app runs in, and a
 * `URL` names the file itself.
 *
 * @example
 * ```ts
 * export const userView = defineMcpView({
 *     uri: 'ui://users/user',
 *     name: 'User',
 *     html: htmlFromReact('./src/views/user-card.tsx'),
 * });
 * ```
 */
export const htmlFromReact = (component: URL | string): (() => Promise<string>) => {
    let built: Promise<string> | undefined;
    return () => {
        built ??= buildPage(component).catch((error: unknown) => {
            built = undefined;
            throw error;
        });
        return built;
    };
};

const pathOf = (component: URL | string): string =>
    component instanceof URL ? fileURLToPath(component) : createRequire(join(process.cwd(), 'package.json')).resolve(component);

const buildPage = async (component: URL | string): Promise<string> => {
    const path = pathOf(component);
    const { build } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ 'esbuild');
    const result = await build({
        stdin: {
            contents: [
                `import { createElement } from 'react';`,
                `import { createRoot } from 'react-dom/client';`,
                `import View from ${JSON.stringify(path)};`,
                `createRoot(document.getElementById('root')).render(createElement(View));`,
            ].join('\n'),
            resolveDir: dirname(path),
            sourcefile: 'view-entry.js',
            loader: 'js',
        },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        minify: true,
        outdir: 'view',
        define: {
            'process.env.NODE_ENV': '"production"',
        },
        logLevel: 'silent',
    });

    const script = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? '';
    const style = result.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';

    return [
        '<!doctype html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8">',
        style === '' ? '' : `<style>${style.replaceAll('</style', '<\\/style')}</style>`,
        '</head>',
        '<body>',
        '<div id="root"></div>',
        `<script type="module">${script.replaceAll('</script', '<\\/script')}</script>`,
        '</body>',
        '</html>',
    ]
        .filter((line) => line !== '')
        .join('\n');
};
