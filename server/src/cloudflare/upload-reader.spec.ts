import { describe, expect, it } from 'vitest';

import { workerUploadReader } from 'src/cloudflare/upload-reader';
import { UploadKind } from 'src/enum';

describe('workerUploadReader', () => {
  it('passes the image file and caption to the activity image route', async () => {
    const form = new FormData();
    form.set('file', new File(['image data'], 'ride.jpg', { type: 'image/jpeg' }));
    form.set('caption', 'The finish');

    const request = new Request('https://kondis.example/upload', { method: 'POST', body: form });
    await expect(workerUploadReader.read(request, undefined, UploadKind.Image)).resolves.toEqual({
      file: { originalname: 'ride.jpg', size: 10, buffer: Buffer.from('image data') },
      caption: 'The finish',
    });
  });
});
