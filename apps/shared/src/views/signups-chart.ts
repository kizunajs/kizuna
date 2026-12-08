import { defineMcpView } from 'kizunajs';
import { reactView } from '@kizunajs/mcp/react';

/**
 * The chart a host shows `plotSignups` in.
 */
export const signupsChart = defineMcpView({
    uri: 'ui://signups/chart',
    name: 'Signups chart',
    description: 'Signups per day as a bar chart',
    html: reactView('@kizunajs-demo/shared/signups-chart-page'),
    prefersBorder: true,
});
