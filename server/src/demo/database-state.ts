// Tracks whether each demo database slot is being seeded or is ready to serve.
//
// A Preview has a single `primary` slot. The main demo can later add `blue` and
// `green` slots and record which one is active here, so switching databases never
// requires a redeploy.

export const DEMO_DATABASE_STATE_NAME = 'demo-database-state';
export const DEMO_DATABASE_SLOTS = ['primary'] as const;
export type DemoDatabaseSlot = (typeof DEMO_DATABASE_SLOTS)[number];

export type DemoDatabaseStatus = 'seeding' | 'ready';
export type DemoDatabaseSlotState = { status: DemoDatabaseStatus; since: number };

export type DemoDatabaseStateNamespaceBinding = {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => {
    fetch: (request: Request | string, init?: RequestInit) => Promise<Response>;
  };
};

type DemoDatabaseStateStorage = {
  get: <T>(key: string) => Promise<T | undefined>;
  put: (key: string, value: DemoDatabaseSlotState) => Promise<void>;
};

const slotKey = (slot: DemoDatabaseSlot) => `demo-database-slot-v1:${slot}`;
const isSlot = (value: string | undefined): value is DemoDatabaseSlot =>
  DEMO_DATABASE_SLOTS.includes(value as DemoDatabaseSlot);

// Actions:
// - `seeding`: CI is about to recreate and seed the slot, so restart its clock.
// - `not-ready`: a request found the slot unseeded. Start the clock only if
//   nothing has, which covers seeding that began without telling us.
// - `ready`: a request found the slot seeded.
const actions = ['seeding', 'not-ready', 'ready'] as const;
type DemoDatabaseAction = (typeof actions)[number];

export class DemoDatabaseState {
  constructor(private readonly state: { storage: DemoDatabaseStateStorage }) {}

  async fetch(request: Request): Promise<Response> {
    const [, slot, action] = new URL(request.url).pathname.split('/', 3);
    if (!isSlot(slot) || request.method !== 'POST' || !actions.includes(action as DemoDatabaseAction)) {
      return new Response('Not Found', { status: 404 });
    }
    return Response.json(await this.record(slot, action as DemoDatabaseAction));
  }

  private async record(slot: DemoDatabaseSlot, action: DemoDatabaseAction): Promise<DemoDatabaseSlotState> {
    const key = slotKey(slot);
    const current = await this.state.storage.get<DemoDatabaseSlotState>(key);
    const now = Date.now();
    let next: DemoDatabaseSlotState | undefined;
    if (action === 'seeding' || (action === 'not-ready' && current?.status !== 'seeding')) {
      next = { status: 'seeding', since: now };
    } else if (action === 'ready' && current?.status !== 'ready') {
      next = { status: 'ready', since: now };
    }
    if (next) {
      await this.state.storage.put(key, next);
    }
    return next ?? current!;
  }
}

export const recordDemoDatabaseState = async (
  namespace: DemoDatabaseStateNamespaceBinding,
  slot: DemoDatabaseSlot,
  action: DemoDatabaseAction,
): Promise<DemoDatabaseSlotState> => {
  const stub = namespace.get(namespace.idFromName(DEMO_DATABASE_STATE_NAME));
  const response = await stub.fetch(`https://demo-database-state.internal/${slot}/${action}`, { method: 'POST' });
  if (!response.ok) {
    throw new Error(`Demo database state returned HTTP ${response.status}`);
  }
  return (await response.json()) as DemoDatabaseSlotState;
};

// `POST /__demo/database/{slot}/seeding` lets CI restart a slot's clock just before
// it recreates the database. Cloudflare Access protects the hostname.
export const DEMO_DATABASE_CONTROL_PREFIX = '/__demo/database/';

export const handleDemoDatabaseControl = async (
  request: Request,
  namespace: DemoDatabaseStateNamespaceBinding,
): Promise<Response | undefined> => {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(DEMO_DATABASE_CONTROL_PREFIX)) {
    return undefined;
  }
  const [slot, action, ...rest] = pathname.slice(DEMO_DATABASE_CONTROL_PREFIX.length).split('/');
  if (request.method !== 'POST' || !isSlot(slot) || action !== 'seeding' || rest.length > 0) {
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
  }
  return Response.json(await recordDemoDatabaseState(namespace, slot, 'seeding'));
};
