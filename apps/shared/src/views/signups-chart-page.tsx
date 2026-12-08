import { useState } from 'react';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';

interface SignupsPoint {
    date: string;
    signups: number;
}

/**
 * The page a host shows `plotSignups` in: one bar per day.
 */
export default function SignupsChart() {
    const [points, setPoints] = useState<SignupsPoint[]>([]);
    const { app } = useApp({
        appInfo: {
            name: 'Signups chart',
            version: '1.0.0',
        },
        capabilities: {},
        onAppCreated: (created) => {
            created.ontoolresult = (result) => {
                const { body } = result.structuredContent as {
                    body: {
                        points: SignupsPoint[];
                    };
                };
                setPoints(body.points);
            };
        },
    });
    useHostStyles(app);

    const highest = Math.max(1, ...points.map((point) => point.signups));
    const total = points.reduce((sum, point) => sum + point.signups, 0);

    return (
        <main style={styles.page}>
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
