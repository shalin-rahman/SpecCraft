// Offline guard for the CI `offline` job (spec 019, AC-11). Load it before anything else:
//   NODE_OPTIONS=--import=<file URL of this file> node scripts/run-tests.js
// Any connection or DNS lookup for a host other than loopback throws
// `Network access blocked: <host>`. Unix sockets and Windows named pipes are allowed.
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";

const ALLOWED = new Set(["127.0.0.1", "::1", "localhost"]);

export function isAllowedHost(host) {
  if (host === undefined || host === null || host === "") return true; // Node's default host is localhost
  return ALLOWED.has(String(host).replace(/^\[|\]$/g, "").toLowerCase());
}

function blocked(host) {
  return new Error(`Network access blocked: ${host}`);
}

function guard(host) {
  if (!isAllowedHost(host)) throw blocked(host);
}

// Looking up an IP literal sends no query (servers binding 0.0.0.0 do this), so only names are
// checked here. Outbound connections to any non-loopback IP are still stopped by the connect guards.
function guardLookup(hostname) {
  if (net.isIP(String(hostname)) === 0) guard(hostname);
}

// Host named by net/tls connect arguments, or null for a socket path.
// Forms: (options[, cb]), (port[, host][, cb]), (path[, cb]); Socket#connect may also get one normalized array.
export function connectHost(args) {
  const list = Array.isArray(args[0]) ? args[0] : args;
  const [first, second] = list;
  if (first && typeof first === "object") return first.path ? null : first.host ?? first.hostname ?? "localhost";
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  return typeof second === "string" ? second : "localhost";
}

function wrapConnect(target, name) {
  const original = target[name];
  target[name] = function blockedConnect(...args) {
    const host = connectHost(args);
    if (host !== null) guard(host);
    return original.apply(this, args);
  };
}

wrapConnect(net, "connect");
wrapConnect(net, "createConnection");
wrapConnect(net.Socket.prototype, "connect");
wrapConnect(tls, "connect");

const lookup = dns.lookup;
dns.lookup = function blockedLookup(hostname, ...rest) {
  guardLookup(hostname);
  return lookup.call(this, hostname, ...rest);
};
const lookupPromise = dns.promises.lookup;
dns.promises.lookup = async function blockedLookupPromise(hostname, ...rest) {
  guardLookup(hostname);
  return lookupPromise.call(this, hostname, ...rest);
};

if (typeof globalThis.fetch === "function") {
  const fetch = globalThis.fetch;
  globalThis.fetch = async function blockedFetch(input, init) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    guard(url.hostname);
    return fetch(input, init);
  };
}

// Named ESM imports (`import { connect } from "node:net"`) see the patched functions too.
syncBuiltinESMExports();
