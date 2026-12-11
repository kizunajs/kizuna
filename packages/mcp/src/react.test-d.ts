import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { describe, expectTypeOf, it } from 'vitest';
import { useToolInput, useToolResult, useView, type ViewResultOf } from './react.js';

type GetTaskResult =
    | {
          status: 200;
          body: {
              done: boolean;
          };
          headers: Record<string, string>;
      }
    | {
          status: 404;
          body: {
              title: string;
          };
          headers: Record<string, string>;
      };

type CreateTaskResult = {
    status: 201;
    body: {
        id: string;
    };
    headers: Record<string, string>;
};

type AddCommentResult = {
    status: 201;
    body: {
        text: string;
    };
    headers: Record<string, string>;
};

interface ToolClient {
    tasks: {
        getTask: (args: { params: { id: string }; headers?: Record<string, string>; fetchOptions?: RequestInit }) => Promise<GetTaskResult>;
        listTasks: (args?: {
            query?: { folder?: string };
            headers?: Record<string, string>;
            fetchOptions?: RequestInit;
        }) => Promise<GetTaskResult>;
        createTask: (args: {
            body: { title: string };
            headers?: Record<string, string>;
            fetchOptions?: RequestInit;
        }) => Promise<CreateTaskResult>;
        comments: {
            addComment: (args: {
                params: { id: string };
                body: { text: string };
                headers?: Record<string, string>;
                fetchOptions?: RequestInit;
            }) => Promise<AddCommentResult>;
        };
    };
}

type ToolClientResult =
    | {
          tool: 'tasks.getTask';
          status: 200;
          body: {
              done: boolean;
          };
          headers: Record<string, string>;
      }
    | {
          tool: 'tasks.getTask';
          status: 404;
          body: {
              title: string;
          };
          headers: Record<string, string>;
      }
    | {
          tool: 'tasks.listTasks';
          status: 200;
          body: {
              done: boolean;
          };
          headers: Record<string, string>;
      }
    | {
          tool: 'tasks.listTasks';
          status: 404;
          body: {
              title: string;
          };
          headers: Record<string, string>;
      }
    | {
          tool: 'tasks.createTask';
          status: 201;
          body: {
              id: string;
          };
          headers: Record<string, string>;
      }
    | {
          tool: 'tasks.comments.addComment';
          status: 201;
          body: {
              text: string;
          };
          headers: Record<string, string>;
      };

describe('useToolResult', () => {
    it('types the result as the method it is given answers', () => {
        const { client } = useView<ToolClient>({
            name: 'Task',
        });

        expectTypeOf(useToolResult(client.tasks.getTask)).toEqualTypeOf<GetTaskResult | undefined>();
    });

    it('takes only a method', () => {
        const { client } = useView<ToolClient>({
            name: 'Task',
        });

        // @ts-expect-error A group is not a method.
        useToolResult(client.tasks);
    });
});

describe('useToolInput', () => {
    it('types the input as the arguments of the method it is given, without headers or fetch options', () => {
        const { client } = useView<ToolClient>({
            name: 'Task',
        });

        expectTypeOf(useToolInput(client.tasks.getTask)).toEqualTypeOf<
            | {
                  params: {
                      id: string;
                  };
              }
            | undefined
        >();
    });

    it('types the input of a method whose arguments are optional', () => {
        const { client } = useView<ToolClient>({
            name: 'Task',
        });

        expectTypeOf(useToolInput(client.tasks.listTasks)).toEqualTypeOf<
            | {
                  query?: {
                      folder?: string;
                  };
              }
            | undefined
        >();
    });
});

describe('useView', () => {
    it('returns the result of whichever tool opened the page, with its route key', () => {
        const { result } = useView<ToolClient>({
            name: 'Task board',
        });

        expectTypeOf(result).toEqualTypeOf<ToolClientResult | undefined>();
        expectTypeOf<ViewResultOf<ToolClient>>().toEqualTypeOf<ToolClientResult>();
    });

    it('narrows the status and body when the page checks the tool', () => {
        const { result } = useView<ToolClient>({
            name: 'Task board',
        });

        if (result?.tool === 'tasks.createTask') {
            expectTypeOf(result.status).toEqualTypeOf<201>();
            expectTypeOf(result.body).toEqualTypeOf<{
                id: string;
            }>();
        }

        if (result?.tool === 'tasks.getTask' && result.status === 404) {
            expectTypeOf(result.body).toEqualTypeOf<{
                title: string;
            }>();
        }
    });

    it('dots the key of a tool in a nested group', () => {
        const { result } = useView<ToolClient>({
            name: 'Task board',
        });

        if (result?.tool === 'tasks.comments.addComment') {
            expectTypeOf(result.body).toEqualTypeOf<{
                text: string;
            }>();
        }

        // @ts-expect-error A tool in a nested group is keyed by its whole path.
        if (result?.tool === 'comments.addComment') {
            return;
        }
    });

    it('returns what the host says about where the page is shown', () => {
        const { host, error } = useView<ToolClient>({
            name: 'Task',
        });

        expectTypeOf(host).toEqualTypeOf<McpUiHostContext | undefined>();
        expectTypeOf(error).toEqualTypeOf<Error | null>();
    });

    it('takes only the display modes MCP Apps names', () => {
        useView<ToolClient>({
            name: 'Task',
            displayModes: ['inline', 'fullscreen'],
        });

        useView<ToolClient>({
            name: 'Task',
            // @ts-expect-error A display mode MCP Apps does not name.
            displayModes: ['sidebar'],
        });
    });
});
