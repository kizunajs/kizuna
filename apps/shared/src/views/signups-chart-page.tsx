import { useState } from 'react';
import { useToolInput, useToolResult, useView, type ToolResultOf } from '@kizunajs/mcp/react';
import type { ToolClient } from './api-client.generated';

const RANGES = [7, 14, 30];

/**
 * The page a host shows `plotSignups` in: one bar per day, with buttons that
 * plot another range.
 */
export default function SignupsChart() {
    const { client } = useView<ToolClient>({
        name: 'Signups chart',
    });
    const plotSignups = client.assistant.tools.plotSignups;
    const input = useToolInput(plotSignups);
    const shown = useToolResult(plotSignups);
    const [picked, setPicked] = useState<{
        days: number;
        result?: ToolResultOf<typeof plotSignups>;
    }>();

    const days = picked?.days ?? input?.query.days;
    const result = picked === undefined ? shown : picked.result;
    const points = result?.status === 200 ? result.body.points : [];

    const plot = async (range: number) => {
        setPicked({
            days: range,
        });
        const answer = await plotSignups({
            query: {
                days: range,
            },
        });
        setPicked({
            days: range,
            result: answer,
        });
    };

    const highest = Math.max(1, ...points.map((point) => point.signups));
    const total = points.reduce((sum, point) => sum + point.signups, 0);

    return (
        <main style={styles.page}>
            <nav style={styles.ranges}>
                {RANGES.map((range) => (
                    <button
                        key={range}
                        type="button"
                        onClick={() => plot(range)}
                        style={{
                            ...styles.range,
                            ...(range === days ? styles.chosen : {}),
                        }}>
                        {range} days
                    </button>
                ))}
            </nav>
            <p style={styles.caption}>{points.length === 0 ? 'Waiting for signups' : `${total} signups over ${points.length} days`}</p>
            <div style={styles.chart}>
                {points.map((point) => (
                    <div
                        key={point.date}
                        title={`${point.date}: ${point.signups}`}
                        style={{
                            ...styles.bar,
                            height: `${(point.signups / highest) * 100}%`,
                        }}
                    />
                ))}
            </div>
        </main>
    );
}

const styles = {
    page: {
        padding: 16,
        fontFamily: 'var(--font-sans, system-ui, sans-serif)',
        color: 'var(--color-text-primary, CanvasText)',
    },
    ranges: {
        display: 'flex',
        gap: 12,
        marginBottom: 8,
    },
    range: {
        padding: 0,
        border: 'none',
        background: 'none',
        font: 'inherit',
        fontSize: 13,
        color: 'var(--color-text-secondary, GrayText)',
        cursor: 'pointer',
    },
    chosen: {
        color: 'var(--color-text-primary, CanvasText)',
        fontWeight: 600,
    },
    caption: {
        margin: '0 0 12px',
        fontSize: 13,
        color: 'var(--color-text-secondary, GrayText)',
    },
    chart: {
        display: 'flex',
        alignItems: 'flex-end',
        gap: 4,
        height: 160,
    },
    bar: {
        flex: 1,
        background: 'currentColor',
        opacity: 0.8,
        borderRadius: 2,
    },
};
