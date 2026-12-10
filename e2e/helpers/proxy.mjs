/**
 * A loopback reverse proxy that signs every request as one user.
 *
 * The app's AUTH_MODE=header trusts identity headers only from a trusted proxy
 * (loopback by default), so the browser cannot set them itself. Each test user
 * gets their own proxy port: the browser opens http://127.0.0.1:<port>/ and the
 * proxy stamps x-user-id / x-user-name / x-user-roles on the way through. The
 * Host header is passed on unchanged so the app's same-origin CSRF check sees
 * the origin the browser actually used, and websocket upgrades are relayed the
 * same way (the live-sync socket needs the identity too).
 */
import http from "node:http";
import net from "node:net";

const IDENTITY_HEADERS = ["x-user-id", "x-user-name", "x-user-email", "x-user-roles"];

/** header pairs with any inbound identity header removed */
function signedHeaders(rawHeaders, user) {
  const pairs = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    if (IDENTITY_HEADERS.includes(name.toLowerCase())) continue;
    pairs.push([name, rawHeaders[i + 1]]);
  }
  pairs.push(["x-user-id", user.id]);
  if (user.name) pairs.push(["x-user-name", user.name]);
  if (user.email) pairs.push(["x-user-email", user.email]);
  if (user.roles?.length) pairs.push(["x-user-roles", user.roles.join(",")]);
  return pairs;
}

function headerObject(pairs) {
  const out = {};
  for (const [name, value] of pairs) {
    const key = name.toLowerCase();
    if (out[key] === undefined) out[key] = value;
    else out[key] = [].concat(out[key], value);
  }
  return out;
}

/**
 * Start one proxy. Resolves to { origin, port, close() }.
 * targetPort is the app server; user is { id, name, email, roles }.
 */
export function startIdentityProxy({ targetPort, targetHost = "127.0.0.1", user }) {
  const proxy = http.createServer((req, res) => {
    const pairs = signedHeaders(req.rawHeaders, user);
    const upstream = http.request(
      {
        host: targetHost,
        port: targetPort,
        method: req.method,
        path: req.url,
        headers: headerObject(pairs),
        agent: false,
      },
      (answer) => {
        res.writeHead(answer.statusCode || 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("upstream unavailable");
    });
    req.pipe(upstream);
  });

  // websocket (and any other Upgrade) is relayed at the byte level: rewriting a
  // 101 handshake with http.request would have to reproduce Sec-WebSocket-*.
  proxy.on("upgrade", (req, socket, head) => {
    const pairs = signedHeaders(req.rawHeaders, user);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [name, value] of pairs) lines.push(`${name}: ${value}`);
    const upstream = net.connect(targetPort, targetHost, () => {
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const drop = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on("error", drop);
    socket.on("error", drop);
  });

  return new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", () => {
      const { port } = proxy.address();
      resolve({
        port,
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            proxy.closeAllConnections?.();
            proxy.close(() => done());
          }),
      });
    });
  });
}
