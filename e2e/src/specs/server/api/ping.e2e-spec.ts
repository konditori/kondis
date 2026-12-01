import { runEffect } from 'src/effect';
import { describe, expect, it } from 'vitest';

import { serverControllerPing } from '@kondis/sdk/effect';

describe('GET /ping', () => {
  it('should return pong', async () => {
    const response = await runEffect(serverControllerPing());

    expect(response).toEqual({ status: 'pong' });
  });
});
