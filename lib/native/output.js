'use strict';

// Pending output: what compiled templates and blocks return when something in them is
// async, and the helpers that combine output that may be pending.
//
// Pending output is lazy. It describes the output as a tree: leaves for the promises
// async helpers return, parts for a block or template that contains them, and maps
// for values that are converted once known (escaping, indentation). No promise is
// created for the tree itself until something waits for it: the render returns, a
// helper awaits block output, or a helper or partial waits for a promised argument.
// Then each node is computed as soon as what it depends on has been (see track), and
// keeps its result, so conversions run once. No helper code runs in the tree: helpers
// that need their block output as a string are async and await it.

// Whether `value` is a promise or another thenable. A `then` getter that throws counts
// as not having one, so such a value renders as it does with stock Handlebars.
function isThenable(value) {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return typeof value.then === 'function';
  } catch {
    return false;
  }
}

function noop() {}

const ignore = () => '';

// Output values only count as pending when they are PendingOutput: what native mode
// makes of an async helper's result, a partial or block that contains one, or
// joinOutput. Other values with a `then` method, such as a context value,
// render as they would with stock Handlebars, and are not even asked for `then`.
function isPending(value) {
  return value instanceof PendingOutput || value instanceof OutputPromise;
}

const STRING_USE_ERROR =
  'Block output that contains async content was used as a string. In block helpers,' +
  ' collect options.fn() results with hbs.joinOutput(parts), or make the helper async' +
  ' (registerPromiseHelper) and await them.';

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

// What a node is doing. Every node starts in one of the first five states and ends
// DONE or FAILED; `value` holds what the state needs.
const WAITING = 0; // A helper's promise has not settled. value: functions to call when it does.
const PARTS = 1; // Output joined from parts. value: the parts; fn converts each.
const MAP = 2; // Output converted once known. value: the output; fn converts it, to a value that isn't pending.
const TEXT = 3; // As MAP, and fn's result is converted to a string too, as templates append it.
const INNER = 4; // Resolves to value, which may be pending output itself.
const DONE = 5; // value: the result.
const FAILED = 6; // value: the error.

class PendingOutput {
  constructor(state, value, fn) {
    this.state = state;
    this.value = value;
    this.fn = fn;
    this.promise = undefined;
    // While its dependencies are tracked: the track() callbacks waiting for it.
    this.waiting = undefined;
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
  // The callbacks of track() calls waiting for it, tracked again now that it settled.
  for (const done of listeners) run(track, node, done);
}

// Pending output for the value `promise` fulfills with, or with what `fn` returns for
// it. The promise's rejection is handled straight away, so one the render no longer
// waits for is not reported as unhandled; the render reports it if it still waits.
function later(promise, fn) {
  const node = new PendingOutput(WAITING, []);
  const reject = (err) => settleNode(node, FAILED, err);
  try {
    // A thenable other than a Promise may fulfill with another thenable, which a
    // Promise would wait for; Promise.resolve() does.
    if (!(promise instanceof Promise)) promise = Promise.resolve(promise);
    promise.then((value) => {
      try {
        // Kept as it is: pending output fn returns stays lazy.
        settleNode(node, INNER, unwrap(fn ? fn(value) : value));
      } catch (err) {
        reject(err);
      }
    }, reject);
  } catch (err) {
    reject(err);
  }
  return node;
}

function pending(thenable) {
  if (thenable instanceof PendingOutput) return thenable;
  if (thenable instanceof OutputPromise) return thenable.output;
  return later(thenable);
}

// Output a helper or partial returned, as compiled templates take it: a render's
// promise (OutputPromise) as its pending output, and a SafeString wrapping pending
// output, e.g. `new SafeString(options.fn(this))`, as pending output for a SafeString
// of the resolved string. Other values as they are.
function unwrap(value) {
  if (value instanceof OutputPromise) return value.output;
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

// map() for the engine's own conversions, whose result is a string by construction.
function text(inner, fn) {
  return new PendingOutput(TEXT, inner, fn);
}

// The value of `value`: pending output whose dependencies have all been computed (see
// track), or a value that isn't pending output. Throws the error it failed with. Every
// node keeps its result, so conversions run once.
function compute(value) {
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
      throw new Error('express-hbs: pending output was computed before it resolved.');
  }
  let result;
  try {
    if (node.state === PARTS) {
      // Converted once and in order.
      const values = node.value;
      let out = '';
      for (let i = 0; i < values.length; i++) out += node.fn(compute(values[i]));
      result = out;
    } else {
      result = compute(node.value);
      if (node.state === MAP) result = node.fn(result);
      else if (node.state === TEXT) result = concat(node.fn(result));
    }
  } catch (err) {
    fail(node, err);
    throw err;
  }
  node.state = DONE;
  node.value = result;
  node.fn = undefined;
  return result;
}

// A node that failed, or whose dependency did, keeps the error, so that it is reported
// straight away wherever else the node is used.
function fail(node, err) {
  node.state = FAILED;
  node.value = err;
  node.fn = undefined;
}

// The promise for a node's resolved value, created once.
function promiseFor(node) {
  if (!node.promise) {
    node.promise = settle(node);
    node.promise.output = node;
  }
  return node.promise;
}

// `value` as pending output that has not been computed yet, else undefined.
function uncomputed(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  if (value instanceof OutputPromise) value = value.output;
  return value instanceof PendingOutput && value.state !== DONE ? value : undefined;
}

// Runs fn(a, b) as a step of track(). Steps nest up to MAX_NESTED deep, and are queued
// past that, to run one after another once the outermost step returns, so that the
// stack stays shallow however deep the output is, and a stack overflow can't stop a
// render from settling. Queued steps take three entries: the function and its two
// arguments.
const MAX_NESTED = 64;
const steps = [];
let nested = 0;

function run(fn, a, b) {
  if (nested >= MAX_NESTED) {
    steps.push(fn, a, b);
    return;
  }
  nested++;
  try {
    fn(a, b);
  } finally {
    nested--;
  }
  if (nested === 0 && steps.length > 0) drainSteps();
}

function drainSteps() {
  nested = 1;
  try {
    for (let i = 0; i < steps.length; i += 3) steps[i](steps[i + 1], steps[i + 2]);
  } finally {
    steps.length = 0;
    nested = 0;
  }
}

// Computes `node` as soon as everything it depends on has been computed, which it
// arranges the same way, and then calls done(false) once it is DONE, or done(true, err)
// once it or anything it depends on has failed. So every function in the tree
// (escaping, indentation, conversions) runs as soon as it can, and a failure anywhere is
// reported straight away rather than once every other promise has settled. A node is
// tracked once however often it is used (output can be shared, e.g. a block's output
// joined twice): later callers wait for that, so the cost grows with the number of
// distinct nodes, not with the size of the output. A helper's promise may settle to
// more pending output (e.g. its blocks' output), which is tracked the same way: a
// WAITING node settles to INNER.
function track(node, done) {
  switch (node.state) {
    case DONE:
      return run(done, false);
    case FAILED:
      return run(done, true, node.value);
    case WAITING:
      // Tracked again once settled (see settleNode): to its value (INNER), which may be
      // more pending output, or FAILED.
      node.value.push(done);
      return;
  }
  if (node.state === PARTS) {
    const values = node.value;
    for (let i = 0; i < values.length; i++) {
      if (uncomputed(values[i])) return trackDependencies(node, done);
    }
  } else if (uncomputed(node.value)) {
    return trackDependencies(node, done);
  }
  computeTracked(node, done);
}

// Tracks what `node` depends on, and then computes it. A function of its own, so that
// only nodes with dependencies left allocate the closure.
function trackDependencies(node, done) {
  if (node.waiting) {
    node.waiting.push(done);
    return;
  }
  node.waiting = [done];
  // One more than the dependencies left, until all of them are being tracked, since a
  // dependency may finish while the next ones are added.
  let remaining = 1;
  let finished = false;
  const onDependency = (failed, err) => {
    if (finished) return;
    if (failed) {
      finished = true;
      fail(node, err);
      finishTracking(node, true, err);
    } else if (--remaining === 0) {
      finished = true;
      try {
        compute(node);
      } catch (err) {
        return finishTracking(node, true, err);
      }
      finishTracking(node, false);
    }
  };
  if (node.state === PARTS) {
    const values = node.value;
    const convert = node.fn !== ignore;
    for (let i = 0; i < values.length && !finished; i++) {
      let dep = uncomputed(values[i]);
      if (dep) {
        // Each part is converted as soon as it is known, rather than once every part
        // is, so that one that fails to convert fails the output straight away instead
        // of waiting for the rest, which may only settle once it has failed. Any part
        // may need converting, e.g. a helper's value or a SafeString (see unwrap), but
        // joins and text() are strings by construction (see compute).
        if (convert && dep.state !== PARTS && dep.state !== TEXT) {
          dep = values[i] = map(dep, node.fn);
        }
        remaining++;
        run(track, dep, onDependency);
      }
    }
  } else {
    remaining++;
    run(track, uncomputed(node.value), onDependency);
  }
  onDependency(false);
}

// Calls the callbacks waiting for `node` (see trackDependencies).
function finishTracking(node, failed, err) {
  const waiting = node.waiting;
  node.waiting = undefined;
  for (const done of waiting) run(done, failed, err);
}

// Computes a node whose dependencies have been computed.
function computeTracked(node, done) {
  try {
    compute(node);
  } catch (err) {
    return run(done, true, err);
  }
  run(done, false);
}

// Resolves `node` (see track) with its value, or rejects with the first error in it.
function settle(node) {
  return new OutputPromise((resolve, reject) => {
    run(track, node, (failed, err) => (failed ? reject(err) : resolve(node.value)));
  });
}

// Pending output for what `fn` returns, called with `values` once their pending values
// have resolved, with those resolved. Other values are kept as they are, even if they
// have a `then` method.
function whenResolved(values, fn) {
  return later(settle(parts(values, ignore)), () => fn(values.map(resolvedValue)));
}

function resolvedValue(value) {
  return isPending(value) ? compute(value) : value;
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
// A `string` or `toHTML` getter that throws counts as not having one, so such a value
// is converted as it is.
function isPendingSafeString(value) {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return isPending(value.string) && typeof value.toHTML === 'function';
  } catch {
    return false;
  }
}

/**
 * Joins output parts. Returns a string when no part is pending, else a PendingOutput.
 */
function joinOutput(values) {
  let out = '';
  let pendingParts;
  for (let i = 0; i < values.length; i++) {
    let value = values[i];
    // A SafeString is joined as its string, so one wrapping pending output is too.
    if (isPendingSafeString(value)) value = value.string;
    if (isPending(value)) {
      if (!pendingParts) pendingParts = [];
      if (out) pendingParts.push(out);
      pendingParts.push(value);
      out = '';
    } else {
      // Converted straight away, as compiled templates do: a value that fails to convert
      // fails the helper call, rather than waiting for the pending parts before it.
      out += stringify(value);
    }
  }
  if (!pendingParts) return out;
  if (out) pendingParts.push(out);
  return parts(pendingParts, stringify);
}

// fn(output as a string), or pending output for it once output resolves. For the
// engine's own conversions (indentation), whose fn returns a string: helpers can't
// pass functions into pending output.
function transform(output, fn) {
  if (isPending(output)) return text(output, (value) => fn(stringify(value)));
  return fn(stringify(output));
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
  noop,
  pending,
  promiseFor,
  rejected,
  text,
  transform,
  unwrap,
  whenResolved,
};
