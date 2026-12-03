'use strict';

const { isThenable } = require('./output');

// The AbortSignal of the render a data frame belongs to. Kept in @data so that
// partials and nested templates find it, and on the container for runtime.js.
const SIGNAL_KEY = Symbol('express-hbs render signal');

// A copy of the caller's @data that carries `signal`. Handlebars makes the root data
// frame from it, and every frame derived from that frame finds it.
function withSignal(hb, data, signal) {
  const frame = data && typeof data === 'object' ? hb.createFrame(data) : {};
  frame[SIGNAL_KEY] = signal;
  return frame;
}

// Template instances kept for reuse per compiled template.
const MAX_POOLED_TEMPLATES = 16;

/**
 * Wraps `hb.template` so compiled templates can return pending output.
 */
// The render signal in a data frame or the frames it was created from.
function frameSignal(data) {
  for (let frame = data; frame && typeof frame === 'object'; frame = frame._parent) {
    if (Object.prototype.hasOwnProperty.call(frame, SIGNAL_KEY)) return frame[SIGNAL_KEY];
  }
  return undefined;
}

function wrapTemplate(hb, runtime) {
  // Handlebars' runtime returns `'' + templateSpec.main(...)`, which would turn a
  // promise into "[object Promise]". When main's result is pending, it is kept aside
  // and returned instead of what Handlebars returns. main also receives `container`,
  // which is how compiled code reaches `runtime`. The only decorator allowed in native
  // mode is `inline`, which passes main's result through unchanged.
  //
  // A render that is still pending also needs its own instance of the template.
  // Handlebars stores a render's helpers, partials and decorators on the template's
  // container, and the next render of that template replaces them. Blocks that render
  // later read them from the container, so a shared one would give them another
  // render's helpers. Instances are taken from a pool for each render, and returned
  // once its output has resolved.
  const template = hb.template;
  hb.template = (spec) => {
    // Handlebars reports a missing or invalid spec.
    if (!spec || !spec.main) return template.call(hb, spec);
    const main = spec.main;
    const instantiate = () => {
      const instance = { pending: undefined, render: undefined };
      // Regular function: Handlebars calls main with a `this`.
      const wrappedMain = function (container, ...rest) {
        container.__asyncRuntime = runtime;
        // The render's signal, for helpers (runtime.js). main is called with
        // (container, context, helpers, partials, data, ...). An instance isn't reused
        // while its render is pending, so this stays right for blocks rendered later.
        container.__signal = frameSignal(rest[3]);
        const result = main.call(this, container, ...rest);
        if (!isThenable(result)) return result;
        instance.pending = result;
        return '';
      };
      if (main.decorator) wrappedMain.decorator = main.decorator;
      instance.render = template.call(hb, { ...spec, main: wrappedMain });
      return instance;
    };
    const shared = instantiate().render;
    const pool = [];
    const release = (instance) => {
      if (pool.length < MAX_POOLED_TEMPLATES) pool.push(instance);
    };
    // Regular function: Handlebars may call templates with a `this`.
    //
    // A render gets an AbortSignal, which aborts when the render fails, so that work
    // still pending in it stops and helpers can cancel theirs (options.signal). A
    // partial, or a template rendered with @data that already has a signal (e.g. by a
    // helper passing options.data), belongs to that render instead.
    const render = function (context, options) {
      let controller;
      if (!(options && options.partial) && !frameSignal(options && options.data)) {
        controller = new AbortController();
        options = { ...options, data: withSignal(hb, options && options.data, controller.signal) };
      }
      const instance = pool.pop() || instantiate();
      // An instance whose render throws is dropped: blocks may still be using it.
      let string;
      try {
        string = instance.render.call(this, context, options);
      } catch (err) {
        // Async work may have started before the throw.
        if (controller) controller.abort(err);
        throw err;
      }
      const result = instance.pending;
      if (!result) {
        release(instance);
        return string;
      }
      instance.pending = undefined;
      // Returned only once everything rendered, so a failed render's instance is dropped.
      result.then(
        () => release(instance),
        (err) => {
          if (controller) controller.abort(err);
        },
      );
      return result;
    };
    return Object.assign(render, shared);
  };
}

module.exports = { wrapTemplate };
