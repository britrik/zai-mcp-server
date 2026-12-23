import { Buffer } from 'node:buffer';
import { SafeError, invalidResponse, protocolError, toSafeError } from './errors.js';
import metadata from './metadata.cjs';

const MAX_RESPONSE_BYTES = 1048576;
const MAX_PROVIDER_HEADERS = 16;
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SHARED_HEADER_DENYLIST = new Set([
  'authorization',
  'content-type',
  'accept',
  'user-agent',
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
]);
const TIMEOUT_SENTINEL = Symbol('timeout');

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function adapterProtocol(call) {
  try {
    return call();
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw protocolError();
  }
}

function adapterParse(call) {
  try {
    return call();
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw invalidResponse();
  }
}

function validateProviderHeaders(adapter, providerConfig) {
  const supplied = adapterProtocol(() => adapter.providerHeaders(providerConfig));
  if (!isPlainObject(supplied)) throw protocolError();

  const allowed = new Set(
    Array.isArray(adapter.allowedProviderHeaders)
      ? adapter.allowedProviderHeaders.map((name) => String(name).toLowerCase())
      : [],
  );
  const result = Object.create(null);
  const seen = new Set();
  const entries = Object.entries(supplied);
  if (entries.length > MAX_PROVIDER_HEADERS) throw protocolError();

  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (
      !HEADER_NAME.test(name) ||
      !allowed.has(lower) ||
      SHARED_HEADER_DENYLIST.has(lower) ||
      seen.has(lower) ||
      typeof value !== 'string' ||
      /[\r\n\0]/.test(value)
    ) {
      throw protocolError();
    }
    seen.add(lower);
    result[lower] = value;
  }
  return result;
}

function assertJsonMediaType(response) {
  const contentType = response.headers.get('content-type');
  if (typeof contentType !== 'string') throw invalidResponse();
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  if (!/^application\/(?:json|[!#$%&'*+\-.^_`|~0-9a-z]+\+json)$/.test(mediaType)) {
    throw invalidResponse();
  }
}

function responseTooLarge() {
  return new SafeError(
    'UPSTREAM_RESPONSE_TOO_LARGE',
    'Provider response exceeded the size limit.',
  );
}

function abandonBody(body) {
  if (!body) return;
  try {
    if (typeof body.cancel === 'function') {
      Promise.resolve(body.cancel()).catch(() => {});
    } else if (typeof body.destroy === 'function') {
      body.destroy();
    } else if (typeof body.return === 'function') {
      Promise.resolve(body.return()).catch(() => {});
    }
  } catch {
    // The response body is deliberately ignored.
  }
}

async function readDecodedBody(response, signal) {
  const body = response.body;
  if (!body) throw invalidResponse();
  const chunks = [];
  let total = 0;

  const append = (chunk) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_RESPONSE_BYTES) return false;
    chunks.push(buffer);
    return true;
  };

  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const cancelOnAbort = () => {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* ignore */ }
    };
    signal.addEventListener('abort', cancelOnAbort, { once: true });
    try {
      for (;;) {
        if (signal.aborted) throw new Error('aborted');
        const { done, value } = await reader.read();
        if (done) break;
        if (!append(value)) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw responseTooLarge();
        }
      }
    } catch (error) {
      if (error instanceof SafeError) throw error;
      try { await reader.cancel(); } catch { /* ignore */ }
      throw error;
    } finally {
      signal.removeEventListener('abort', cancelOnAbort);
    }
  } else if (typeof body[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator]();
    const returnOnAbort = () => {
      if (typeof iterator.return === 'function') {
        try { Promise.resolve(iterator.return()).catch(() => {}); } catch { /* ignore */ }
      }
    };
    signal.addEventListener('abort', returnOnAbort, { once: true });
    try {
      for (;;) {
        if (signal.aborted) throw new Error('aborted');
        const { done, value } = await iterator.next();
        if (done) break;
        if (!append(value)) {
          if (typeof iterator.return === 'function') {
            try { await iterator.return(); } catch { /* ignore */ }
          }
          throw responseTooLarge();
        }
      }
    } catch (error) {
      if (error instanceof SafeError) throw error;
      if (typeof iterator.return === 'function') {
        try { await iterator.return(); } catch { /* ignore */ }
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', returnOnAbort);
    }
  } else {
    throw invalidResponse();
  }

  return Buffer.concat(chunks, total);
}

async function performCompletion({ config, adapter, operation, fetchImpl, signal }) {
  adapterProtocol(() => adapter.validateConfig(config.providerConfig));
  const body = adapterProtocol(() => adapter.buildBody(operation, config.providerConfig));
  if (!isPlainObject(body)) throw protocolError();

  const providerHeaders = validateProviderHeaders(adapter, config.providerConfig);
  const headers = Object.create(null);
  headers['Content-Type'] = 'application/json';
  headers.Accept = 'application/json';
  headers['User-Agent'] = `${metadata.name}/${metadata.version}`;
  if (config.credential !== undefined) {
    headers.Authorization = `Bearer ${config.credential}`;
  }
  for (const [name, value] of Object.entries(providerHeaders)) {
    headers[name] = value;
  }

  let serialized;
  try {
    serialized = JSON.stringify(body);
  } catch {
    throw protocolError();
  }
  if (typeof serialized !== 'string') throw protocolError();

  let response;
  try {
    response = await fetchImpl(config.endpointUrl, {
      method: 'POST',
      headers,
      body: serialized,
      redirect: 'error',
      signal,
      compress: true,
    });
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw new SafeError('UPSTREAM_NETWORK_ERROR', 'Provider request failed.');
  }

  if (!response || typeof response.status !== 'number') {
    throw new SafeError('UPSTREAM_NETWORK_ERROR', 'Provider request failed.');
  }
  if (response.status < 200 || response.status >= 300) {
    abandonBody(response.body);
    throw new SafeError(
      'UPSTREAM_HTTP_ERROR',
      `Provider request failed with HTTP status ${response.status}.`,
    );
  }

  assertJsonMediaType(response);

  let bytes;
  try {
    bytes = await readDecodedBody(response, signal);
  } catch (error) {
    if (error instanceof SafeError) throw error;
    if (signal.aborted) throw error;
    throw new SafeError('UPSTREAM_NETWORK_ERROR', 'Provider request failed.');
  }

  let decoded;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalidResponse();
  }

  let payload;
  try {
    payload = JSON.parse(decoded);
  } catch {
    throw invalidResponse();
  }

  const text = adapterParse(() => adapter.parseResponse(payload));
  if (typeof text !== 'string' || text.trim() === '') throw invalidResponse();
  // A provider endpoint could reflect the credential it received. Compare a
  // whitespace-normalized form as well so a padded key cannot be echoed back
  // in trimmed form.
  if (config.credential !== undefined) {
    const trimmed = config.credential.trim();
    if (
      text.includes(config.credential) ||
      (trimmed !== '' && trimmed !== config.credential && text.includes(trimmed))
    ) {
      throw invalidResponse();
    }
  }
  return text;
}

export async function executeCompletion({ config, adapter, operation, fetchImpl }) {
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  let rejectTimeout;
  const timeout = new Promise((resolve, reject) => {
    rejectTimeout = reject;
  });

  const operationPromise = performCompletion({
    config,
    adapter,
    operation,
    fetchImpl,
    signal: controller.signal,
  });
  // The race below observes rejection; this prevents an unhandled rejection
  // when the timeout wins before the in-flight operation settles.
  operationPromise.catch(() => {});

  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout(TIMEOUT_SENTINEL);
  }, config.requestTimeoutMs);

  try {
    return await Promise.race([operationPromise, timeout]);
  } catch (error) {
    if (timedOut || error === TIMEOUT_SENTINEL) {
      throw new SafeError('UPSTREAM_TIMEOUT', 'Provider request timed out.');
    }
    if (error instanceof SafeError) throw error;
    throw new SafeError('UPSTREAM_NETWORK_ERROR', 'Provider request failed.');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
