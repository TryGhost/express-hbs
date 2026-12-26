'use strict';

/**
 * Makes a Handlebars environment render helpers that return promises.
 *
 * Compiled templates stay synchronous until something is actually async:
 *
 * - Helper calls go through `call`, which invokes the helper directly unless one of its
 *   arguments or hash values is a promise, in which case it waits for them first.
 * - Output is built as a string, as in stock Handlebars. When an output value turns out
 *   to be pending the program switches to collecting parts and returns a
 *   PendingOutput: a lazy, thenable description of the output, resolved once something
 *   waits for it. A render returns a promise for it. A template with no
 *   async helpers therefore still returns a plain string.
 * - A PendingOutput used as a string (a block helper doing `s += options.fn(x)` around
 *   async content) throws, pointing at joinOutput and async helpers.
 *
 * This works by extending Handlebars' JavaScriptCompiler and wrapping `template()`.
 * Every override delegates to the original where it can; see the notes on each.
 *
 * - compiler.js: the JavaScriptCompiler subclass
 * - runtime.js: helper calls, partials and the depth limits
 * - template.js: the `template()` wrapper
 * - each.js: the wrapper around the built-in `each` helper
 * - output.js: pending output and joinOutput
 *
 * express-hbs installs it when an instance is created with `asyncHelpers: 'native'`. Installing
 * changes the Handlebars environment for good.
 */

const { createAsyncCompiler } = require('./compiler');
const { registerEach } = require('./each');
const { isPending, isThenable, joinOutput, pending, transform } = require('./output');
const {
  createRuntime,
  startRender,
  DEPTH_CODE,
  PARTIAL_DEPTH_CODE,
  RENDER_KEY,
} = require('./runtime');
const { wrapTemplate } = require('./template');

const INSTALLED = Symbol('express-hbs async compiler');

/**
 * Throws unless this is a Handlebars version the async compiler supports. It relies on
 * internals of Handlebars' compiler and runtime that can change in any release.
 */
function assertSupported(hb) {
  if (!String(hb.VERSION).startsWith('4.7.')) {
    throw new Error(
      `asyncHelpers: 'native' supports Handlebars 4.7.x, not ${String(hb.VERSION)}.` +
        " Use asyncHelpers: 'placeholders' with this version.",
    );
  }
}

function install(hb) {
  if (hb[INSTALLED]) return hb[INSTALLED];
  assertSupported(hb);

  const runtime = createRuntime(hb);
  hb.JavaScriptCompiler = createAsyncCompiler(hb.JavaScriptCompiler);
  wrapTemplate(hb, runtime);
  registerEach(hb);

  hb[INSTALLED] = runtime;
  return runtime;
}

function isInstalled(hb) {
  return Boolean(hb[INSTALLED]);
}

module.exports = {
  assertSupported,
  DEPTH_CODE,
  PARTIAL_DEPTH_CODE,
  RENDER_KEY,
  startRender,
  install,
  isInstalled,
  isPending,
  isThenable,
  joinOutput,
  // Output as a string once resolved, converted by fn (the engine's own conversions).
  transform,
  // Pending output for a promise, e.g. a page's output passed to its layout as body.
  pendingOutput: pending,
};
