import { SUCCESS_CODES } from '@oazapfts/runtime';

export * from './fetch-client.js';

// @oazapfts/runtime omits Partial Content from its optimistic success list.
if (!(SUCCESS_CODES as readonly number[]).includes(206)) {
  (SUCCESS_CODES as unknown as number[]).push(206);
}
