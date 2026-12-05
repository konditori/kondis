export type ImageMetadata = { format?: string; width: number; height: number };
export type ImageVariant = 'avatar' | 'preview' | 'thumbnail';

export type ImageProcessor = {
  metadata(input: Buffer): Promise<ImageMetadata>;
  transform(input: Buffer, variant: ImageVariant): Promise<{ data: Buffer; info: ImageMetadata }>;
};
