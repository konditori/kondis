import { z } from '@hono/zod-openapi';

export const GeoPointSchema = z
  .object({
    latitude: z.number().min(-90).max(90).describe('Latitude in degrees (WGS 84)'),
    longitude: z.number().min(-180).max(180).describe('Longitude in degrees (WGS 84)'),
  })
  .meta({ id: 'GeoPoint' });

export type GeoPointDto = z.output<typeof GeoPointSchema>;
