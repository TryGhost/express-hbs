'use strict';

// The functions compiled templates call: helper calls, partials and output parts, with
// the async and partial depth limits.

const {
  indentLines,
  isThenable,
  joinOutput,
  mapOutput,
  noop,
  pending,
  rejected,
} = require('./output');

// Depths are stored in data frames under private keys, so @data passed in by the
// caller can't set them.
const DEPTH_KEY = Symbol('express-hbs async depth');
const DEPTH_CODE = 'ASYNC_HELPER_DEPTH_EXCEEDED';
const PARTIAL_DEPTH_KEY = Symbol('express-hbs partial depth');
const PARTIAL_DEPTH_CODE = 'PARTIAL_DEPTH_EXCEEDED';
// Far deeper than templates nest partials in practice, and well within the call stack.
const MAX_PARTIAL_DEPTH = 128;

// A depth stored in a data frame or the frames it was created from. Handlebars'
// createFrame, which each and partials use, copies only string keys but links the
// frame it copied as _parent.
function frameDepth(data, key) {
  for (let frame = data; frame && typeof frame === 'object'; frame = frame._parent) {
    if (Object.prototype.hasOwnProperty.call(frame, key)) return frame[key];
  }
  return 0;
}

// Whether any value of a helper or partial hash is pending. Checked on every call, so
// it allocates nothing.
function hasPendingValue(hash) {
  for (const key in hash) {
    if (isThenable(hash[key])) return true;
  }
  return false;
}

// Waits for the pending values of `hash` and stores the resolved values in it.
function resolveHash(hash) {
  if (!hash) return undefined;
  const keys = Object.keys(hash).filter((key) => isThenable(hash[key]));
  return Promise.all(keys.map((key) => hash[key])).then((values) => {
    keys.forEach((key, i) => {
      hash[key] = values[i];
    });
  });
}

function partialDepthError(name) {
  const err = new Error(
    `Partials are nested more than ${MAX_PARTIAL_DEPTH} levels deep` +
      `${typeof name === 'string' ? ` at "${name}"` : ''}. Does a partial include itself?`,
  );
  err.code = PARTIAL_DEPTH_CODE;
  err.maxPartialDepth = MAX_PARTIAL_DEPTH;
  return err;
}

function depthError(maxAsyncDepth, depth) {
  const err = new Error(`Async helpers are nested more than ${maxAsyncDepth} levels deep.`);
  err.code = DEPTH_CODE;
  err.maxAsyncDepth = maxAsyncDepth;
  err.depth = depth;
  return err;
}

// Copies a data frame and its parents. Used when a block runs later than it was
// called: block helpers commonly reuse one frame and update @index etc. in a loop.
function snapshotFrame(data) {
  if (!data || typeof data !== 'object') return data;
  // Spread, not Object.assign: an own "__proto__" key must stay a plain property
  // instead of replacing the copy's prototype.
  const copy = { ...data };
  if (data._parent) copy._parent = snapshotFrame(data._parent);
  return copy;
}

// Makes options.fn / options.inverse, which render later, render with `data` merged
// into their data frame and with the partials in scope now. Inline partials are only
// on the container while the template that defines them runs, and blocks read the
// container's partials when they render.
function rebindBlocks(container, options, data) {
  const partials = container.partials;
  for (const key of ['fn', 'inverse']) {
    const block = options[key];
    // container.noop renders nothing, and helpers may compare against it.
    if (typeof block !== 'function' || block === container.noop) continue;
    // Regular function: Handlebars may call blocks with a `this`.
    options[key] = Object.assign(function (context, blockOptions) {
      const current = container.partials;
      container.partials = partials;
      try {
        return block.call(this, context, { ...blockOptions, data: data(blockOptions) });
      } finally {
        container.partials = current;
      }
    }, block);
  }
}

/**
 * Creates the runtime for a Handlebars environment.
 */
function createRuntime(hb) {
  const escapeExpression = hb.Utils.escapeExpression;
  const SafeString = hb.SafeString;

  // A helper may wrap pending block output in a SafeString, e.g.
  // `cb(new SafeString(options.fn(this)))`. Treat that as pending output too.
  function unwrapSafeString(value) {
    if (value instanceof SafeString && isThenable(value.string)) {
      return pending(Promise.resolve(value.string).then((string) => new SafeString(string)));
    }
    return value;
  }

  // Partials nested on the current call stack. Partials that render later start on a
  // new stack, so the depth reached before that is carried in their data frame
  // (PARTIAL_DEPTH_KEY); see freeze().
  let stackPartialDepth = 0;
  const partialDepth = (data) => stackPartialDepth + frameDepth(data, PARTIAL_DEPTH_KEY);

  // Copies a data frame for something that renders later, recording the partial depth.
  function freeze(data) {
    const snapshot = snapshotFrame(data);
    const depth = partialDepth(data);
    if (depth) snapshot[PARTIAL_DEPTH_KEY] = depth;
    return snapshot;
  }

  // Compiled templates copy these functions into local variables, so none of them may
  // depend on `this`.
  const runtime = {
    // 0 or Infinity disables the cap.
    maxAsyncDepth: 0,

    unwrapSafeString,

    // Called when an output value is a promise: start collecting parts.
    defer(parts, buffer, value) {
      if (!parts) parts = [];
      if (buffer) parts.push(buffer);
      parts.push(value);
      return parts;
    },

    finish(parts, buffer) {
      if (buffer) parts.push(buffer);
      return joinOutput(parts);
    },

    escape(value) {
      return pending(Promise.resolve(value).then(escapeExpression));
    },

    // `fn.call(context, ...args, options)`, waiting for promised args and hash values.
    call(container, fn, context, ...args) {
      const options = args[args.length - 1];
      const hash = options && options.hash;
      // Hot path: checked without allocating, since most calls have nothing pending.
      let deferred = false;
      for (let i = 0; i < args.length - 1 && !deferred; i++) deferred = isThenable(args[i]);
      if (!deferred && !(hash && hasPendingValue(hash))) {
        return invoke(container, fn, context, args, options);
      }

      // The helper runs later, so freeze the data frame its blocks will see now.
      if (options && options.data) {
        const snapshot = freeze(options.data);
        options.data = snapshot;
        rebindBlocks(
          container,
          options,
          (blockOptions) => (blockOptions && blockOptions.data) || snapshot,
        );
      }
      return pending(
        Promise.all([Promise.all(args), resolveHash(hash)]).then(([resolvedArgs]) =>
          invoke(container, fn, context, resolvedArgs, options),
        ),
      );
    },

    // container.invokePartial, waiting for a promised partial name (dynamic partials),
    // context and hash values, and applying the indentation after the partial has
    // rendered (Handlebars applies it with result.split(), which a promise does not have).
    partial(container, partial, context, options, indent) {
      const run = (resolvedPartial, ctx) => {
        // Catches a partial that includes itself before it overflows the call stack,
        // or, through async helpers, renders forever. Rejects rather than throws, like
        // the async depth cap.
        if (partialDepth(options.data) >= MAX_PARTIAL_DEPTH) {
          return rejected(partialDepthError(options.name || resolvedPartial));
        }
        stackPartialDepth++;
        let result;
        try {
          result = container.invokePartial(resolvedPartial, ctx, options);
        } finally {
          stackPartialDepth--;
        }
        if (!indent) return result;
        return mapOutput(result, (string) => indentLines(String(string), indent));
      };
      const hash = options.hash;
      const deferred =
        isThenable(partial) || isThenable(context) || Boolean(hash && hasPendingValue(hash));
      // The partial renders later, so freeze the data frame it will see now.
      if (deferred && options.data) options.data = freeze(options.data);
      // A partial block belongs to this template, but renders inside the partial,
      // possibly after this template has returned (later, or from an async helper in
      // the partial). It keeps the inline partials in scope here either way.
      if (typeof options.fn === 'function' && options.fn !== container.noop) {
        const data = options.data;
        rebindBlocks(
          container,
          options,
          (blockOptions) => (blockOptions && blockOptions.data) || data,
        );
      }
      if (!deferred) return run(partial, context);

      return pending(
        Promise.all([partial, context, resolveHash(hash)]).then(([resolvedPartial, ctx]) =>
          run(resolvedPartial, ctx),
        ),
      );
    },
  };

  // Calls a helper. If it returns a promise it may render its blocks later, so they get
  // a copy of the data frame as it is now, one async level deeper than the block the
  // helper was called from.
  function invoke(container, fn, context, args, options) {
    const result = fn.apply(context, args);
    if (!isThenable(result)) return unwrapSafeString(result);

    if (!(options && options.data)) return pending(Promise.resolve(result).then(unwrapSafeString));
    // Iterating helpers may reuse one frame and update @index etc. for every item, so
    // an async helper that reads options.data after an await, or its blocks rendering
    // later, would see a later item. They get a copy of the frame as it is now.
    const data = freeze(options.data);
    // Frames the helper derives from options.data later start from the copy too.
    options.data = data;

    const max = runtime.maxAsyncDepth;
    const capped = Boolean(max) && max !== Infinity;
    const level = frameDepth(data, DEPTH_KEY) + 1;
    // A helper past the cap fails the render, and so do its blocks when it renders them
    // later, so they start no further async work. Whether a helper is async is only
    // known once it has been called, so the helper itself has run. Both reject rather
    // than throw: a callback helper renders its blocks in its own callback, where a
    // throw would escape the render as an uncaught exception.
    if (capped && level > max) {
      if (typeof result.catch === 'function') result.catch(noop);
      for (const key of ['fn', 'inverse']) {
        if (typeof options[key] === 'function') {
          options[key] = () => rejected(depthError(max, level));
        }
      }
      return rejected(depthError(max, level));
    }
    // Blocks rendered later get the copy too, unless rendered with their own data. A
    // helper that kept a reference to options.fn before returning bypasses this.
    if (typeof options.fn === 'function' || typeof options.inverse === 'function') {
      rebindBlocks(container, options, (blockOptions) => {
        const frame = (blockOptions && blockOptions.data) || data;
        return capped ? { ...frame, [DEPTH_KEY]: level } : frame;
      });
    }
    return pending(Promise.resolve(result).then(unwrapSafeString));
  }

  return runtime;
}

module.exports = { createRuntime, DEPTH_CODE, PARTIAL_DEPTH_CODE };
