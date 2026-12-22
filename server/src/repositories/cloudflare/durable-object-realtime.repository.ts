import { type ArgsOf, type EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import {
  type AddressedPublication,
  hasAudience,
  MAX_PUBLISHED_AUDIENCE,
  REALTIME_LISTENERS_HEADER,
  serializeRealtimeEvent,
  type WebsocketEvent,
} from 'src/realtime/protocol';

export const REALTIME_DURABLE_OBJECT_NAME = 'global';

export type RealtimeFetcher = { fetch: (request: Request | string, init?: RequestInit) => Promise<Response> };

export type DurableObjectNamespaceBinding = {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => RealtimeFetcher;
};

export type RealtimeBindings = {
  REALTIME?: DurableObjectNamespaceBinding;
  // Self-hosted replicas reach the primary process's realtime Durable Object through this service.
  REALTIME_SERVICE?: RealtimeFetcher;
};

// The realtime Durable Object namespace, local or reached through the primary's realtime service.
export const realtimeNamespace = (env: RealtimeBindings): DurableObjectNamespaceBinding | undefined => {
  if (env.REALTIME) {
    return env.REALTIME;
  }
  const service = env.REALTIME_SERVICE;
  return service && { idFromName: (name) => name, get: () => service };
};

/**
Works out who may receive an event, on the publisher's own database connection.
*/
export type AudienceResolver = (event: WebsocketEvent) => Promise<string[]>;

/**
Whether the realtime object had sockets connected the last time this isolate published. It only decides who looks
up an event's audience: the publisher while someone listens, nobody while no one does. An event published before
the publisher has noticed a new listener carries no audience, and the realtime object then looks it up itself.
*/
export type RealtimeListeners = { connected: boolean };
const listeners: RealtimeListeners = { connected: false };

export class DurableObjectRealtimeRepository extends RealtimeRepository {
  constructor(
    private readonly namespace: DurableObjectNamespaceBinding,
    private readonly resolveAudience?: AudienceResolver,
    private readonly listening: RealtimeListeners = listeners,
  ) {
    super();
  }

  async emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void> {
    try {
      await this.publish([serializeRealtimeEvent(event, ...args)]);
    } catch (error) {
      console.warn(`Realtime event ${event} was not delivered`, error);
    }
  }

  /**
  Sends events in one request, in order. Throws when they could not be delivered.
  */
  async publish(events: readonly WebsocketEvent[]): Promise<void> {
    const publications: (WebsocketEvent | AddressedPublication)[] = [];
    for (const event of events) {
      const audience = await this.audienceOf(event);
      publications.push(audience ? { event, audience } : event);
    }
    const response = await this.namespace
      .get(this.namespace.idFromName(REALTIME_DURABLE_OBJECT_NAME))
      .fetch('https://realtime.internal/publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(publications.length === 1 ? publications[0] : publications),
      });
    if (!response.ok) {
      throw new Error(`Realtime Durable Object returned ${response.status}`);
    }
    this.listening.connected = Number(response.headers.get(REALTIME_LISTENERS_HEADER)) > 0;
  }

  /**
  The recipients to send along with the event, or nothing when the realtime object should look them up: no one
  listens, the event is not sent to an audience, the audience is too large to send, or the lookup failed.
  */
  private async audienceOf(event: WebsocketEvent): Promise<string[] | undefined> {
    if (!this.resolveAudience || !this.listening.connected || !hasAudience(event)) {
      return undefined;
    }
    try {
      const audience = await this.resolveAudience(event);
      return audience.length > MAX_PUBLISHED_AUDIENCE ? undefined : audience;
    } catch {
      return undefined;
    }
  }
}
