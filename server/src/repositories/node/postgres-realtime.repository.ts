import { sql } from 'kysely';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import pg from 'pg';
import { WebSocket, WebSocketServer } from 'ws';

import { type ArgsOf, type EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import { ConsoleLogger } from 'src/logger';
import { resolveEventAudience } from 'src/realtime/audience';
import {
  isWebsocketEvent,
  ownerOnlyEventUser,
  serializeRealtimeEvent,
  type WebsocketEvent,
} from 'src/realtime/protocol';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import type { KondisDatabase } from 'src/types';

const EVENT_CHANNEL = 'kondis_realtime';
const EVENT_PATHS = new Set(['/events', '/api/v1/events']);
// PostgreSQL refuses a notification of this many bytes or more.
const NOTIFICATION_LIMIT_BYTES = 8000;
const JOB_UPDATE_INTERVAL_MS = 250;
const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024;
const MAX_PENDING_WEBSOCKET_AUTHORIZATIONS = 100;
const WEBSOCKET_AUTHORIZATION_TIMEOUT_MS = 5000;
const SESSION_VALIDATION_INTERVAL_MS = 60_000;
type EventSocketAuth = { jobDashboard: boolean; sessionId: string; userId?: string };

export class PostgresRealtimeRepository extends RealtimeRepository {
  private readonly logger = new ConsoleLogger(PostgresRealtimeRepository.name);
  private listener?: pg.Client;
  private reconnectTimer?: NodeJS.Timeout;
  private jobUpdateTimer?: NodeJS.Timeout;
  private sessionValidationTimer?: NodeJS.Timeout;
  private socketServer?: WebSocketServer;
  private httpServer?: Server;
  private upgradeHandler?: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  private readonly socketUsers = new Map<WebSocket, string>();
  private readonly socketSessions = new Map<WebSocket, string>();
  private pendingWebSocketAuthorizations = 0;
  private validatingSocketSessions = false;
  private readonly jobDashboardSockets = new Set<WebSocket>();
  private stopped = false;
  private stopPromise?: Promise<void>;

  constructor(
    private readonly db: KondisDatabase,
    private readonly config: Pick<EnvConfigRepository, 'database'>,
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
    void this.validateSocketSession(socket, auth.sessionId);
    socket.once('close', () => {
      this.socketUsers.delete(socket);
      this.socketSessions.delete(socket);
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
    const event: unknown = JSON.parse(payload);
    if (!isWebsocketEvent(event)) {
      return;
    }
    if (event.type === 'session.revoked') {
      for (const [socket, sessionId] of this.socketSessions) {
        if (sessionId === event.sessionId) {
          socket.close(1008, 'Session revoked');
        }
      }
      return;
    }
    if (event.type === 'job.updated') {
      for (const client of this.jobDashboardSockets) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      }
      return;
    }
    const recipients = await this.recipientsFor(event);
    for (const [client, userId] of this.socketUsers) {
      if (client.readyState === WebSocket.OPEN && recipients.has(userId)) {
        client.send(payload);
      }
    }
  }

  private async recipientsFor(event: WebsocketEvent): Promise<Set<string>> {
    const recipient =
      event.type === 'notification.created' ? event.notification.recipientId : ownerOnlyEventUser(event);
    if (recipient) {
      return new Set([recipient]);
    }
    try {
      return new Set(await resolveEventAudience(this.db, event));
    } catch (error) {
      this.logger.warn(`Could not route activity event: ${error instanceof Error ? error.message : String(error)}`);
      return new Set();
    }
  }
}
