// Production deployment of the preview Worker. It exists only to register the
// Durable Object classes that Previews bind; each Preview gets its own
// namespaces. Nothing here serves traffic.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

const notFound = () => new Response('Not Found', { status: 404 });

class Unused extends DurableObject {
  fetch() {
    return notFound();
  }
}

export class DemoLiveTracker extends Unused {}
export class RealtimeDurableObject extends Unused {}
export class DemoDatabaseState extends Unused {}

export class DemoApi extends WorkerEntrypoint {
  fetch() {
    return notFound();
  }
}

export default { fetch: notFound };
