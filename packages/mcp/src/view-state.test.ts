import type { App } from '@modelcontextprotocol/ext-apps';
import { describe, expect, it } from 'vitest';
import { clientAt, KEY, TOOL_KEY_META, ViewState, VIEW, type CallToolResult } from './view-state.js';

interface ToolClient {
    tasks: {
        updateTask: (args: { params: { id: string }; body: { done: boolean } }) => Promise<unknown>;
    };
}

const hostAnswering = (answer: CallToolResult) => {
    const calls: unknown[] = [];
    const app = {
        callServerTool: async (params: unknown) => {
            calls.push(params);
            return answer;
        },
    } as unknown as App;
    return {
        app,
        calls,
    };
};

const success: CallToolResult = {
    content: [
        {
            type: 'text',
            text: '{"status":200,"body":{"done":true}}',
        },
    ],
    structuredContent: {
        status: 200,
        body: {
            done: true,
        },
    },
};

const notFound: CallToolResult = {
    content: [
        {
            type: 'text',
            text: '{"status":404,"body":{"title":"Not Found"}}',
        },
    ],
    isError: true,
};

const updateTask = {
    params: {
        id: 'task_1',
    },
    body: {
        done: true,
    },
};

describe('a view client', () => {
    it('calls the tool its key path publishes as, with params, query and body as arguments', async () => {
        const view = new ViewState();
        const host = hostAnswering(success);
        view.attach(host.app);
        const client = clientAt(view, []) as ToolClient;

        await client.tasks.updateTask(updateTask);

        expect(host.calls).toEqual([
            {
                name: 'tasks_update_task',
                arguments: updateTask,
            },
        ]);
    });

    it('answers with the status and body of a success', async () => {
        const view = new ViewState();
        view.attach(hostAnswering(success).app);
        const client = clientAt(view, []) as ToolClient;

        expect(await client.tasks.updateTask(updateTask)).toEqual({
            status: 200,
            body: {
                done: true,
            },
            headers: {},
        });
    });

    it('answers with the status and body of a failure', async () => {
        const view = new ViewState();
        view.attach(hostAnswering(notFound).app);
        const client = clientAt(view, []) as ToolClient;

        expect(await client.tasks.updateTask(updateTask)).toEqual({
            status: 404,
            body: {
                title: 'Not Found',
            },
            headers: {},
        });
    });

    it('throws the text of a result kizuna did not write', async () => {
        const view = new ViewState();
        view.attach(
            hostAnswering({
                content: [
                    {
                        type: 'text',
                        text: 'Tool tasks_update_task not found',
                    },
                ],
                isError: true,
            }).app
        );
        const client = clientAt(view, []) as ToolClient;

        await expect(client.tasks.updateTask(updateTask)).rejects.toThrow('Tool tasks_update_task not found');
    });

    it('waits for the host to connect before it calls', async () => {
        const view = new ViewState();
        const host = hostAnswering(success);
        const client = clientAt(view, []) as ToolClient;

        const answer = client.tasks.updateTask(updateTask);
        expect(host.calls).toHaveLength(0);
        view.attach(host.app);

        await answer;
        expect(host.calls).toHaveLength(1);
    });

    it('is not a promise, so it can be returned from an async function', () => {
        const client = clientAt(new ViewState(), []) as Record<string, unknown>;

        expect(client.then).toBeUndefined();
    });

    it('reaches its view from any method', () => {
        const view = new ViewState();
        const client = clientAt(view, []) as ToolClient;

        expect((client.tasks.updateTask as unknown as Record<symbol, unknown>)[VIEW]).toBe(view);
    });

    it('knows the dotted key of each method', () => {
        const client = clientAt(new ViewState(), []) as ToolClient;

        expect((client.tasks.updateTask as unknown as Record<symbol, unknown>)[KEY]).toBe('tasks.updateTask');
    });
});

describe('the result a host sends a view', () => {
    it('keeps the status and body, and tells each listener', () => {
        const view = new ViewState();
        let told = 0;
        view.subscribe(() => {
            told += 1;
        });

        view.receiveResult(success);

        expect(view.readResultOf('tasks.updateTask')).toEqual({
            status: 200,
            body: {
                done: true,
            },
            headers: {},
        });
        expect(told).toBe(1);
    });

    it('ignores a result kizuna did not write', () => {
        const view = new ViewState();

        view.receiveResult({
            content: [
                {
                    type: 'text',
                    text: 'Something else',
                },
            ],
        });

        expect(view.readResultOf('tasks.updateTask')).toBeUndefined();
    });

    it('keeps the result for the tool that answered it, when the server names one', () => {
        const view = new ViewState();

        view.receiveResult({
            ...success,
            _meta: {
                [TOOL_KEY_META]: 'tasks.getTask',
            },
        });

        expect(view.readResultOf('tasks.getTask')?.status).toBe(200);
        expect(view.readResultOf('tasks.updateTask')).toBeUndefined();
    });

    it('keeps the result whichever tool answered it, with its route key', () => {
        const view = new ViewState();

        view.receiveResult({
            ...success,
            _meta: {
                [TOOL_KEY_META]: 'tasks.getTask',
            },
        });

        expect(view.result).toEqual({
            tool: 'tasks.getTask',
            status: 200,
            body: {
                done: true,
            },
            headers: {},
        });
    });

    it('keeps a result that names no tool', () => {
        const view = new ViewState();

        view.receiveResult(success);

        expect(view.result).toEqual({
            status: 200,
            body: {
                done: true,
            },
            headers: {},
        });
        expect(view.result?.tool).toBeUndefined();
    });
});

describe('the input a host sends a view', () => {
    it('keeps the arguments the model sent, and tells each listener', () => {
        const view = new ViewState();
        let told = 0;
        view.subscribe(() => {
            told += 1;
        });

        view.receiveInput(updateTask);

        expect(view.readInputOf('tasks.updateTask')).toEqual(updateTask);
        expect(told).toBe(1);
    });

    it('keeps the input for the tool it is for, when the host names one', () => {
        const view = new ViewState();

        view.receiveInput(updateTask, 'tasks_update_task');

        expect(view.readInputOf('tasks.updateTask')).toEqual(updateTask);
        expect(view.readInputOf('tasks.getTask')).toBeUndefined();
    });
});
