'use strict';

const { isThenable, promiseFor } = require('./output');
const { renders, originOf } = require('./runtime');

// Template instances kept for reuse per compiled template.
const MAX_POOLED_TEMPLATES = 16;

// Whether `frame` is the data frame `root`, one created from it, or a copy of either
// made for work that renders later.
function hasFrame(frame, root) {
  for (; frame && typeof frame === 'object'; frame = frame._parent) {
    if (originOf(frame) === root) return true;
  }
  return false;
}

/**
 * Wraps `hb.template` so compiled templates can return pending output.
 */
function wrapTemplate(hb, runtime) {
  // Handlebars' runtime returns `'' + templateSpec.main(...)`, which would turn a
  // promise into "[object Promise]". When main's result is pending, it is kept aside
  // and returned instead of what Handlebars returns. main also receives `container`,
  // which is how compiled code reaches `runtime`. The only decorator allowed in native
  // mode is `inline`, which passes main's result through unchanged.
  //
  // Handlebars keeps a render's helpers, partials, prototype access settings etc. on
  // the template's container, and the next render of the template replaces them. So
  // each render takes an instance of the template from a pool, and an instance goes
  // back only once its render is done: when its synchronous part has returned, without
  // throwing, and started no async work (see deferWork in runtime.js). An instance
  // whose render did start async work is not reused, so that work keeps its render's
  // container, e.g. for options.lookupProperty after an await.
  const template = hb.template;
  hb.template = (spec) => {
    // Handlebars reports a missing or invalid spec.
    if (!spec || !spec.main) return template.call(hb, spec);
    const main = spec.main;
    const instantiate = () => {
      const instance = { pending: undefined, render: undefined, container: undefined };
      // Regular function: Handlebars calls main with a `this`.
      const wrappedMain = function (container, ...rest) {
        container.__asyncRuntime = runtime;
        instance.container = container;
        // The first template of a render records its root data frame. main is called
        // with (container, context, helpers, partials, data, ...).
        const render = renders.active;
        if (render && !render.data) render.data = rest[3];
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
    // partial joins the render that is running (renders.active), and so does a
    // template a helper renders with @data from it, e.g. `{ data: options.data }`.
    // Other templates are separate renders, even when a helper renders them.
    const render = function (context, options) {
      const outer = renders.active;
      let controller;
      let current = outer;
      if (
        !(options && options.partial) &&
        !(outer && hasFrame(options && options.data, outer.data))
      ) {
        controller = new AbortController();
        current = { signal: controller.signal, data: undefined, partialDepth: 0 };
      }
      const instance = pool.pop() || instantiate();
      renders.active = current;
      let string;
      try {
        string = instance.render.call(this, context, options);
      } catch (err) {
        // Async work may have started before the throw.
        if (controller) controller.abort(err);
        throw err;
      } finally {
        renders.active = outer;
      }
      const result = instance.pending;
      instance.pending = undefined;
      if (!instance.container.__deferred) release(instance);
      if (!result) return string;
      // Pending output stays lazy inside a render; the render itself returns a promise.
      if (!controller) return result;
      const promise = promiseFor(result);
      promise.catch((err) => controller.abort(err));
      return promise;
    };
    return Object.assign(render, shared);
  };
}

module.exports = { wrapTemplate };
