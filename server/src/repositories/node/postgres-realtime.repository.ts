import { sql } from 'kysely';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import pg from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

import { type ArgsOf, type EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import { Logger } from 'src/logger';
import {
  commentAuthorId,
  followerBroadcastOwner,
  isWebsocketEvent,
  ownerOnlyEventUser,
  serializeRealtimeEvent,
} from 'src/realtime/protocol';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import type { KondisDatabase } from 'src/types';

export type { ActivityCommentEvent } from 'src/contracts/realtime.repository';

const EVENT_CHANNEL = 'kondis_realtime';
const EVENT_PATHS = new Set(['/events', '/api/v1/events']);
// PostgreSQL refuses a notification of this many bytes or more.
const NOTIFICATION_LIMIT_BYTES = 8000;
const JOB_UPDATE_INTERVAL_MS = 250;
const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024;
const MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET = 100;
const MAX_ACTIVITY_AUTHORIZATION_ATTEMPTS_PER_SOCKET = 100;
const MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS = 8;
const MAX_PENDING_WEBSOCKET_AUTHORIZATIONS = 100;
const WEBSOCKET_AUTHORIZATION_TIMEOUT_MS = 5000;
const SESSION_VALIDATION_INTERVAL_MS = 60_000;
const ActivityIdSchema = z.string().uuid();

type ActivityAuthorizationWaiter = {
  socket: WebSocket;
  resolve: (release: (() => void) | undefined) => void;
};
type EventSocketAuth = { jobDashboard: boolean; sessionId: string; userId?: string };

export class PostgresRealtimeRepository extends RealtimeRepository {
  private readonly logger = new Logger(PostgresRealtimeRepository.name);
  private listener?: pg.Client;
  private reconnectTimer?: NodeJS.Timeout;
  private jobUpdateTimer?: NodeJS.Timeout;
  private sessionValidationTimer?: NodeJS.Timeout;
  private socketServer?: WebSocketServer;
  private httpServer?: Server;
  private upgradeHandler?: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  private readonly socketUsers = new Map<WebSocket, string>();
  private readonly socketSessions = new Map<WebSocket, string>();
  private readonly socketActivities = new Map<WebSocket, Set<string>>();
  private readonly pendingActivitySubscriptions = new Set<WebSocket>();
  private readonly activityAuthorizationAttempts = new Map<WebSocket, number>();
  private readonly activityAuthorizationQueue: ActivityAuthorizationWaiter[] = [];
  private activeActivityAuthorizations = 0;
  private pendingWebSocketAuthorizations = 0;
  private validatingSocketSessions = false;
  private readonly jobDashboardSockets = new Set<WebSocket>();
  private stopped = false;
  private stopPromise?: Promise<void>;

  constructor(
    private readonly db: KondisDatabase,
    private readonly config: Pick<EnvConfigRepository, 'database'>,
    private readonly social: SocialRepository,
    private readonly credentials: SessionRepository,
  ) {
    super();
  }

  async emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void> {
    if (event === 'JobUpdated') {
      this.scheduleJobUpdate();
      return;
    }

    await this.publish(event, ...args);
  }

  private async publish<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void> {
    const message = serializeRealtimeEvent(event, ...args);
    let payload = JSON.stringify(message);
    if (Buffer.byteLength(payload) >= NOTIFICATION_LIMIT_BYTES && 'activity' in message) {
      // Left out, not cut short: a client keeps the description it has when the event brings none.
      payload = JSON.stringify({ ...message, activity: { ...message.activity, description: undefined } });
    }
    try {
      await sql`SELECT pg_notify(${EVENT_CHANNEL}, ${payload})`.execute(this.db);
    } catch (error) {
      // What the event tells about is already saved, so the request or job that caused it must not fail.
      this.logger.warn(`Could not publish ${event}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private scheduleJobUpdate(): void {
    if (this.stopped || this.jobUpdateTimer) {
      return;
    }
    this.jobUpdateTimer = setTimeout(() => {
      this.jobUpdateTimer = undefined;
      void this.publish('JobUpdated');
    }, JOB_UPDATE_INTERVAL_MS);
  }

  async attach(server: Server): Promise<void> {
    this.socketServer = new WebSocketServer({ noServer: true, maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES });
    this.httpServer = server;
    this.upgradeHandler = (request, socket, head) => {
      // The HTTP server stops listening for errors once it hands over the socket, and one nobody hears ends the process.
      socket.on('error', () => socket.destroy());
      const target = URL.parse(request.url ?? '', 'http://localhost');
      if (!target || !EVENT_PATHS.has(target.pathname)) {
        socket.destroy();
        return;
      }
      void this.handleUpgrade(request, socket, head);
    };
    server.on('upgrade', this.upgradeHandler);

    await this.connectListener();
    this.sessionValidationTimer = setInterval(() => void this.validateSocketSessions(), SESSION_VALIDATION_INTERVAL_MS);
    this.sessionValidationTimer.unref();
    this.logger.log('Activity events available at /events and /api/v1/events');
  }

  private async handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (this.pendingWebSocketAuthorizations >= MAX_PENDING_WEBSOCKET_AUTHORIZATIONS) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.pendingWebSocketAuthorizations += 1;
    try {
      const ticket = new URL(request.url ?? '', 'http://localhost').searchParams.get('ticket');
      const authorization = this.credentials
        .findEventTicket(ticket)
        .then((verified) => ({ status: 'verified' as const, verified }))
        .catch((error: unknown) => ({ status: 'error' as const, error }));
      let timeout: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        authorization,
        new Promise<{ status: 'timeout' }>((resolve) => {
          timeout = setTimeout(() => resolve({ status: 'timeout' }), WEBSOCKET_AUTHORIZATION_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timeout);
      if (outcome.status === 'timeout') {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        await authorization;
        return;
      }
      if (outcome.status === 'error') {
        throw outcome.error;
      }
      const { verified } = outcome;
      if (!verified || (verified.scope === 'activity-events' && !verified.userId)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.socketServer?.handleUpgrade(request, socket, head, (client) => {
        this.handleConnection(client, {
          jobDashboard: verified.scope === 'job-events',
          sessionId: verified.sessionId,
          userId: verified.userId ?? undefined,
        });
      });
    } catch (error) {
      this.logger.warn(`WebSocket authentication failed: ${error instanceof Error ? error.message : String(error)}`);
      socket.destroy();
    } finally {
      this.pendingWebSocketAuthorizations -= 1;
    }
  }

  private handleConnection(socket: WebSocket, auth: EventSocketAuth): void {
    socket.on('error', () => {
      // ws completes protocol errors, including oversized payloads, with a close frame.
    });
    this.socketSessions.set(socket, auth.sessionId);
    if (auth.userId) {
      this.socketUsers.set(socket, auth.userId);
    }
    if (auth.jobDashboard) {
      this.jobDashboardSockets.add(socket);
    }
    this.socketActivities.set(socket, new Set());
    void this.validateSocketSession(socket, auth.sessionId);
    if (auth.userId) {
      const userId = auth.userId;
      this.activityAuthorizationAttempts.set(socket, 0);
      socket.on('message', (message) => void this.subscribeToActivity(socket, userId, String(message)));
    }
    socket.once('close', () => {
      this.socketUsers.delete(socket);
      this.socketSessions.delete(socket);
      this.socketActivities.delete(socket);
      this.pendingActivitySubscriptions.delete(socket);
      this.activityAuthorizationAttempts.delete(socket);
      this.cancelQueuedActivityAuthorizations(socket);
      this.jobDashboardSockets.delete(socket);
    });
    socket.send(JSON.stringify({ type: 'connected' }));
  }

  stop(): Promise<void> {
    this.stopPromise ??= this.stopRealtime();
    return this.stopPromise;
  }

  private async stopRealtime(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.jobUpdateTimer);
    clearInterval(this.sessionValidationTimer);
    if (this.httpServer && this.upgradeHandler) {
      this.httpServer.off('upgrade', this.upgradeHandler);
    }
    const socketServer = this.socketServer;
    if (socketServer) {
      for (const socket of socketServer.clients) {
        socket.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        socketServer.close((error) => (error ? reject(error) : resolve()));
      });
    }
    this.socketUsers.clear();
    this.socketSessions.clear();
    this.socketActivities.clear();
    this.pendingActivitySubscriptions.clear();
    this.activityAuthorizationAttempts.clear();
    for (const { resolve } of this.activityAuthorizationQueue.splice(0)) {
      resolve(undefined);
    }
    this.activeActivityAuthorizations = 0;
    this.jobDashboardSockets.clear();
    await this.listener?.end();
    this.listener = undefined;
    this.socketServer = undefined;
    this.httpServer = undefined;
    this.upgradeHandler = undefined;
  }

  private async validateSocketSession(socket: WebSocket, sessionId: string): Promise<void> {
    try {
      const active = await this.credentials.findActiveSessionIds([sessionId]);
      if (this.socketSessions.get(socket) === sessionId && !active.has(sessionId)) {
        socket.close(1008, 'Session expired');
      }
    } catch (error) {
      this.logger.warn(
        `Could not validate WebSocket session: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async validateSocketSessions(): Promise<void> {
    if (this.validatingSocketSessions) {
      return;
    }
    // The answer says nothing about a socket that connects while the query runs.
    const sockets = [...this.socketSessions];
    const sessionIds = [...new Set(sockets.map(([, sessionId]) => sessionId))];
    if (sessionIds.length === 0) {
      return;
    }
    this.validatingSocketSessions = true;
    try {
      const active = await this.credentials.findActiveSessionIds(sessionIds);
      for (const [socket, sessionId] of sockets) {
        if (!active.has(sessionId)) {
          socket.close(1008, 'Session expired');
        }
      }
    } catch (error) {
      this.logger.warn(
        `Could not validate WebSocket sessions: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.validatingSocketSessions = false;
    }
  }

  private async connectListener(): Promise<void> {
    const listener = new pg.Client(this.config.database);
    this.listener = listener;
    listener.on('notification', ({ payload }) => {
      if (payload) {
        void this.broadcast(payload);
      }
    });
    listener.on('error', (error) => {
      this.logger.error(`Event database listener failed: ${error.message}`);
      this.scheduleReconnect(listener);
    });
    listener.once('end', () => this.scheduleReconnect(listener));
    await listener.connect();
    await listener.query(`LISTEN ${EVENT_CHANNEL}`);
  }

  private scheduleReconnect(listener: pg.Client): void {
    if (this.stopped || this.listener !== listener || this.reconnectTimer) {
      return;
    }

    this.listener = undefined;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connectListener().catch((error: unknown) => {
        this.logger.error(
          `Could not reconnect event listener: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.scheduleReconnect(this.listener!);
      });
    }, 1000);
  }

  private async broadcast(payload: string): Promise<void> {
    const revokedSessionId = this.revokedSessionId(payload);
    if (revokedSessionId) {
      for (const [socket, sessionId] of this.socketSessions) {
        if (sessionId === revokedSessionId) {
          socket.close(1008, 'Session revoked');
        }
      }
      return;
    }
    if (this.isJobUpdate(payload)) {
      for (const client of this.jobDashboardSockets) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      }
      return;
    }
    const commentActivityId = this.commentActivityId(payload);
    if (commentActivityId) {
      const blockedUsers = await this.usersBlockedWithCommentAuthor(payload);
      if (!blockedUsers) {
        return;
      }
      const recipients = await this.recipientsFor(payload);
      for (const client of this.socketServer?.clients ?? []) {
        // Only current recipients get the event. A subscription never grants delivery, so a block or
        // unfollow also stops events on sockets that subscribed earlier.
        if (blockedUsers.has(this.socketUsers.get(client) ?? '')) {
          continue;
        }
        const isRecipient = recipients.has(this.socketUsers.get(client) ?? '');
        if (client.readyState === WebSocket.OPEN && isRecipient) {
          client.send(payload);
        }
      }
      return;
    }
    const recipients = await this.recipientsFor(payload);
    if (recipients.size === 0) {
      return;
    }
    for (const client of this.socketServer?.clients ?? []) {
      if (client.readyState === WebSocket.OPEN && recipients.has(this.socketUsers.get(client) ?? '')) {
        client.send(payload);
      }
    }
  }

  private isJobUpdate(payload: string): boolean {
    try {
      return (JSON.parse(payload) as { type?: string }).type === 'job.updated';
    } catch {
      return false;
    }
  }

  private revokedSessionId(payload: string): string | undefined {
    try {
      const event = JSON.parse(payload) as { type?: string; sessionId?: string };
      return event.type === 'session.revoked' ? event.sessionId : undefined;
    } catch {
      return undefined;
    }
  }

  private async recipientsFor(payload: string): Promise<Set<string>> {
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!isWebsocketEvent(parsed)) {
        return new Set();
      }
      const event = parsed;
      if (event.type === 'notification.created' && event.notification.recipientId) {
        return new Set([event.notification.recipientId]);
      }
      const owner = ownerOnlyEventUser(event);
      if (owner) {
        return new Set([owner]);
      }
      const broadcastOwner = followerBroadcastOwner(event);
      const activityId = 'activity' in event ? event.activity.id : undefined;
      if (!activityId && !broadcastOwner) {
        return new Set();
      }
      const activity = broadcastOwner
        ? { user_id: broadcastOwner }
        : await this.db.selectFrom('activity').select('user_id').where('id', '=', activityId!).executeTakeFirst();
      if (!activity?.user_id) {
        return new Set();
      }
      const followers = await this.db
        .selectFrom('user_follow')
        .select('follower_id')
        .where('followee_id', '=', activity.user_id)
        .where(
          sql<boolean>`NOT EXISTS (SELECT 1 FROM user_block b WHERE (b.blocker_id = user_follow.follower_id AND b.blocked_id = ${activity.user_id}::uuid) OR (b.blocker_id = ${activity.user_id}::uuid AND b.blocked_id = user_follow.follower_id))`,
        )
        .execute();
      return new Set([activity.user_id, ...followers.map(({ follower_id }) => follower_id)]);
    } catch (error) {
      this.logger.warn(`Could not route activity event: ${error instanceof Error ? error.message : String(error)}`);
      return new Set();
    }
  }

  /**
  Users who must not receive this comment event because they are in a block relation with its author. Returns
  `undefined` when the event cannot be checked, and the caller then delivers it to no one.
  */
  private async usersBlockedWithCommentAuthor(payload: string): Promise<Set<string> | undefined> {
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!isWebsocketEvent(parsed)) {
        return undefined;
      }
      const authorId = commentAuthorId(parsed);
      return authorId ? await this.social.listBlockRelatedUserIds(authorId) : new Set();
    } catch (error) {
      this.logger.warn(`Could not route comment event: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private async subscribeToActivity(socket: WebSocket, userId: string, message: string): Promise<void> {
    if (this.pendingActivitySubscriptions.has(socket)) {
      return;
    }

    let activityId: string;
    try {
      const subscription = JSON.parse(message) as {
        type?: string;
        activityId?: unknown;
      };
      const parsedActivityId = ActivityIdSchema.safeParse(subscription.activityId);
      if (subscription.type !== 'activity.subscribe' || !parsedActivityId.success) {
        return;
      }
      activityId = parsedActivityId.data;
    } catch {
      // Ignore malformed client messages.
      return;
    }

    const subscriptions = this.socketActivities.get(socket);
    if (
      !subscriptions ||
      subscriptions.has(activityId) ||
      subscriptions.size >= MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET ||
      (this.activityAuthorizationAttempts.get(socket) ?? 0) >= MAX_ACTIVITY_AUTHORIZATION_ATTEMPTS_PER_SOCKET
    ) {
      return;
    }

    this.activityAuthorizationAttempts.set(socket, (this.activityAuthorizationAttempts.get(socket) ?? 0) + 1);
    this.pendingActivitySubscriptions.add(socket);
    let releaseAuthorization: (() => void) | undefined;
    try {
      const authorizationPermit = this.acquireActivityAuthorization(socket);
      releaseAuthorization = authorizationPermit instanceof Promise ? await authorizationPermit : authorizationPermit;
      if (!releaseAuthorization || this.stopped || !this.socketActivities.has(socket)) {
        return;
      }
      if (!(await this.social.canViewActivity(activityId, userId))) {
        return;
      }
      const currentSubscriptions = this.socketActivities.get(socket);
      if (currentSubscriptions && currentSubscriptions.size < MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET) {
        currentSubscriptions.add(activityId);
      }
    } catch {
      // Ignore failed authorization checks without affecting the socket.
    } finally {
      releaseAuthorization?.();
      this.pendingActivitySubscriptions.delete(socket);
    }
  }

  private acquireActivityAuthorization(
    socket: WebSocket,
  ): (() => void) | Promise<(() => void) | undefined> | undefined {
    if (this.stopped || !this.socketActivities.has(socket)) {
      return undefined;
    }
    if (this.activeActivityAuthorizations < MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS) {
      this.activeActivityAuthorizations += 1;
      return this.createActivityAuthorizationRelease();
    }
    return new Promise((resolve) => {
      this.activityAuthorizationQueue.push({ socket, resolve });
    });
  }

  private createActivityAuthorizationRelease(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      if (this.stopped) {
        return;
      }
      this.activeActivityAuthorizations -= 1;
      this.startQueuedActivityAuthorizations();
    };
  }

  private startQueuedActivityAuthorizations(): void {
    while (this.activeActivityAuthorizations < MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS) {
      const waiter = this.activityAuthorizationQueue.shift();
      if (!waiter) {
        return;
      }
      if (!this.socketActivities.has(waiter.socket) || !this.pendingActivitySubscriptions.has(waiter.socket)) {
        waiter.resolve(undefined);
        continue;
      }
      this.activeActivityAuthorizations += 1;
      waiter.resolve(this.createActivityAuthorizationRelease());
    }
  }

  private cancelQueuedActivityAuthorizations(socket: WebSocket): void {
    for (let index = this.activityAuthorizationQueue.length - 1; index >= 0; index -= 1) {
      if (this.activityAuthorizationQueue[index]?.socket === socket) {
        this.activityAuthorizationQueue.splice(index, 1)[0]?.resolve(undefined);
      }
    }
  }

  private commentActivityId(payload: string): string | undefined {
    try {
      const event = JSON.parse(payload) as {
        type?: string;
        activity?: { id?: string };
      };
      return event.type?.startsWith('activity.comment.') ? event.activity?.id : undefined;
    } catch {
      return undefined;
    }
  }
}
