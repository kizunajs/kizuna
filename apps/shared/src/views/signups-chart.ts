import { defineMcpView } from 'kizunajs';
import { htmlFromReact } from '@kizunajs/mcp';

/**
 * The chart a host shows `plotSignups` in.
 */
export const signupsChart = defineMcpView({
    uri: 'ui://signups/chart',
    name: 'Signups chart',
    description: 'Signups per day as a bar chart',
    html: htmlFromReact('@kizunajs-demo/shared/signups-chart-page'),
    prefersBorder: true,
});
