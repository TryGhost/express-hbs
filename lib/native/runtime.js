'use strict';

// The functions compiled templates call: helper calls, partials and output parts, with
// the async and partial depth limits.

const {
  PendingOutput,
  finishOutput,
  indentLines,
  isPending,
  isThenable,
  noop,
  pending,
  rejected,
  text,
  transform,
  unwrap,
  whenResolved,
} = require('./output');
const { ownerOf, snapshot } = require('./frames');

const DEPTH_CODE = 'ASYNC_HELPER_DEPTH_EXCEEDED';
// A template option that makes a render part of an existing one (see startRender).
const RENDER_KEY = Symbol('express-hbs render');
const PARTIAL_DEPTH_CODE = 'PARTIAL_DEPTH_EXCEEDED';
// Far deeper than templates nest partials in practice. Partials nested on one call
// stack overflow it well before this, as with stock Handlebars.
const MAX_PARTIAL_DEPTH = 1024;

// Work that goes on after its template has moved on (see deferCall) is a node in a
// tree per render: its parent is the call that was running when it started
// (renders.active), and the render is the root node. A node records how many async
// helpers it runs in, itself included (`depth`), for maxAsyncDepth: async helpers are
// known as such when they are registered, so one is counted, and rejected past the
// cap, before it runs. The render also keeps the async depth cap of the instance that
// started it, which templates of other instances that join it are held to.
function createRender(signal, maxAsyncDepth) {
  const render = {
    signal,
    maxAsyncDepth,
    partialDepth: 0,
    done: false,
    parent: undefined,
    depth: 0,
  };
  render.render = render;
  return render;
}

function createNode(parent) {
  return { render: parent && parent.render, parent, depth: parent ? parent.depth : 0 };
}

// The render's signal (see template.js) if the render has failed. Work that would
// start later checks it first: a failed render's output is never used.
function aborted(node) {
  const render = node && node.render;
  return render && render.signal.aborted ? render.signal : undefined;
}

// The helper call or render running synchronously (see createRender), or undefined,
// and the partial depth carried into it (see partialDepth). Shared by every native
// instance, so templates of another one can join a render; see template.js.
const renders = { active: undefined, carried: 0 };

// Partials of the running render nested on the current call stack are counted per
// render (render.partialDepth), so that a separate render a helper starts counts from
// zero. Work that renders later starts on a new stack, so it carries the depth reached
// when it was set aside (renders.carried, see resume). Partials nested on one stack
// overflow it, as with stock Handlebars, so the depth is only capped once it was
// carried: a partial that includes itself through async helpers would otherwise
// render forever.
const noRender = { partialDepth: 0 };
const activeRender = () => (renders.active && renders.active.render) || noRender;
const partialDepth = () => renders.carried + activeRender().partialDepth;
const tooDeep = () => renders.carried > 0 && partialDepth() >= MAX_PARTIAL_DEPTH;

// Work that goes on after the template that started it has moved on: an async helper,
// and a helper or partial that waits for its arguments or inputs. Every one of them is
// set up here, and nowhere else, so that none of them misses a part of it. (A sync
// helper is done once it returns: pending output it returns runs none of its code.)
//
// - a call node of its own (see createNode), nested in the call running now, so that
//   async helpers it calls count its depth, and so that templates and partials it
//   renders join the render, even if its output is no longer waited for (e.g. a block
//   that lost a Promise.race);
// - the partials in scope, since a template that defines inline partials only adds
//   them to the container while it runs, and the partial depth reached, which work
//   that renders later on a new stack carries (see resumeCall);
// - options.data becomes a copy of the data frame as it is now (see frames.js), which
//   records the call, so that templates rendered with it later join the render;
// - its blocks render later with that copy, as part of the call (see renderLater);
// - options.signal is the render's AbortSignal, which aborts when the render fails, so
//   that it can stop work its output is no longer needed for.
//
// It runs on the container of its render's instance of the template it belongs to
// (see template.js).
function deferCall(container, options, state) {
  const node = createNode(renders.active);
  node.partials = container.partials;
  node.carriedDepth = partialDepth();
  if (options) {
    options.data = snapshot(options.data, node);
    options.signal = node.render && node.render.signal;
    if (state) {
      state.owner = node;
      renderLater(state, options.data, node.carriedDepth);
    }
  }
  return node;
}

// Runs `run` as part of a call deferCall() set up, unless its render has failed: a
// failed render's output is never used.
function resumeCall(container, node, run) {
  const signal = aborted(node);
  if (signal) return rejected(signal.reason);
  return resume(container, node, node.partials, node.carriedDepth, run);
}

// Runs `run` with `node` running, `partials` in scope and `depth` carried.
function resume(container, node, partials, depth, run) {
  const previousPartials = container.partials;
  const { active, carried } = renders;
  const render = (node && node.render) || noRender;
  const stack = render.partialDepth;
  container.partials = partials;
  renders.active = node;
  renders.carried = depth;
  render.partialDepth = 0;
  try {
    return run();
  } finally {
    container.partials = previousPartials;
    renders.active = active;
    renders.carried = carried;
    render.partialDepth = stack;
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

// Pending output for what `run` returns, called with `values` resolved once they and
// the pending values of `hash` are. The hash gets the resolved values.
function afterResolved(values, hash, run) {
  const keys = hash ? Object.keys(hash).filter((key) => isPending(hash[key])) : [];
  return whenResolved([...values, ...keys.map((key) => hash[key])], (resolved) => {
    keys.forEach((key, i) => {
      hash[key] = resolved[values.length + i];
    });
    return run(resolved.slice(0, values.length));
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

function asyncPartialError(name) {
  return new Error(
    `The partial${typeof name === 'string' ? ` "${name}"` : ''} returned a promise.` +
      " With asyncHelpers: 'native', a function partial must return its output; render" +
      ' async content with an async helper (registerPromiseHelper or registerAsyncHelper).',
  );
}

function syncPromiseError(options) {
  const name = options && typeof options.name === 'string' ? ` "${options.name}"` : '';
  return new Error(
    `The helper${name} returned a promise, but was registered as a sync helper.` +
      " With asyncHelpers: 'native', register helpers that return promises with" +
      ' registerPromiseHelper or registerAsyncHelper.',
  );
}

function depthError(maxAsyncDepth, depth) {
  const err = new Error(`Async helpers are nested more than ${maxAsyncDepth} levels deep.`);
  err.code = DEPTH_CODE;
  err.maxAsyncDepth = maxAsyncDepth;
  err.depth = depth;
  return err;
}

// Blocks may render after the helper or partial that received them has moved on: a
// helper that awaits before calling options.fn, a helper or partial that waits for
// its arguments, or a partial block rendered by an async helper in the partial.
// wrapBlocks() wraps options.fn / options.inverse so that they render as they are
// until renderLater() is called, and from then on with the data frame and partials
// of that moment. They are wrapped before a helper runs, since it may keep a reference
// to options.fn (e.g. `async ({ fn }) => { await x; return fn(this); }`).

// Returns the state shared by the wrapped blocks, or undefined if there are none. It
// records the partials in scope and the helper call the blocks belong to (`owner`),
// for blocks that render later.
function wrapBlocks(container, options) {
  let state;
  // container.noop renders nothing, and helpers may compare against it.
  if (typeof options.fn === 'function' && options.fn !== container.noop) {
    state = newState(container);
    options.fn = deferrableBlock(options.fn, state);
  }
  if (typeof options.inverse === 'function' && options.inverse !== container.noop) {
    if (!state) state = newState(container);
    options.inverse = deferrableBlock(options.inverse, state);
  }
  return state;
}

function newState(container) {
  return {
    render: undefined,
    container,
    partials: container.partials,
    owner: renders.active,
    partialBlock: false,
  };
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
// their own, which is used as it is, as part of the helper call they belong to
// (state.owner), with `depth` carried, and with the partials that were in scope when
// they were wrapped: inline partials are only on the container while the template
// that defines them runs. They don't render once the render has failed.
function renderLater(state, data, depth) {
  state.render = (self, block, blockContext, blockOptions) => {
    const signal = aborted(state.owner);
    if (signal) return rejected(signal.reason);
    const frame = (blockOptions && blockOptions.data) || data;
    // A partial block ({{> @partial-block}}) renders as part of the helper call it
    // is rendered in, e.g. an async helper's block in the partial, so that async
    // helpers in it count that helper's depth too.
    const active = renders.active;
    const node =
      state.partialBlock && active && state.owner && active.render === state.owner.render
        ? active
        : state.owner;
    return resume(state.container, node, state.partials, depth, () =>
      block.call(self, blockContext, { ...blockOptions, data: frame }),
    );
  };
}

/**
 * Creates the runtime for a Handlebars environment.
 */
function createRuntime(hb) {
  const escapeExpression = hb.Utils.escapeExpression;

  // Compiled templates copy these functions into local variables, so none of them may
  // depend on `this`.
  const runtime = {
    // 0 or Infinity disables the cap.
    maxAsyncDepth: 0,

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

    // A string once computed, also when a toHTML returns something else.
    escape(value) {
      return text(value, escapeExpression);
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

      // The helper runs later.
      const state = options && wrapBlocks(container, options);
      const node = deferCall(container, options, state);
      return afterResolved(args, hash, (resolvedArgs) =>
        resumeCall(container, node, () =>
          invoke(container, fn, context, resolvedArgs, options, state),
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
        if (tooDeep()) {
          return rejected(partialDepthError(options.name || resolvedPartial));
        }
        const owner = activeRender();
        owner.partialDepth++;
        let result;
        try {
          result = container.invokePartial(resolvedPartial, ctx, options);
        } finally {
          owner.partialDepth--;
        }
        // A function partial may return a template's output, but not a promise: whether
        // it goes on after this template has moved on is only known once it has
        // returned, too late to give it a copy of the data frame as it was, so it would
        // see later loop items. Async content belongs in async helpers.
        if (isThenable(result) && !isPending(result)) {
          // A thenable may have no catch(); Promise.resolve() handles its rejection.
          Promise.resolve(result).catch(noop);
          return rejected(asyncPartialError(options.name || resolvedPartial));
        }
        result = unwrap(result);
        if (!indent) return result;
        return transform(result, (string) => indentLines(string, indent));
      };
      const hash = options.hash;
      const deferred =
        isPending(partial) || isPending(context) || Boolean(hash && hasPendingValue(hash));
      // A partial block belongs to this template, but renders inside the partial,
      // possibly after this template has returned (later, or from an async helper in
      // the partial). It keeps the inline partials in scope here either way.
      const state = wrapBlocks(container, options);
      if (state) state.partialBlock = true;
      if (!deferred) {
        if (state) renderLater(state, options.data, partialDepth());
        return run(partial, context);
      }

      // The partial renders later.
      const node = deferCall(container, options, state);
      return afterResolved([partial, context], hash, ([resolvedPartial, ctx]) =>
        resumeCall(container, node, () => run(resolvedPartial, ctx)),
      );
    },
  };

  // The helper call the runtime is making: its container, options and, if call()
  // already wrapped the blocks (the helper waited for its arguments), their state.
  // asyncCall() reads them, since an async helper is only known by its own wrapper.
  let callContainer;
  let callOptions;
  let callState;

  // Calls a helper. A sync helper (registered with registerHelper) is called exactly as
  // stock Handlebars calls it, with the data frame itself and its blocks as they are:
  // it is done once it returns. It may return pending output, e.g. its blocks', or
  // joinOutput() of it, but no code of its own runs once it has returned. A promise
  // fails the render, since nothing the helper does after it returns is part of the
  // render. Async helpers go through asyncCall().
  function invoke(container, fn, context, args, options, state) {
    const outerContainer = callContainer;
    const outerOptions = callOptions;
    const outerState = callState;
    callContainer = container;
    callOptions = options;
    callState = state;
    let result;
    try {
      result = fn.apply(context, args);
    } finally {
      callContainer = outerContainer;
      callOptions = outerOptions;
      callState = outerState;
    }
    if (!isThenable(result) || isPending(result)) return unwrap(result);
    // A thenable may have no catch(); Promise.resolve() handles its rejection either way.
    Promise.resolve(result).catch(noop);
    return rejected(syncPromiseError(options));
  }

  // Calls `fn`, an async helper (see registerAsyncHelper and registerPromiseHelper in
  // hbs.js), as deferred work (see deferCall) from the start: its blocks render with
  // its copy of the data frame before and after its await.
  function asyncCall(fn, context, args) {
    const options = args[args.length - 1];
    // Called by something other than the runtime, e.g. another helper: nothing to set up.
    if (!options || options !== callOptions) return fn.apply(context, args);
    // So that the helper calling another async helper's function itself sets nothing up.
    callOptions = undefined;
    const parent = renders.active;
    // Past the cap, the helper isn't called, so it starts no further async work. It
    // rejects rather than throws, as a helper that rejects would.
    const depth = (parent ? parent.depth : 0) + 1;
    const max = parent && parent.render ? parent.render.maxAsyncDepth : runtime.maxAsyncDepth;
    if (max && max !== Infinity && depth > max) return rejected(depthError(max, depth));

    const container = callContainer;
    const state = callState || wrapBlocks(container, options);
    const node = deferCall(container, options, state);
    node.depth = depth;
    renders.active = node;
    let result;
    try {
      result = fn.apply(context, args);
    } finally {
      renders.active = parent;
    }
    // A helper may wrap pending block output in a SafeString, e.g.
    // `cb(new SafeString(options.fn(this)))`. That is pending output too.
    return isThenable(result) ? pending(result) : unwrap(result);
  }

  // A helper function for `fn`, a function that returns a value or a promise for one,
  // to register as an async helper.
  runtime.asyncHelper = (fn) =>
    // Regular function: Handlebars calls helpers with the template context as `this`.
    function (...args) {
      return asyncCall(fn, this, args);
    };

  return runtime;
}

// A render that several templates join, e.g. a page and its layouts, by passing
// `{ [RENDER_KEY]: render }` with their template options: they share its signal and
// depth limits. fail() aborts it with an error, and finish() ends it once all of them
// are done.
function startRender(maxAsyncDepth) {
  const controller = new AbortController();
  const render = createRender(controller.signal, maxAsyncDepth);
  return {
    render,
    fail(err) {
      if (render.done) return;
      render.done = true;
      controller.abort(err);
    },
    finish() {
      render.done = true;
    },
  };
}

module.exports = {
  createRuntime,
  createRender,
  startRender,
  renders,
  ownerOf,
  DEPTH_CODE,
  PARTIAL_DEPTH_CODE,
  RENDER_KEY,
};
