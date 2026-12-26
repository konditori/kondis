import { request } from 'node:http';

// Told to stop, workerd takes no new connections and waits for the requests it has. The realtime connection of a
// browser tab or a phone counts as one and never ends, so without this every restart waits for Docker to kill the
// server. The server drops those connections when it is asked to over its private socket. The apps connect again
// by themselves, as they do after any lost connection.
//
// Resolves in any case, within two seconds: a server that cannot answer has to stop too.
export const dropRealtimeConnections = (socketPath) => new Promise((resolve) => {
  const disconnect = request({ socketPath, method: 'POST', path: '/disconnect', signal: AbortSignal.timeout(2000) }, (response) => {
    response.resume();
    response.once('close', resolve);
  });
  disconnect.once('error', resolve);
  disconnect.end();
});

// `node stop.mjs <socket>`, for the shell that watches over a single workerd process (serve.mjs).
if (import.meta.main) {
  await dropRealtimeConnections(process.argv[2]);
}
