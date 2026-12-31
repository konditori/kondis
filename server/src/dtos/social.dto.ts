import { z } from '@hono/zod-openapi';

export const SocialUserSchema = z.object({
  id: z.uuid(),
  firstName: z.string(),
  lastName: z.string(),
  avatarUrl: z.string().nullable(),
});
export type SocialUser = z.infer<typeof SocialUserSchema>;

export type ActivityEngagement = {
  activity_id: string;
  like_count: number;
  comment_count: number;
  viewer_liked: boolean | null;
};

export const RelationSchema = z.object({
  following: z.boolean(),
  incomingRequest: z.boolean(),
  outgoingRequest: z.boolean(),
  blockedByViewer: z.boolean(),
  blockedViewer: z.boolean(),
});
export type SocialRelation = z.infer<typeof RelationSchema>;

export const PersonSchema = z.object({ user: SocialUserSchema, relation: RelationSchema });
export const PeopleListSchema = z.array(PersonSchema);

export const RequestSchema = z.object({
  id: z.uuid(),
  createdAt: z.string().datetime(),
  user: SocialUserSchema,
});

export const RequestDirectionSchema = z.enum(['incoming', 'outgoing']).default('incoming');
export const RequestDirectionQuerySchema = z.object({ direction: RequestDirectionSchema });
export const RequestListSchema = z.array(RequestSchema);

export const CommentSchema = z.object({
  id: z.uuid(),
  body: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  user: SocialUserSchema,
});

export const CommentListSchema = z.object({ comments: z.array(CommentSchema), nextCursor: z.string().nullable() });

export const CommentCreateSchema = z.object({ body: z.string().trim().min(1).max(2000) });

export const CommentUpdateSchema = CommentCreateSchema;

export const LikeStateSchema = z.object({ liked: z.boolean(), likeCount: z.number().int().nonnegative() });

export const LikerListSchema = z.array(SocialUserSchema);

export const NotificationSchema = z.object({
  id: z.uuid(),
  type: z.enum(['activity_like', 'activity_comment', 'follow_request']),
  createdAt: z.string().datetime(),
  actor: SocialUserSchema,
  activityId: z.uuid().nullable(),
  activityName: z.string().nullable(),
  readAt: z.string().datetime().nullable(),
});

export const NotificationListSchema = z.object({
  notifications: z.array(NotificationSchema),
  unreadCount: z.number().int().nonnegative(),
});

export const NotificationsReadSchema = z.object({ markedRead: z.boolean() });

export type CommentCreateDto = z.output<typeof CommentCreateSchema>;
export type CommentUpdateDto = z.output<typeof CommentUpdateSchema>;
