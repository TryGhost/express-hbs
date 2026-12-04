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

const LEAF = 0;
const PARTS = 1;
const MAP = 2;

const PENDING = 0;
const FULFILLED = 1;
const REJECTED = 2;

// Returned by compute() while a leaf the value depends on has not settled.
const HOLE = Symbol('pending');

class PendingOutput {
  constructor(kind) {
    this.kind = kind;
    // LEAF: state, value (the settled value or reason) and the functions to call when
    // it settles. PARTS: parts and convert. MAP: inner and fn. Once computed: done and
    // result, or error.
    this.state = PENDING;
    this.value = undefined;
    this.listeners = undefined;
    this.parts = undefined;
    this.convert = undefined;
    this.inner = undefined;
    this.fn = undefined;
    this.applied = false;
    this.mapped = undefined;
    this.done = false;
    this.result = undefined;
    this.error = undefined;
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

function settleLeaf(leaf, state, value) {
  if (leaf.state !== PENDING) return;
  leaf.state = state;
  leaf.value = value;
  const listeners = leaf.listeners;
  leaf.listeners = undefined;
  if (listeners) for (const listener of listeners) listener(state === REJECTED);
}

// Pending output for the value of `thenable`. It handles the thenable's rejection
// straight away, so one the render no longer waits for is not reported as unhandled;
// the render reports it if it is still waiting.
function pending(thenable) {
  if (thenable instanceof PendingOutput) return thenable;
  if (thenable instanceof OutputPromise) return thenable.output;
  const leaf = new PendingOutput(LEAF);
  try {
    thenable.then(
      (value) => settleLeaf(leaf, FULFILLED, value),
      (err) => settleLeaf(leaf, REJECTED, err),
    );
  } catch (err) {
    settleLeaf(leaf, REJECTED, err);
  }
  return leaf;
}

// Pending output for what `fn` returns, called with the value of `promise` once it
// has fulfilled. What fn returns is kept as it is, so pending output it returns stays
// lazy instead of being adopted by a promise.
function later(promise, fn) {
  const leaf = new PendingOutput(LEAF);
  promise.then(
    (value) => {
      let result;
      try {
        result = fn(value);
      } catch (err) {
        settleLeaf(leaf, REJECTED, err);
        return;
      }
      settleLeaf(leaf, FULFILLED, result);
    },
    (err) => settleLeaf(leaf, REJECTED, err),
  );
  return leaf;
}

function rejected(err) {
  const leaf = new PendingOutput(LEAF);
  leaf.state = REJECTED;
  leaf.value = err;
  return leaf;
}

function parts(values, convert) {
  const node = new PendingOutput(PARTS);
  node.parts = values;
  node.convert = convert;
  return node;
}

function map(inner, fn) {
  const node = new PendingOutput(MAP);
  node.inner = inner;
  node.fn = fn;
  return node;
}

// The value of `value` with its pending output resolved, HOLE if a leaf it depends on
// has not settled (pushed to `waits`), or throws the error it failed with. A
// SafeString wrapping pending output becomes a SafeString of the resolved string.
function compute(value, waits) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof OutputPromise) value = value.output;
  if (!(value instanceof PendingOutput)) {
    if (isPendingSafeString(value)) {
      const string = compute(value.string, waits);
      return string === HOLE ? HOLE : new value.constructor(string);
    }
    return value;
  }
  const node = value;
  if (node.done) return node.result;
  if (node.kind === LEAF) {
    if (node.state === PENDING) {
      waits.push(node);
      return HOLE;
    }
    if (node.state === REJECTED) throw node.value;
    const result = compute(node.value, waits);
    if (result !== HOLE) finish(node, result);
    return result;
  }
  if (node.error !== undefined) throw node.error;
  try {
    if (node.kind === PARTS) {
      const values = node.parts;
      let hole = false;
      let out = '';
      for (let i = 0; i < values.length; i++) {
        const part = compute(values[i], waits);
        // Keep going, so that every leaf the parts wait for is known at once.
        if (part === HOLE) hole = true;
        else if (!hole) out += node.convert(part);
      }
      // Pending parts keep their results, so the next attempt only joins again.
      if (hole) return HOLE;
      finish(node, out);
      return out;
    }
    // MAP: fn runs once, when the inner value is known.
    if (!node.applied) {
      const inner = compute(node.inner, waits);
      if (inner === HOLE) return HOLE;
      node.applied = true;
      node.mapped = node.fn(inner);
      node.inner = undefined;
    }
    const result = compute(node.mapped, waits);
    if (result !== HOLE) finish(node, result);
    return result;
  } catch (err) {
    node.error = err;
    throw err;
  }
}

function finish(node, result) {
  node.done = true;
  node.result = result;
  // Drop references the result no longer needs.
  node.value = undefined;
  node.parts = undefined;
  node.inner = undefined;
  node.fn = undefined;
  node.mapped = undefined;
}

// The promise for a node's resolved value, created once.
function promiseFor(node) {
  if (!node.promise) {
    node.promise = settle(node);
    node.promise.output = node;
  }
  return node.promise;
}

// Resolves `value`, waiting for the leaves it depends on as often as needed: a leaf may
// settle to more pending output (e.g. an async helper that returns block output).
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
      let live = true;
      const onSettled = (failed) => {
        if (!live) return;
        if (failed || --remaining === 0) {
          live = false;
          attempt();
        }
      };
      for (const leaf of waits) {
        if (leaf.state !== PENDING) onSettled(leaf.state === REJECTED);
        else (leaf.listeners || (leaf.listeners = [])).push(onSettled);
        if (!live) return;
      }
    };
    attempt();
  });
}

// Resolves to `values` with their pending values resolved. Other values are kept as
// they are, even if they have a `then` method.
function settlePending(values) {
  return settle(parts(values, ignore)).then(() => values.map(resolvedValue));
}

function resolvedValue(value) {
  if (!isPending(value)) return isPendingSafeString(value) ? compute(value, []) : value;
  return value.done ? value.result : compute(value, []);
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
    if (isPending(value) || isPendingSafeString(value)) {
      return parts(out ? [out, ...values.slice(i)] : values.slice(i), stringify);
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
  isPendingSafeString,
  isThenable,
  joinOutput,
  later,
  map,
  mapOutput,
  noop,
  pending,
  promiseFor,
  rejected,
  settlePending,
};
