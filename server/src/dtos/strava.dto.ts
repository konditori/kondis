import { z } from '@hono/zod-openapi';

export const StravaConnectionSchema = z.object({
  method: z
    .enum(['api', 'session'])
    .nullable()
    .describe('How exports reach Strava: the API application when it is approved, else the session cookie'),
  api: z.object({
    clientId: z.string().nullable(),
    connected: z.boolean().describe('Whether the application has been approved on Strava'),
    athleteName: z.string().nullable(),
  }),
  session: z.object({ saved: z.boolean() }),
});

export const StravaApplicationSchema = z.object({
  clientId: z
    .string()
    .trim()
    .regex(/^\d{1,20}$/, 'The client ID is a number'),
  clientSecret: z.string().trim().min(1).max(256),
});

export const StravaAuthorizeSchema = z.object({
  redirectUri: z.url({ protocol: /^https?$/ }).max(2000),
});

export const StravaAuthorizeResponseSchema = z.object({ url: z.url() });

export const StravaAuthorizeCompleteSchema = z.object({
  code: z.string().min(1).max(512),
  state: z.string().min(1).max(512),
  scope: z.string().max(512).default(''),
});

export const StravaSessionSchema = z.object({
  cookie: z.string().trim().min(1).max(10_000),
});

export const StravaExportSchema = z.object({
  available: z.boolean().describe('Whether Strava is connected, so the activity can be sent'),
  export: z
    .object({
      status: z.enum(['queued', 'uploading', 'done', 'failed']),
      method: z.enum(['api', 'session']).nullable(),
      stravaActivityId: z.string().nullable(),
      url: z.url().nullable(),
      error: z.string().nullable().describe('Why it failed, or what went wrong after Strava had the activity'),
      updatedAt: z.iso.datetime(),
    })
    .nullable(),
});
