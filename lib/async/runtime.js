'use strict';

// The functions compiled templates call: helper calls, partials and output parts, with
// the async and partial depth limits.

const {
  PendingOutput,
  finishOutput,
  indentLines,
  isPending,
  isPendingSafeString,
  isThenable,
  mapOutput,
  noop,
  pending,
  rejected,
  settlePending,
} = require('./output');

// Depths are stored in data frames under private keys, so @data passed in by the
// caller can't set them.
const DEPTH_KEY = Symbol('express-hbs async depth');
const DEPTH_CODE = 'ASYNC_HELPER_DEPTH_EXCEEDED';
const PARTIAL_DEPTH_KEY = Symbol('express-hbs partial depth');
const PARTIAL_DEPTH_CODE = 'PARTIAL_DEPTH_EXCEEDED';
// Far deeper than templates nest partials in practice. Partials nested on one call
// stack overflow it well before this, as with stock Handlebars.
const MAX_PARTIAL_DEPTH = 1024;

// A depth stored in a data frame or the frames it was created from. Handlebars'
// createFrame, which each and partials use, copies only string keys but links the
// frame it copied as _parent.
function frameDepth(data, key) {
  for (let frame = data; frame && typeof frame === 'object'; frame = frame._parent) {
    if (Object.prototype.hasOwnProperty.call(frame, key)) return frame[key];
  }
  return 0;
}

// The render's signal (see template.js) if the render has failed. Work that would
// start later checks it first: a failed render's output is never used.
function aborted(render) {
  return render && render.signal.aborted ? render.signal : undefined;
}

// The render that is running synchronously, as `{ signal, data }` with its root data
// frame, or undefined. Shared by every native instance, so templates of another one
// can join it; see template.js.
const renders = { active: undefined };

// Handlebars keeps the helpers, partials etc. of a render on the template's container
// (see `_setup` in its runtime) and the next render of the template replaces them.
// Work that starts after the render's synchronous part, and the blocks and helpers it
// renders, read them from there, so it restores them as they were when it was
// deferred, along with the render it belongs to (renders.active), so that partials it
// renders join the render. That way a template instance can be reused as soon as its
// render's synchronous part is done, even while its work, including work nothing
// waits for any more (e.g. a block that lost a Promise.race), is still running.
function deferWork(container, render = renders.active, partials = container.partials) {
  return {
    render,
    helpers: container.helpers,
    partials,
    decorators: container.decorators,
    hooks: container.hooks,
    protoAccessControl: container.protoAccessControl,
  };
}

// Runs `run` with the state `deferWork` recorded. Marks the container as in use, so
// that a render it starts doesn't take this template instance from the pool.
function resume(container, work, run) {
  const { helpers, partials, decorators, hooks, protoAccessControl } = container;
  const previous = renders.active;
  container.helpers = work.helpers;
  container.partials = work.partials;
  container.decorators = work.decorators;
  container.hooks = work.hooks;
  container.protoAccessControl = work.protoAccessControl;
  container.__resumed = (container.__resumed || 0) + 1;
  renders.active = work.render;
  try {
    return run();
  } finally {
    container.helpers = helpers;
    container.partials = partials;
    container.decorators = decorators;
    container.hooks = hooks;
    container.protoAccessControl = protoAccessControl;
    container.__resumed--;
    renders.active = previous;
  }
}

// Whether any value of a helper or partial hash is pending. Checked on every call, so
// it allocates nothing.
function hasPendingValue(hash) {
  for (const key in hash) {
    if (isPending(hash[key])) return true;
  }
  return false;
}

// Waits for the pending values of `hash` and stores the resolved values in it.
function resolveHash(hash) {
  if (!hash) return undefined;
  const keys = Object.keys(hash).filter((key) => isPending(hash[key]));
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
  const copy = copyFrame(data);
  if (data._parent) copy._parent = snapshotFrame(data._parent);
  return copy;
}

// A copied data frame records the frame it was copied from under a private key, so
// that a copy is still known as part of its render (see template.js).
const ORIGIN_KEY = Symbol('express-hbs frame origin');

const originOf = (frame) => frame[ORIGIN_KEY] || frame;

function copyFrame(frame, extra) {
  return { ...frame, ...extra, [ORIGIN_KEY]: originOf(frame) };
}

// Blocks may render after the helper or partial that received them has moved on: a
// helper that awaits before calling options.fn, a helper or partial that waits for
// its arguments, or a partial block rendered by an async helper in the partial.
// wrapBlocks() wraps options.fn / options.inverse so that they render as they are
// until renderLater() is called, and from then on with the data frame and partials
// of that moment. They are wrapped before a helper runs, since it may keep a reference
// to options.fn (e.g. `async ({ fn }) => { await x; return fn(this); }`).

// Returns the state shared by the wrapped blocks, or undefined if there are none. It
// records the partials in scope and the render, for blocks that render later.
function wrapBlocks(container, options) {
  let state;
  // container.noop renders nothing, and helpers may compare against it.
  if (typeof options.fn === 'function' && options.fn !== container.noop) {
    state = { render: undefined, partials: container.partials, owner: renders.active };
    options.fn = deferrableBlock(options.fn, state);
  }
  if (typeof options.inverse === 'function' && options.inverse !== container.noop) {
    if (!state) state = { render: undefined, partials: container.partials, owner: renders.active };
    options.inverse = deferrableBlock(options.inverse, state);
  }
  return state;
}

// Called for every block helper call, so it copies the properties Handlebars sets on
// blocks rather than using Object.assign: three on every block, and `partials` on a
// block that defines inline partials (invokePartial reads them from a partial block).
// Inline partials are the only decorator native mode allows.
function deferrableBlock(block, state) {
  // Regular function: Handlebars may call blocks with a `this`.
  const wrapped = function (blockContext, blockOptions) {
    return state.render
      ? state.render(this, block, blockContext, blockOptions)
      : block.call(this, blockContext, blockOptions);
  };
  wrapped.program = block.program;
  wrapped.depth = block.depth;
  wrapped.blockParams = block.blockParams;
  if (block.partials) wrapped.partials = block.partials;
  return wrapped;
}

// From now on, the blocks render with `data` as their data frame, unless rendered with
// their own, one async level deeper if `level` is given, and with the render's state as
// it is now (see deferWork), except for the partials that were in scope when they
// were wrapped: inline partials are only on the container while the template that
// defines them runs. They don't render once the render has failed.
function renderLater(container, state, data, level) {
  const work = deferWork(container, state.owner, state.partials);
  state.render = (self, block, blockContext, blockOptions) => {
    const signal = aborted(work.render);
    if (signal) return rejected(signal.reason);
    let frame = data;
    let extra = level ? { [DEPTH_KEY]: level } : undefined;
    if (blockOptions && blockOptions.data) {
      frame = blockOptions.data;
      // A frame the helper passes in, e.g. one it saved before awaiting, keeps the
      // partial depth carried here, so a partial that includes itself still stops.
      const carried = frameDepth(data, PARTIAL_DEPTH_KEY);
      if (carried > frameDepth(frame, PARTIAL_DEPTH_KEY)) {
        extra = { ...extra, [PARTIAL_DEPTH_KEY]: carried };
      }
    }
    return resume(container, work, () =>
      block.call(self, blockContext, {
        ...blockOptions,
        data: extra ? copyFrame(frame, extra) : frame,
      }),
    );
  };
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
    if (isPendingSafeString(value)) {
      return pending(Promise.resolve(value.string).then((string) => new SafeString(string)));
    }
    return value;
  }

  // Partials of the running render nested on the current call stack, counted per
  // render so that a separate render a helper starts counts from zero. Partials that
  // render later start on a new stack, so the depth reached before that is carried in
  // their data frame (PARTIAL_DEPTH_KEY); see freeze(). Partials nested on one stack
  // overflow it, as with stock Handlebars, so the depth is only capped once it was
  // carried: a partial that includes itself through async helpers would otherwise
  // render forever.
  const noRender = { partialDepth: 0 };
  const stackPartialDepth = () => (renders.active || noRender).partialDepth;
  const partialDepth = (data) => stackPartialDepth() + frameDepth(data, PARTIAL_DEPTH_KEY);
  const tooDeep = (data) =>
    frameDepth(data, PARTIAL_DEPTH_KEY) > 0 && partialDepth(data) >= MAX_PARTIAL_DEPTH;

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

    // Compiled templates check output values with `instanceof`.
    PendingOutput,

    // Called when an output value is a promise: start collecting parts.
    defer(parts, buffer, value) {
      if (!parts) parts = [];
      if (buffer) parts.push(buffer);
      parts.push(value);
      return parts;
    },

    finish(parts, buffer) {
      if (buffer) parts.push(buffer);
      return finishOutput(parts);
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
      for (let i = 0; i < args.length - 1 && !deferred; i++) deferred = isPending(args[i]);
      if (!deferred && !(hash && hasPendingValue(hash))) {
        return invoke(container, fn, context, args, options);
      }

      // The helper runs later, so its blocks see the data frame as it is now.
      const work = deferWork(container);
      let state;
      if (options) {
        if (options.data) options.data = freeze(options.data);
        state = wrapBlocks(container, options);
        if (state) renderLater(container, state, options.data);
      }
      return pending(
        Promise.all([settlePending(args), resolveHash(hash)]).then(([resolvedArgs]) => {
          const signal = aborted(work.render);
          if (signal) return rejected(signal.reason);
          return resume(container, work, () =>
            invoke(container, fn, context, resolvedArgs, options, state),
          );
        }),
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
        if (tooDeep(options.data)) {
          return rejected(partialDepthError(options.name || resolvedPartial));
        }
        const owner = renders.active || noRender;
        owner.partialDepth++;
        let result;
        try {
          result = container.invokePartial(resolvedPartial, ctx, options);
        } finally {
          owner.partialDepth--;
        }
        // A function partial may return a promise.
        if (isThenable(result) && !isPending(result)) result = pending(Promise.resolve(result));
        if (!indent) return result;
        return mapOutput(result, (string) => indentLines(String(string), indent));
      };
      const hash = options.hash;
      const deferred =
        isPending(partial) || isPending(context) || Boolean(hash && hasPendingValue(hash));
      // The partial renders later, so freeze the data frame it will see now.
      if (deferred && options.data) options.data = freeze(options.data);
      // A partial block belongs to this template, but renders inside the partial,
      // possibly after this template has returned (later, or from an async helper in
      // the partial). It keeps the inline partials in scope here either way.
      const state = wrapBlocks(container, options);
      if (state) renderLater(container, state, options.data);
      if (!deferred) return run(partial, context);

      const work = deferWork(container);
      return pending(
        Promise.all([settlePending([partial, context]), resolveHash(hash)]).then(
          ([[resolvedPartial, ctx]]) => {
            const signal = aborted(work.render);
            if (signal) return rejected(signal.reason);
            return resume(container, work, () => run(resolvedPartial, ctx));
          },
        ),
      );
    },
  };

  // Calls a helper. If it returns a promise it may render its blocks later, so they get
  // a copy of the data frame as it is now, one async level deeper than the block the
  // helper was called from. `state` is passed when call() already wrapped the blocks.
  function invoke(container, fn, context, args, options, state) {
    if (options) {
      if (!state) state = wrapBlocks(container, options);
      // The render's AbortSignal, which aborts when the render fails, so a helper can
      // stop work its output is no longer needed for.
      const render = renders.active;
      options.signal = render && render.signal;
    }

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
      if (state) state.render = () => rejected(depthError(max, level));
      return rejected(depthError(max, level));
    }
    if (state) renderLater(container, state, data, capped ? level : undefined);
    return pending(Promise.resolve(result).then(unwrapSafeString));
  }

  return runtime;
}

module.exports = { createRuntime, renders, originOf, DEPTH_CODE, PARTIAL_DEPTH_CODE };
