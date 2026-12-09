import { describe, expectTypeOf, it } from 'vitest';
import { useToolInput, useToolResult, useView } from './react.js';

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

interface ToolClient {
    tasks: {
        getTask: (args: { params: { id: string }; headers?: Record<string, string>; fetchOptions?: RequestInit }) => Promise<GetTaskResult>;
        listTasks: (args?: {
            query?: { folder?: string };
            headers?: Record<string, string>;
            fetchOptions?: RequestInit;
        }) => Promise<GetTaskResult>;
    };
}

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
