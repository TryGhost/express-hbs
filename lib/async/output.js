'use strict';

// Pending output: what compiled templates and blocks return when something in them is
// async, and the helpers that combine output that may be pending.
//
// Pending output is lazy. It describes the output as a tree: leaves for the promises
// async helpers return, parts for a block or template that contains them, and maps
// for values that are converted once known (escaping, mapOutput). No promise is
// created for the tree itself until something waits for it: the render returns, a
// helper awaits block output, or a helper or partial waits for a promised argument.
// Then the tree is resolved in one pass once its leaves have settled, and every node
// keeps its result, so functions in it run once.

function isThenable(value) {
  return value != null && typeof value.then === 'function';
}

function noop() {}

const ignore = () => '';

// Output values only count as pending when they are PendingOutput: what native mode
// makes of an async helper's result, a partial or block that contains one, or
// joinOutput / mapOutput. Other values with a `then` method, such as a context value,
// render as they would with stock Handlebars.
function isPending(value) {
  // The `then` check first: it is cheaper for the strings most output values are.
  return isThenable(value) && (value instanceof PendingOutput || value instanceof OutputPromise);
}

const STRING_USE_ERROR =
  'Block output that contains async content was used as a string. In block helpers,' +
  ' collect options.fn() results with hbs.joinOutput(parts), transform them with' +
  ' hbs.mapOutput(output, fn), or make the helper async and await them.';

// The promise a render returns, and the one pending output's then() uses. It keeps the
// output it resolves, so passing it back in (e.g. a template a helper renders, to
// joinOutput) is pending output again rather than another promise to wait for.
class OutputPromise extends Promise {
  static get [Symbol.species]() {
    return Promise;
  }

  [Symbol.toPrimitive]() {
    throw new TypeError(STRING_USE_ERROR);
  }
}

// What a node is doing. Every node starts in one of the first four states and ends
// DONE or FAILED; `value` holds what the state needs.
const WAITING = 0; // A helper's promise has not settled. value: functions to call when it does.
const PARTS = 1; // Output joined from parts. value: the parts; fn converts each.
const MAP = 2; // Output converted once known. value: the output; fn converts it.
const INNER = 3; // Resolves to value, which may be pending output itself.
const DONE = 4; // value: the result.
const FAILED = 5; // value: the error.

// Returned by compute() while a promise the value depends on has not settled.
const HOLE = Symbol('pending');

class PendingOutput {
  constructor(state, value, fn) {
    this.state = state;
    this.value = value;
    this.fn = fn;
    this.promise = undefined;
  }

  // Thenable on purpose: helpers await block output, and templates return it.
  // oxlint-disable-next-line unicorn/no-thenable
  then(onFulfilled, onRejected) {
    return promiseFor(this).then(onFulfilled, onRejected);
  }

  catch(onRejected) {
    return promiseFor(this).catch(onRejected);
  }

  finally(onFinally) {
    return promiseFor(this).finally(onFinally);
  }

  [Symbol.toPrimitive]() {
    throw new TypeError(STRING_USE_ERROR);
  }
}

PendingOutput.prototype[Symbol.toStringTag] = 'PendingOutput';

function settleNode(node, state, value) {
  if (node.state !== WAITING) return;
  const listeners = node.value;
  node.state = state;
  node.value = value;
  for (const listener of listeners) listener(state === FAILED);
}

// Pending output for the value `promise` fulfills with, or with what `fn` returns for
// it. The promise's rejection is handled straight away, so one the render no longer
// waits for is not reported as unhandled; the render reports it if it still waits.
function later(promise, fn) {
  const node = new PendingOutput(WAITING, []);
  const fail = (err) => settleNode(node, FAILED, err);
  try {
    promise.then((value) => {
      try {
        // Kept as it is: pending output fn returns stays lazy.
        settleNode(node, INNER, unwrap(fn ? fn(value) : value));
      } catch (err) {
        fail(err);
      }
    }, fail);
  } catch (err) {
    fail(err);
  }
  return node;
}

function pending(thenable) {
  if (thenable instanceof PendingOutput) return thenable;
  if (thenable instanceof OutputPromise) return thenable.output;
  return later(thenable);
}

// A SafeString wrapping pending output, e.g. `new SafeString(options.fn(this))`, as
// pending output for a SafeString of the resolved string. Other values as they are.
function unwrap(value) {
  if (!isPendingSafeString(value)) return value;
  const SafeString = value.constructor;
  return map(value.string, (string) => new SafeString(string));
}

function rejected(err) {
  return new PendingOutput(FAILED, err);
}

function parts(values, convert) {
  return new PendingOutput(PARTS, values, convert);
}

function map(inner, fn) {
  return new PendingOutput(MAP, inner, fn);
}

// The value of `value` with its pending output resolved, HOLE if a promise it depends
// on has not settled (its node is pushed to `waits`), or throws the error it failed
// with. Every node keeps its result, so the next attempt picks up where this one
// stopped and functions run once.
function compute(value, waits) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof OutputPromise) value = value.output;
  if (!(value instanceof PendingOutput)) return value;
  const node = value;
  switch (node.state) {
    case DONE:
      return node.value;
    case FAILED:
      throw node.value;
    case WAITING:
      waits.push(node);
      return HOLE;
  }
  let result;
  try {
    if (node.state === PARTS) {
      const values = node.value;
      // Every part first, so that every promise the parts wait for is known at once.
      for (let i = 0; i < values.length; i++) {
        if (compute(values[i], waits) === HOLE) result = HOLE;
      }
      if (result === HOLE) return HOLE;
      // Then convert them, once and in order. Computing a part again only reads the
      // result it keeps.
      let out = '';
      for (let i = 0; i < values.length; i++) out += node.fn(compute(values[i], waits));
      result = out;
    } else {
      if (node.state === MAP) {
        const inner = compute(node.value, waits);
        if (inner === HOLE) return HOLE;
        const mapped = node.fn(inner);
        node.state = INNER;
        // A promise fn returns (e.g. an async mapOutput function) is waited for.
        node.value = isThenable(mapped) ? pending(mapped) : unwrap(mapped);
      }
      result = compute(node.value, waits);
      if (result === HOLE) return HOLE;
    }
  } catch (err) {
    node.state = FAILED;
    node.value = err;
    node.fn = undefined;
    throw err;
  }
  node.state = DONE;
  node.value = result;
  node.fn = undefined;
  return result;
}

// The promise for a node's resolved value, created once.
function promiseFor(node) {
  if (!node.promise) {
    node.promise = settle(node);
    node.promise.output = node;
  }
  return node.promise;
}

// Resolves `value`: computes it, and while promises it depends on are pending, waits
// until they have all settled, or one has failed, and computes it again. Again, because
// a promise may settle to more pending output (e.g. a helper that returns block output).
function settle(value) {
  return new OutputPromise((resolve, reject) => {
    const attempt = () => {
      const waits = [];
      let result;
      try {
        result = compute(value, waits);
      } catch (err) {
        reject(err);
        return;
      }
      if (result !== HOLE) {
        resolve(result);
        return;
      }
      let remaining = waits.length;
      const onSettled = (failed) => {
        if (remaining > 0 && (failed || --remaining === 0)) {
          remaining = 0;
          attempt();
        }
      };
      for (const node of waits) node.value.push(onSettled);
    };
    attempt();
  });
}

// Pending output for what `fn` returns, called with `values` once their pending values
// have resolved, with those resolved. Other values are kept as they are, even if they
// have a `then` method.
function whenResolved(values, fn) {
  return later(settle(parts(values, ignore)), () => fn(values.map(resolvedValue)));
}

function resolvedValue(value) {
  return isPending(value) ? compute(value, []) : value;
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

/**
 * Joins output parts. Returns a string when no part is pending, else a PendingOutput.
 */
function joinOutput(values) {
  let out = '';
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    // A SafeString is joined as its string, so one wrapping pending output is too.
    if (isPending(value) || isPendingSafeString(value)) {
      const rest = values.slice(i).map((v) => (isPendingSafeString(v) ? v.string : v));
      return parts(out ? [out, ...rest] : rest, stringify);
    }
    out += stringify(value);
  }
  return out;
}

/**
 * Calls `fn` with output as a string, once it is no longer pending. Returns fn's
 * result, or a PendingOutput for it if the output was pending.
 */
function mapOutput(output, fn) {
  if (isPendingSafeString(output)) output = output.string;
  if (!isPending(output)) return fn(stringify(output));
  return map(output, (value) => fn(stringify(value)));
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
function finishOutput(values) {
  return parts(values, concat);
}

module.exports = {
  PendingOutput,
  finishOutput,
  indentLines,
  isPending,
  isThenable,
  joinOutput,
  map,
  mapOutput,
  noop,
  pending,
  promiseFor,
  rejected,
  unwrap,
  whenResolved,
};
