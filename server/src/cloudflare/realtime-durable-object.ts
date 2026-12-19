import { sql } from 'kysely';

import { createWorkerDatabase, workerDatabaseUrl, type WorkerDatabaseBindings } from 'src/db/worker-postgres';
import { UserRole } from 'src/enum';
import {
  commentAuthorId,
  followerBroadcastOwner,
  isWebsocketEvent,
  ownerOnlyEventUser,
  type WebsocketEvent,
} from 'src/realtime/protocol';
import { SocialRepository } from 'src/repositories/social.repository';

export const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024;
export const MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET = 100;
export const MAX_ACTIVITY_AUTHORIZATION_ATTEMPTS_PER_SOCKET = 100;
export const MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS = 8;

type DurableObjectStateLike = {
  acceptWebSocket: (socket: HibernatableWebSocket) => void;
  getWebSockets: () => HibernatableWebSocket[];
  storage: { setAlarm: (scheduledTime: number | Date) => Promise<void> };
};
type HibernatableWebSocket = WebSocket & {
  serializeAttachment: (attachment: SocketAttachment) => void;
  deserializeAttachment: () => unknown;
};
type SocketAttachment = {
  role: UserRole;
  sessionId: string;
  userId: string | null;
  sessionExpiresAt: number;
  activityIds: string[];
  authorizationAttempts: number;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const activityId = (event: WebsocketEvent): string | undefined => ('activity' in event ? event.activity.id : undefined);

export class RealtimeDurableObject {
  private activeAuthorizations = 0;

  constructor(
    private readonly state: DurableObjectStateLike,
    private readonly env: WorkerDatabaseBindings,
  ) {}

  fetch(request: Request): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/publish' && request.method === 'POST') {
      return this.publish(request);
    }
    if (
      url.pathname !== '/connect' ||
      request.method !== 'GET' ||
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket'
    ) {
      return new Response('Not Found', { status: 404 });
    }
    return this.connect(url);
  }

  private async connect(url: URL): Promise<Response> {
    // TODO: is this safe?
    const role = url.searchParams.get('scope') === 'job-events' ? UserRole.Admin : UserRole.User;
    const sessionId = url.searchParams.get('sessionId');
    const userId = url.searchParams.get('userId');
    const sessionExpiresAt = Number(url.searchParams.get('sessionExpiresAt'));
    // TODO: consider validating sessionId format and userId format
    if (!sessionId || !Number.isFinite(sessionExpiresAt) || (role === UserRole.User && !userId)) {
      console.warn('Realtime Durable Object rejected connection metadata', {
        role,
        hasSessionId: Boolean(sessionId),
        hasUserId: Boolean(userId),
        hasSessionExpiry: Number.isFinite(sessionExpiresAt),
      });
      return new Response('Unauthorized', { status: 401 });
    }
    const pair = new (
      globalThis as unknown as { WebSocketPair: new () => { 0: WebSocket; 1: HibernatableWebSocket } }
    ).WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    socket.serializeAttachment({
      role,
      sessionId,
      userId: userId ?? null,
      sessionExpiresAt,
      activityIds: [],
      authorizationAttempts: 0,
    });
    this.state.acceptWebSocket(socket);
    await this.scheduleNextExpiry();
    this.send(socket, { type: 'connected' });
    console.log('Realtime Durable Object accepted WebSocket', { role });
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
  }

  async webSocketMessage(socket: HibernatableWebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || new TextEncoder().encode(message).byteLength > MAX_WEBSOCKET_PAYLOAD_BYTES) {
      return;
    }
    const attachment = this.attachment(socket);
    if (!attachment || attachment.role !== UserRole.User || !attachment.userId) {
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(message);
    } catch {
      return;
    }
    if (
      !isObject(value) ||
      (value.type !== 'activity.subscribe' && value.type !== 'activity.unsubscribe') ||
      typeof value.activityId !== 'string' ||
      !/^[\da-f-]{36}$/i.test(value.activityId)
    ) {
      return;
    }
    if (value.type === 'activity.unsubscribe') {
      attachment.activityIds = attachment.activityIds.filter((id) => id !== value.activityId);
      socket.serializeAttachment(attachment);
      return;
    }
    const connectionString = workerDatabaseUrl(this.env);
    if (
      attachment.activityIds.includes(value.activityId) ||
      attachment.activityIds.length >= MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET ||
      attachment.authorizationAttempts >= MAX_ACTIVITY_AUTHORIZATION_ATTEMPTS_PER_SOCKET ||
      !connectionString ||
      this.activeAuthorizations >= MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS
    ) {
      return;
    }
    attachment.authorizationAttempts += 1;
    socket.serializeAttachment(attachment);
    this.activeAuthorizations += 1;
    const { db, close } = createWorkerDatabase(connectionString);
    try {
      if (await new SocialRepository(db).canViewActivity(value.activityId, attachment.userId)) {
        const current = this.attachment(socket);
        if (
          current &&
          current.activityIds.length < MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET &&
          !current.activityIds.includes(value.activityId)
        ) {
          current.activityIds.push(value.activityId);
          socket.serializeAttachment(current);
        }
      }
    } catch {
      // An unavailable authorization database must not terminate a client.
    } finally {
      this.activeAuthorizations -= 1;
      await close();
    }
  }

  webSocketClose(socket: HibernatableWebSocket, code: number, reason: string): void {
    if (socket.readyState === WebSocket.CLOSING) {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    }
  }
  webSocketError(): void {}

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const socket of this.state.getWebSockets()) {
      const attachment = this.attachment(socket);
      if (attachment && attachment.sessionExpiresAt <= now) {
        socket.close(1008, 'Session expired');
      }
    }
    await this.scheduleNextExpiry();
  }

  private async publish(request: Request): Promise<Response> {
    let event: WebsocketEvent;
    try {
      event = await request.json();
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (!isWebsocketEvent(event)) {
      return new Response('Bad Request', { status: 400 });
    }
    if (this.state.getWebSockets().length === 0) {
      // Nobody is connected, so there is no one to work out the recipients for.
      return new Response(null, { status: 204 });
    }
    const blockedUsers = await this.usersBlockedWithCommentAuthor(event);
    if (!blockedUsers) {
      return new Response(null, { status: 204 });
    }
    const recipients = await this.recipients(event);
    for (const socket of this.state.getWebSockets()) {
      const attachment = this.attachment(socket);
      if (
        attachment &&
        !blockedUsers.has(attachment.userId ?? '') &&
        this.shouldReceive(attachment, event, recipients)
      ) {
        this.send(socket, event);
      }
    }
    if (event.type === 'session.revoked') {
      for (const socket of this.state.getWebSockets()) {
        if (this.attachment(socket)?.sessionId === event.sessionId) {
          socket.close(1008, 'Session revoked');
        }
      }
    }
    return new Response(null, { status: 204 });
  }

  private shouldReceive(connection: SocketAttachment, event: WebsocketEvent, recipients: Set<string>): boolean {
    if (event.type === 'job.updated') {
      return connection.role === 'admin';
    }
    if (event.type === 'session.revoked') {
      return connection.sessionId === event.sessionId;
    }
    if (connection.role !== 'user' || !connection.userId) {
      return false;
    }
    if (event.type === 'notification.created') {
      return event.notification.recipientId === connection.userId;
    }
    const owner = ownerOnlyEventUser(event);
    if (owner) {
      return owner === connection.userId;
    }
    if (followerBroadcastOwner(event)) {
      return recipients.has(connection.userId);
    }
    // Only current recipients get the event. A subscription never grants delivery, so a block or
    // unfollow also stops events on sockets that subscribed earlier.
    const id = activityId(event);
    return Boolean(id && recipients.has(connection.userId));
  }

  private async recipients(event: WebsocketEvent): Promise<Set<string>> {
    const id = activityId(event);
    const broadcastOwner = followerBroadcastOwner(event);
    const connectionString = workerDatabaseUrl(this.env);
    if ((!id && !broadcastOwner) || !connectionString) {
      return new Set();
    }
    const { db, close } = createWorkerDatabase(connectionString);
    try {
      const activity = broadcastOwner
        ? { user_id: broadcastOwner }
        : await db.selectFrom('activity').select('user_id').where('id', '=', id!).executeTakeFirst();
      if (!activity?.user_id) {
        return new Set();
      }
      const followers = await db
        .selectFrom('user_follow')
        .select('follower_id')
        .where('followee_id', '=', activity.user_id)
        .where(
          sql<boolean>`NOT EXISTS (SELECT 1 FROM user_block b WHERE (b.blocker_id = user_follow.follower_id AND b.blocked_id = ${activity.user_id}::uuid) OR (b.blocker_id = ${activity.user_id}::uuid AND b.blocked_id = user_follow.follower_id))`,
        )
        .execute();
      return new Set([activity.user_id, ...followers.map(({ follower_id }) => follower_id)]);
    } catch {
      return new Set();
    } finally {
      await close();
    }
  }

  /**
  Users who must not receive this comment event because they are in a block relation with its author. Returns
  `undefined` when the check cannot run, and the event is then delivered to no one.
  */
  private async usersBlockedWithCommentAuthor(event: WebsocketEvent): Promise<Set<string> | undefined> {
    const authorId = commentAuthorId(event);
    if (!authorId) {
      return new Set();
    }
    const connectionString = workerDatabaseUrl(this.env);
    if (!connectionString) {
      return undefined;
    }
    const { db, close } = createWorkerDatabase(connectionString);
    try {
      return await new SocialRepository(db).listBlockRelatedUserIds(authorId);
    } catch {
      return undefined;
    } finally {
      await close();
    }
  }

  private attachment(socket: HibernatableWebSocket): SocketAttachment | undefined {
    const value = socket.deserializeAttachment();
    return isObject(value) &&
      (value.role === UserRole.User || value.role === UserRole.Admin) &&
      typeof value.sessionId === 'string' &&
      typeof value.sessionExpiresAt === 'number' &&
      Array.isArray(value.activityIds)
      ? (value as SocketAttachment)
      : undefined;
  }
  private send(socket: WebSocket, event: unknown): void {
    try {
      socket.send(JSON.stringify(event));
    } catch {
      try {
        socket.close(1011, 'Send failed');
      } catch {
        // Closing an already-closed socket is harmless.
      }
    }
  }
  private async scheduleNextExpiry(): Promise<void> {
    const expiries = this.state
      .getWebSockets()
      .map((socket) => this.attachment(socket)?.sessionExpiresAt)
      .filter((value): value is number => value !== undefined);
    if (expiries.length > 0) {
      await this.state.storage.setAlarm(Math.min(...expiries));
    }
  }
}
