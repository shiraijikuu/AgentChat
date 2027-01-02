// Browser-origin boundary for the local HTTP API. This is not per-agent authentication.
import { isIP } from 'node:net';

function canonicalIp(s) {
  const plain = s.replace(/^\[|\]$/g, '');
  const version = isIP(plain);
  if (version === 4) return plain;
  if (version !== 6) return null;
  // URL normalizes valid IPv6 literals, not arbitrary host names.
  return new URL('http://[' + plain + ']').hostname.toLowerCase();
}
function dnsName(s) {
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(s) ? s.toLowerCase() : null;
}
function authority(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(s);
  if (!m || (m[2] && !/^[1-9][0-9]*$/.test(m[2]))) return null;
  const name = canonicalIp(m[1]) || (!m[1].includes('[') && dnsName(m[1]));
  const port = m[2] ? Number(m[2]) : 80;
  return name && port > 0 && port <= 65535 ? { name, port } : null;
}
function singleHeader(req, name) {
  const values = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i].toLowerCase() === name) values.push(req.rawHeaders[i + 1]);
  return values;
}
function permittedNames(bound, localAddress) {
  const out = new Set();
  const configured = canonicalIp(bound) || dnsName(bound);
  const local = canonicalIp(localAddress || '');
  if (configured && configured !== '0.0.0.0' && configured !== '[::]') out.add(configured);
  if (local) out.add(local);
  // A wildcard listener is intentionally configurable. Accept the actual local
  // interface IP of this socket, never an arbitrary HTTP Host or DNS alias.
  if (local?.startsWith('[::ffff:')) {
    const words = /^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/.exec(local);
    if (words) {
      const a = parseInt(words[1], 16), b = parseInt(words[2], 16);
      out.add([a >> 8, a & 255, b >> 8, b & 255].join('.'));
    }
  }
  if (out.has('localhost') || out.has('127.0.0.1') || out.has('[::1]')) {
    out.add('localhost'); out.add('127.0.0.1'); out.add('[::1]');
  }
  return out;
}

export function apiBoundary(req, bound, port) {
  const hosts = singleHeader(req, 'host');
  const h = hosts.length === 1 ? authority(hosts[0]) : null;
  if (!h || h.port !== port || !permittedNames(bound, req.socket.localAddress).has(h.name))
    return { status: 403, code: 'HOST_FORBIDDEN' };
  const origins = singleHeader(req, 'origin');
  if (origins.length) {
    // Origin must serialize exactly one HTTP origin (no path, credentials, query,
    // opaque null, HTTPS, or alternate alias). Absence is valid for local CLI/SSE.
    const m = origins.length === 1 && /^http:\/\/(.+)$/i.exec(origins[0]);
    const o = m && authority(m[1]);
    if (!o || o.name !== h.name || o.port !== h.port)
      return { status: 403, code: 'ORIGIN_FORBIDDEN' };
  }
  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD')
    return { status: 405, code: 'METHOD_FORBIDDEN' };
  if (req.method === 'POST') {
    const types = singleHeader(req, 'content-type');
    if (types.length !== 1 || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(types[0]))
      return { status: 415, code: 'JSON_REQUIRED' };
  }
  return null;
}
