import { connect } from 'node:net';

// Told to stop, workerd takes no new connections and waits for the requests it has. The realtime connection of a
// browser tab or a phone counts as one and never ends, so without this every restart waits for Docker to kill the
// server. The server drops those connections when it is asked to over its private socket. The apps connect again
// by themselves, as they do after any lost connection.
//
// Resolves in any case, within two seconds: a server that cannot answer has to stop too.
export const dropRealtimeConnections = (socketPath) => new Promise((resolve) => {
  const connection = connect(socketPath);
  const unanswered = setTimeout(() => connection.destroy(), 2000);
  connection.once('data', () => connection.destroy());
  connection.on('error', () => {});
  connection.once('close', () => {
    clearTimeout(unanswered);
    resolve();
  });
  // A plain socket, because this runs as a short-lived process at every stop, and loading Node.js's HTTP client takes
  // as long as starting Node.js itself.
  connection.write('POST /disconnect HTTP/1.1\r\nHost: realtime.internal\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
});

// `node stop.mjs <socket>`, for the shell that watches over a single workerd process (serve.mjs).
if (import.meta.main) {
  await dropRealtimeConnections(process.argv[2]);
}
