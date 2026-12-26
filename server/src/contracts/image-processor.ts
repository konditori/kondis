export type ImageMetadata = { format?: string; width: number; height: number };
export type ImageVariant = 'avatar' | 'avatar-small' | 'preview' | 'medium' | 'thumbnail';
export type TransformedImage = { data: Buffer; info: ImageMetadata };

/*
What a new photo needs. An image of a kind that is not kept comes with its metadata alone: nothing resizes it. So
does a photo that could not be resized, with the reason in `error`.
*/
export type IngestedImage = {
  metadata: ImageMetadata;
  variants?: { preview: TransformedImage; thumbnail: TransformedImage };
  error?: string;
};

export type ImageProcessor = {
  metadata(input: Buffer): Promise<ImageMetadata>;
  transform(input: Buffer, variant: ImageVariant): Promise<TransformedImage>;
  // Everything a new photo needs from one reading of it, so its bytes are sent to the processor once.
  ingest(input: Buffer): Promise<IngestedImage>;
};
