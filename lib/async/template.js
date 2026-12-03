'use strict';

const { isThenable } = require('./output');

// Template instances kept for reuse per compiled template.
const MAX_POOLED_TEMPLATES = 16;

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
        // The signal of the render this runs in, for runtime.js. An instance isn't
        // reused while its render is pending, so it stays right for blocks that
        // render later.
        container.__signal = runtime.activeSignal;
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
    // still pending in it stops and helpers can cancel theirs (options.signal). While
    // a render runs, runtime.activeSignal is its signal (runtime.js also sets it for
    // work that runs later), so a partial, or a template a helper renders while it
    // runs, belongs to that render instead.
    const render = function (context, options) {
      let controller;
      let signal = runtime.activeSignal;
      if (!signal && !(options && options.partial)) {
        controller = new AbortController();
        signal = controller.signal;
      }
      const instance = pool.pop() || instantiate();
      const previous = runtime.activeSignal;
      runtime.activeSignal = signal;
      // An instance whose render throws is dropped: blocks may still be using it.
      let string;
      try {
        string = instance.render.call(this, context, options);
      } catch (err) {
        // Async work may have started before the throw.
        if (controller) controller.abort(err);
        throw err;
      } finally {
        runtime.activeSignal = previous;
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
