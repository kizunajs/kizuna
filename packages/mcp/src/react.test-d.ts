import { describe, expectTypeOf, it } from 'vitest';
import { useToolResult, useView } from './react.js';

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
        getTask: (args: { params: { id: string } }) => Promise<GetTaskResult>;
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
