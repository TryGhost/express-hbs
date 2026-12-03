'use strict';

// Pending output: the promise compiled templates and blocks return when something in
// them is async, and the helpers that combine output that may be pending.

function isThenable(value) {
  return value != null && typeof value.then === 'function';
}

function noop() {}

class PendingOutput extends Promise {
  static get [Symbol.species]() {
    return Promise;
  }

  [Symbol.toPrimitive]() {
    throw new TypeError(
      'Block output that contains async content was used as a string. In block helpers,' +
        ' collect options.fn() results with hbs.joinOutput(parts), transform them with' +
        ' hbs.mapOutput(output, fn), or make the helper async and await them.',
    );
  }
}

function pending(promise) {
  const out = new PendingOutput((resolve, reject) => {
    promise.then(resolve, reject);
  });
  // The render reports rejections. This stops Node flagging ones that are dropped
  // because the render already failed.
  out.catch(noop);
  return out;
}

function rejected(err) {
  return pending(Promise.reject(err));
}

function stringify(value) {
  return value == null ? '' : String(value);
}

// A SafeString wrapping pending block output, e.g. `new SafeString(options.fn(this))`,
// is pending too: returns its output. Other values are returned unchanged.
function unwrapPending(value) {
  return value != null && typeof value.toHTML === 'function' && isThenable(value.string)
    ? value.string
    : value;
}

/**
 * Joins output parts. Returns a string when no part is pending, else a PendingOutput.
 */
function joinOutput(parts) {
  parts = parts.map(unwrapPending);
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (isThenable(parts[i])) {
      // Parts before this one are already converted; convert each part only once.
      const prefix = out;
      return pending(
        Promise.all(parts.slice(i)).then((values) => prefix + values.map(stringify).join('')),
      );
    }
    out += stringify(parts[i]);
  }
  return out;
}

/**
 * Calls `fn` with output as a string, once it is no longer pending. Returns fn's
 * result, or a PendingOutput for it if the output was pending.
 */
function mapOutput(output, fn) {
  output = unwrapPending(output);
  if (!isThenable(output)) return fn(stringify(output));
  return pending(Promise.resolve(output).then((value) => fn(stringify(value))));
}

function indentLines(string, indent) {
  const lines = string.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] && i + 1 === lines.length) break;
    lines[i] = indent + lines[i];
  }
  return lines.join('\n');
}

module.exports = {
  indentLines,
  isThenable,
  joinOutput,
  mapOutput,
  noop,
  pending,
  rejected,
};
