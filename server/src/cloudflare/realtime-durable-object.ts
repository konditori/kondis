import { createWorkerDatabase, workerDatabaseUrl, type WorkerDatabaseBindings } from 'src/db/worker-postgres';
import { UserRole } from 'src/enum';
import { resolveEventAudience } from 'src/realtime/audience';
import {
  hasAudience,
  isAddressedPublication,
  isWebsocketEvent,
  MAX_PUBLISHED_EVENTS,
  ownerOnlyEventUser,
  REALTIME_LISTENERS_HEADER,
  type WebsocketEvent,
} from 'src/realtime/protocol';
import { SocialRepository } from 'src/repositories/social.repository';

export const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024;
export const MAX_ACTIVITY_SUBSCRIPTIONS_PER_SOCKET = 100;
export const MAX_ACTIVITY_AUTHORIZATION_ATTEMPTS_PER_SOCKET = 100;
export const MAX_CONCURRENT_ACTIVITY_AUTHORIZATIONS = 8;
// How long the self-hosted server has, after it asked for the sockets to be dropped, to stop taking new connections.
// A socket that opens in that time is dropped too.
export const DISCONNECT_DELAY_MS = 200;

type DurableObjectStateLike = {
  acceptWebSocket: (socket: HibernatableWebSocket) => void;
  getWebSockets: () => HibernatableWebSocket[];
  abort: (reason?: string) => void;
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

// A bare event comes first: only a publication without a type of its own may name its recipients.
const toPublished = (value: unknown): { event: WebsocketEvent; audience?: string[] } | undefined => {
  if (isWebsocketEvent(value)) {
    return { event: value };
  }
  return isAddressedPublication(value) ? value : undefined;
};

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
    if (url.pathname === '/disconnect' && request.method === 'POST') {
      return this.disconnect();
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

  /**
  Drops every socket, for a self-hosted server that is about to stop. Only its private socket leads here.

  Aborting the object ends the connections without a close frame, just as a killed server does. A close frame would
  not do: workerd waits for the client's answer to it, which a phone that lost its network never sends, and Android
  apps from before 2026-12-23 do not notice one and would stay disconnected.
  */
  private disconnect(): Response {
    setTimeout(() => this.state.abort('The server is stopping'), DISCONNECT_DELAY_MS);
    return new Response(null, { status: 204 });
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
    let publication: unknown;
    try {
      publication = await request.json();
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    // One publication, or a list of them to send in order.
    const sent: unknown[] = Array.isArray(publication) ? publication : [publication];
    const publications = sent.map((value) => toPublished(value)).filter((value) => value !== undefined);
    if (publications.length > MAX_PUBLISHED_EVENTS || publications.length < sent.length) {
      return new Response('Bad Request', { status: 400 });
    }
    const sockets = this.state.getWebSockets();
    const published = new Response(null, {
      status: 204,
      headers: { [REALTIME_LISTENERS_HEADER]: String(sockets.length) },
    });
    if (sockets.length === 0) {
      // Nobody is connected, so there is no one to work out the recipients for.
      return published;
    }
    for (const { event, audience } of publications) {
      await this.deliver(sockets, event, audience);
    }
    return published;
  }

  private async deliver(
    sockets: readonly HibernatableWebSocket[],
    event: WebsocketEvent,
    named?: string[],
  ): Promise<void> {
    const audience = named ? new Set(named) : await this.audience(event);
    for (const socket of sockets) {
      const attachment = this.attachment(socket);
      if (attachment && this.shouldReceive(attachment, event, audience)) {
        this.send(socket, event);
      }
    }
    if (event.type === 'session.revoked') {
      for (const socket of sockets) {
        if (this.attachment(socket)?.sessionId === event.sessionId) {
          socket.close(1008, 'Session revoked');
        }
      }
    }
  }

  private shouldReceive(connection: SocketAttachment, event: WebsocketEvent, audience: Set<string>): boolean {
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
    // Only the current audience gets the event. A subscription never grants delivery, so a block or
    // unfollow also stops events on sockets that subscribed earlier.
    return audience.has(connection.userId);
  }

  /**
  Looks up who may receive an event whose publisher did not say. That takes a database connection of its own, so
  publishers name the audience themselves whenever they know someone is listening. When the lookup cannot run,
  the event is delivered to no one.
  */
  private async audience(event: WebsocketEvent): Promise<Set<string>> {
    const connectionString = workerDatabaseUrl(this.env);
    if (!hasAudience(event) || !connectionString) {
      return new Set();
    }
    const { db, close } = createWorkerDatabase(connectionString);
    try {
      return new Set(await resolveEventAudience(db, event));
    } catch {
      return new Set();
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
      // An expired socket stays in the list until its client answers the close.
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => this.attachment(socket)?.sessionExpiresAt)
      .filter((value): value is number => value !== undefined);
    if (expiries.length > 0) {
      await this.state.storage.setAlarm(Math.min(...expiries));
    }
  }
}
