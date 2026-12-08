import { defineMcpView } from 'kizunajs';

/**
 * Draws `plotSignups` as a bar chart. The script speaks MCP Apps to the host:
 * it says hello, then draws the tool result the host sends.
 */
const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
    :root {
        color-scheme: light dark;
        font-family: var(--font-sans, system-ui, sans-serif);
        color: var(--color-text-primary, CanvasText);
    }
    body {
        margin: 0;
        padding: 16px;
    }
    p {
        margin: 0 0 12px;
        font-size: 13px;
        color: var(--color-text-secondary, GrayText);
    }
    svg {
        display: block;
        width: 100%;
        height: 160px;
    }
    rect {
        fill: currentColor;
        opacity: 0.8;
    }
</style>
</head>
<body>
<p id="caption">Waiting for signups</p>
<svg id="chart" preserveAspectRatio="none"></svg>
<script>
    let nextId = 1;
    const pending = new Map();

    const send = (message) =>
        window.parent.postMessage(
            {
                jsonrpc: '2.0',
                ...message,
            },
            '*'
        );

    const request = (method, params) =>
        new Promise((resolve) => {
            const id = nextId++;
            pending.set(id, resolve);
            send({
                id,
                method,
                params,
            });
        });

    const draw = (points) => {
        const chart = document.getElementById('chart');
        const highest = Math.max(1, ...points.map((point) => point.signups));
        const width = 100 / points.length;
        chart.setAttribute('viewBox', '0 0 100 100');
        chart.innerHTML = points
            .map((point, index) => {
                const height = (point.signups / highest) * 100;
                return '<rect x="' + (index * width + width * 0.1) + '" y="' + (100 - height) + '" width="' + width * 0.8 + '" height="' + height + '"><title>' + point.date + ': ' + point.signups + '</title></rect>';
            })
            .join('');
        const total = points.reduce((sum, point) => sum + point.signups, 0);
        document.getElementById('caption').textContent = total + ' signups over ' + points.length + ' days';
    };

    window.addEventListener('message', (event) => {
        const message = event.data;
        if (message?.jsonrpc !== '2.0') return;
        if (message.id !== undefined && pending.has(message.id)) {
            pending.get(message.id)(message.result);
            pending.delete(message.id);
            return;
        }
        if (message.method === 'ui/notifications/tool-result') {
            const points = message.params?.structuredContent?.body?.points;
            if (Array.isArray(points)) draw(points);
        }
        if (message.method === 'ui/resource-teardown') {
            send({
                id: message.id,
                result: {},
            });
        }
    });

    new ResizeObserver(() => {
        send({
            method: 'ui/notifications/size-changed',
            params: {
                width: document.documentElement.scrollWidth,
                height: document.documentElement.scrollHeight,
            },
        });
    }).observe(document.documentElement);

    request('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: {
            name: 'Signups chart',
            version: '1.0.0',
        },
        appCapabilities: {},
    }).then(() =>
        send({
            method: 'ui/notifications/initialized',
        })
    );
</script>
</body>
</html>
`;

/**
 * The chart a host shows `plotSignups` in.
 */
export const signupsChart = defineMcpView({
    uri: 'ui://signups/chart',
    name: 'Signups chart',
    description: 'Signups per day as a bar chart',
    html: () => html,
    prefersBorder: true,
});
