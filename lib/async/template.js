'use strict';

const { isThenable } = require('./output');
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
  // A render that is still pending also needs its own instance of the template.
  // Handlebars stores a render's helpers, partials and decorators on the template's
  // container, and the next render of that template replaces them. Blocks that render
  // later read them from the container, so a shared one would give them another
  // render's helpers. Instances are taken from a pool for each render. Only an
  // instance whose render deferred no work goes back: otherwise blocks may still run
  // after the output is complete, e.g. one that lost a Promise.race, and they must not
  // see a later render's helpers. Creating an
  // instance costs well under a microsecond, which an async render doesn't notice.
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
      // An instance whose render throws is dropped: blocks may still be using it.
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
      if (!result) {
        // runtime.js marks a container whose render deferred work, which may still be
        // running even though the output is complete: a helper can discard pending
        // block output and return a string.
        if (!instance.container.__deferred) release(instance);
        return string;
      }
      if (controller) result.catch((err) => controller.abort(err));
      return result;
    };
    return Object.assign(render, shared);
  };
}

module.exports = { wrapTemplate };
