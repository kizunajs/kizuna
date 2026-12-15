'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { ArrowRight, FileCode } from 'lucide-react';
import { CodeWindow } from '@/components/code/code-window';
import { DocsLink } from '@/components/landing-page/docs-link';
import { Section } from './section';
import panel from './panel.module.css';
import styles from './sandbox.module.css';

const startup = ['▲ Next.js 16.5', '- Local: http://localhost:3000', '✓ Ready in 1.4s'];

const requests = [
    'POST /api/users 201 in 38ms',
    '[kizuna] Blocked api.resend.com:443. Pass --allow api.resend.com to let it through.',
    'GET /api/users/1 200 in 9ms',
    'POST /api/tasks 201 in 14ms',
];

const BLOCKED = requests[1];

const TEST_CODE = `const client = createClient({
  baseUrl: 'http://localhost',
  fetch: createTestFetch(kizuna.api, {
    as: {
      user: {
        userId: '1',
      },
    },
  }),
});

const result = await client.tasks.listTasks();`;

export function Sandbox() {
    return (
        <Section
            aside={<DocsLink href="/docs/testing" />}
            title="Run your API in a sandbox"
            description="Your API runs as usual, but no email, payment or push notification leaves your machine. Tests and agents can call every route and nothing real happens.">
            <div className={clsx(panel.panel, styles.root)}>
                <div className={styles.windows} aria-hidden>
                    <div className={styles.terminal}>
                        <div className={styles.terminalBar}>
                            <span className={styles.terminalDot} />
                            <span className={styles.terminalDot} />
                            <span className={styles.terminalDot} />
                            <span className={styles.terminalTitle}>Terminal</span>
                        </div>
                        <div className={styles.terminalBody}>
                            <p className={styles.command}>
                                <span className={styles.prompt}>$</span> kizuna sandbox -- next dev
                            </p>
                            <ul className={styles.lines}>
                                {startup.map((line) => (
                                    <li key={line} className={styles.line}>
                                        {line}
                                    </li>
                                ))}
                            </ul>
                            <ul className={styles.lines}>
                                {requests.map((line) => (
                                    <li key={line} className={line === BLOCKED ? styles.blocked : styles.line}>
                                        {line}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>

                    <div className={styles.editor}>
                        <CodeWindow
                            lang="ts"
                            code={TEST_CODE}
                            title="tests/tasks.test.ts"
                            icon={<FileCode className={styles.fileIcon} />}
                            dots
                            options={{
                                themes: {
                                    light: 'github-light',
                                    dark: 'github-dark',
                                },
                            }}
                        />
                    </div>
                </div>

                <div className={styles.outcomes}>
                    <div className={panel.body}>
                        <Link href="/docs/testing#agents" className={panel.title}>
                            Let agents explore
                            <ArrowRight className={panel.arrow} aria-hidden />
                        </Link>
                        <p className={panel.text}>
                            Start your API with <code className={styles.inlineCode}>kizuna sandbox</code> and an agent can try every route,
                            without ever reaching a real customer.
                        </p>
                    </div>
                    <div className={panel.body}>
                        <Link href="/docs/testing#test-your-routes" className={panel.title}>
                            Test as anyone
                            <ArrowRight className={panel.arrow} aria-hidden />
                        </Link>
                        <p className={panel.text}>
                            Call any route as any identity, with no server and no token. The test client refuses to run outside the sandbox.
                        </p>
                    </div>
                </div>
            </div>
        </Section>
    );
}
