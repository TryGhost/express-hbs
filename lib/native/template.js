'use strict';

const { isPending, promiseFor } = require('./output');
const { createRender, renders, ownerOf, RENDER_KEY } = require('./runtime');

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
  // every render, partials included, gets its own instance of the template, and work
  // it defers keeps its render's container, e.g. for options.lookupProperty after an
  // await. Instances are never reused. The spec they are made from is prepared once.
  const template = hb.template;
  // The output main returned pending, for the template whose main ran last; render
  // takes it right after its instance returns.
  let pending;
  hb.template = (spec) => {
    // Handlebars reports a missing or invalid spec.
    if (!spec || !spec.main) return template.call(hb, spec);
    const main = spec.main;
    // Regular function: Handlebars calls main with a `this`.
    const wrappedMain = function (container, ...rest) {
      container.__asyncRuntime = runtime;
      const result = main.call(this, container, ...rest);
      if (!isPending(result)) return result;
      pending = result;
      return '';
    };
    if (main.decorator) wrappedMain.decorator = main.decorator;
    const renderSpec = { ...spec, main: wrappedMain };
    // The template's own properties, e.g. _child, which renders one of its programs
    // without running main, so the programs reach the runtime themselves.
    const sharedSpec = { ...renderSpec };
    for (const key of Object.keys(spec)) {
      const program = spec[key];
      if (!/^\d+$/.test(key) || typeof program !== 'function') continue;
      // Regular function: Handlebars calls programs with a `this`.
      sharedSpec[key] = function (container, ...rest) {
        container.__asyncRuntime = runtime;
        return program.call(this, container, ...rest);
      };
    }
    const shared = template.call(hb, sharedSpec);
    // Regular function: Handlebars may call templates with a `this`.
    //
    // A render gets an AbortSignal, which aborts when the render fails, so that work
    // still pending in it stops and helpers can cancel theirs (options.signal). A
    // partial joins the render that is running, as part of the helper call that is
    // running (renders.active). A template a helper renders with @data from a render
    // that is still running, e.g. `{ data: options.data }`, joins that render as part
    // of that helper's call, also after the helper's own await: helpers' frames record
    // their call (see ownerOf in frames.js). Other templates are separate renders, even
    // when a helper renders them. A template that joins a render from outside its
    // synchronous part carries the partial depth its helper call reached.
    const render = function (context, options) {
      const outer = renders.active;
      const outerCarried = renders.carried;
      let controller;
      let current = outer;
      let carried = outerCarried;
      if (!(options && options.partial)) {
        // A template rendered with @data while a helper of a running render is
        // running, e.g. a sync helper passing on its options.data, joins it too.
        current =
          (options && options[RENDER_KEY]) ||
          ownerOf(options && options.data) ||
          (options && options.data && outer);
        if (!current) {
          controller = new AbortController();
          current = createRender(controller.signal, runtime.maxAsyncDepth);
          carried = 0;
        } else if (!outer || outer.render !== current.render) {
          carried = current.carriedDepth || 0;
        }
      }
      // Once a render has finished, its @data no longer joins templates to it.
      const finish = controller && (() => (current.done = true));
      const instance = template.call(hb, renderSpec);
      renders.active = current;
      renders.carried = carried;
      pending = undefined;
      let string;
      try {
        string = instance.call(this, context, options);
      } catch (err) {
        pending = undefined;
        // Async work may have started before the throw.
        if (controller) {
          finish();
          controller.abort(err);
        }
        throw err;
      } finally {
        renders.active = outer;
        renders.carried = outerCarried;
      }
      const result = pending;
      pending = undefined;
      if (!result) {
        if (finish) finish();
        return string;
      }
      // Pending output stays lazy inside a render; the render itself returns a promise.
      if (!controller) return result;
      const promise = promiseFor(result);
      promise.then(finish, (err) => {
        finish();
        controller.abort(err);
      });
      return promise;
    };
    return Object.assign(render, shared);
  };
}

module.exports = { wrapTemplate };
