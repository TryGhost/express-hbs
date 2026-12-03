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
    const render = function (context, options) {
      const instance = pool.pop() || instantiate();
      // An instance whose render throws is dropped: blocks may still be using it.
      const string = instance.render.call(this, context, options);
      const result = instance.pending;
      if (!result) {
        release(instance);
        return string;
      }
      instance.pending = undefined;
      // Returned only once everything rendered, so a failed render's instance is dropped.
      result.then(
        () => release(instance),
        () => {},
      );
      return result;
    };
    return Object.assign(render, shared);
  };
}

module.exports = { wrapTemplate };
