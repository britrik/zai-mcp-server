/**
 * Fixed caller-safe errors.
 *
 * SafeError messages are constructed only from fixed strings and variable
 * names. Never attach a cause, stack, URL, response body, environment
 * snapshot, or original exception to one.
 */

export class SafeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SafeError';
    this.code = code;
  }
}

export function toSafeError(error) {
  return error instanceof SafeError
    ? error
    : new SafeError('INTERNAL_ERROR', 'Internal server error');
}

export function configError(variable, constraint) {
  return new SafeError(
    'CONFIG_INVALID',
    `Server configuration error: ${variable} ${constraint}`,
  );
}

export function invalidArguments(message) {
  return new SafeError('TOOL_INVALID_ARGUMENTS', message);
}

export function toolNotFound() {
  return new SafeError('TOOL_NOT_FOUND', 'Tool is not available.');
}

export function protocolError() {
  return new SafeError(
    'PROVIDER_PROTOCOL_ERROR',
    'Provider adapter returned an invalid request definition.',
  );
}

export function invalidResponse() {
  return new SafeError(
    'UPSTREAM_INVALID_RESPONSE',
    'Provider returned an unusable response.',
  );
}
