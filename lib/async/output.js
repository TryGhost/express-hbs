'use strict';

// Pending output: the promise compiled templates and blocks return when something in
// them is async, and the helpers that combine output that may be pending.

function isThenable(value) {
  return value != null && typeof value.then === 'function';
}

function noop() {}

// Output values only count as pending when they are PendingOutput: what native mode
// makes of an async helper's result, a partial or block that contains one, or
// joinOutput / mapOutput. Other values with a `then` method, such as a context value,
// render as they would with stock Handlebars.
function isPending(value) {
  // The `then` check first: it is cheaper for the strings most output values are.
  return isThenable(value) && value instanceof PendingOutput;
}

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

// Resolves to `values` with their pending values resolved. Other values are kept as
// they are, even if they have a `then` method.
function settlePending(values) {
  return Promise.all(values.map((value) => (isPending(value) ? value : undefined))).then(
    (settled) => values.map((value, i) => (isPending(value) ? settled[i] : value)),
  );
}

function rejected(err) {
  return pending(Promise.reject(err));
}

function stringify(value) {
  return value == null ? '' : String(value);
}

// How compiled templates append a value: `buffer += value`, which prefers valueOf.
function concat(value) {
  return value == null ? '' : '' + value;
}

// Whether `value` is a SafeString wrapping pending block output, e.g.
// `new SafeString(options.fn(this))`. Recognised by its shape, as Handlebars does, so
// that a SafeString from another copy of Handlebars works too. Only this engine
// creates pending output, so `toHTML` is only read on values that hold some.
function isPendingSafeString(value) {
  return value != null && isPending(value.string) && typeof value.toHTML === 'function';
}

// A SafeString wrapping pending block output is pending too: returns its output.
// Other values are returned unchanged.
function unwrapPending(value) {
  return isPendingSafeString(value) ? value.string : value;
}

/**
 * Joins output parts. Returns a string when no part is pending, else a PendingOutput.
 */
function joinOutput(parts) {
  return joinParts(parts, stringify);
}

function joinParts(parts, convert) {
  parts = parts.map(unwrapPending);
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (isPending(parts[i])) {
      // Parts before this one are already converted; convert each part only once.
      const prefix = out;
      return pending(
        settlePending(parts.slice(i)).then((values) => prefix + values.map(convert).join('')),
      );
    }
    out += convert(parts[i]);
  }
  return out;
}

/**
 * Calls `fn` with output as a string, once it is no longer pending. Returns fn's
 * result, or a PendingOutput for it if the output was pending.
 */
function mapOutput(output, fn) {
  output = unwrapPending(output);
  if (!isPending(output)) return fn(stringify(output));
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

// Joins the parts of a compiled template's output, converting values as the template
// itself does.
function finishOutput(parts) {
  return joinParts(parts, concat);
}

module.exports = {
  PendingOutput,
  finishOutput,
  indentLines,
  isPending,
  isPendingSafeString,
  isThenable,
  joinOutput,
  mapOutput,
  noop,
  pending,
  rejected,
  settlePending,
};
