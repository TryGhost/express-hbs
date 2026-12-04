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
 *   PendingOutput: a lazy, thenable description of the output, resolved in one pass
 *   once something waits for it. A render returns a promise for it. A template with no
 *   async helpers therefore still returns a plain string.
 * - A PendingOutput used as a string (a block helper doing `s += options.fn(x)` around
 *   async content) throws, pointing at joinOutput / mapOutput.
 *
 * This works by extending Handlebars' JavaScriptCompiler and wrapping `template()`.
 * Every override delegates to the original where it can; see the notes on each.
 *
 * - async/compiler.js: the JavaScriptCompiler subclass
 * - async/runtime.js: helper calls, partials and the depth limits
 * - async/template.js: the `template()` wrapper
 * - async/each.js: the replacement `each` helper
 * - async/output.js: pending output, joinOutput and mapOutput
 *
 * express-hbs installs it when an instance is created with `asyncHelpers: 'native'`. Installing
 * changes the Handlebars environment for good.
 */

const { createAsyncCompiler } = require('./async/compiler');
const { registerEach } = require('./async/each');
const { isThenable, joinOutput, mapOutput } = require('./async/output');
const { createRuntime, DEPTH_CODE, PARTIAL_DEPTH_CODE } = require('./async/runtime');
const { wrapTemplate } = require('./async/template');

const INSTALLED = Symbol('express-hbs async compiler');

/**
 * Throws unless this is a Handlebars version the async compiler supports. It relies on
 * internals of Handlebars' compiler and runtime that can change in any release.
 */
function assertSupported(hb) {
  if (!String(hb.VERSION).startsWith('4.7.')) {
    throw new Error(
      `asyncHelpers: 'native' supports Handlebars 4.7.x, not ${String(hb.VERSION)}.` +
        " Use asyncHelpers: 'legacy' with this version.",
    );
  }
}

function install(hb) {
  if (hb[INSTALLED]) return hb[INSTALLED];
  assertSupported(hb);

  const runtime = createRuntime(hb);
  hb.JavaScriptCompiler = createAsyncCompiler(hb.JavaScriptCompiler);
  wrapTemplate(hb, runtime);
  registerEach(hb, runtime);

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
  install,
  isInstalled,
  isThenable,
  joinOutput,
  mapOutput,
};
