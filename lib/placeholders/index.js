'use strict';

// The placeholder async helper engine. An async helper renders a placeholder id straight
// away and resolves in the background (see resolver.js). Once the template has
// rendered, the placeholders are replaced with the resolved values, one level of
// nested async helpers per pass.

const _ = require('lodash');
const resolver = require('./resolver');

/**
 * Finds the resolver cache an async or promise helper should register with.
 */
function getResolverCache(self, name, context, options) {
  const resolverCache =
    self.resolverCache ||
    _.get(context, 'data.root.resolverCache') ||
    _.get(options, 'data.root.resolverCache');
  if (!resolverCache) {
    throw new Error(`Could not find resolver cache in async helper ${name}.`);
  }
  return resolverCache;
}

/**
 * Registers `fn(context, [options,] cb)` as a helper on the Handlebars environment `hb`.
 */
function registerAsyncHelper(hb, name, fn) {
  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper(name, function (context, options) {
    const resolverCache = getResolverCache(this, name, context, options);
    if (options && fn.length > 2) {
      const resolveFunc = (arr, cb) => fn.call(this, arr[0], arr[1], cb);
      return resolver.resolve(resolverCache, resolveFunc, [context, options]);
    }
    return resolver.resolve(resolverCache, fn.bind(this), context);
  });
}

/**
 * Registers `fn(...params, options)`, which returns a value or a promise for one, as a
 * helper on the Handlebars environment `hb`.
 */
function registerPromiseHelper(hb, name, fn) {
  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper(name, function (...args) {
    const options = args[args.length - 1];
    const resolverCache = getResolverCache(this, name, args[0], options);
    return resolver.resolvePromise(resolverCache, () => fn.apply(this, args));
  });
}

/**
 * Replaces the placeholders of async helpers in `html` once they have resolved, and
 * calls `cb(err, html)`.
 *
 * @param {Object} cache The render's resolver cache.
 * @param {String} html The rendered output.
 * @param {Object} options
 * @param {Function} options.escape Handlebars' escapeExpression.
 * @param {Number} options.maxAsyncDepth Cap on nesting; 0 or Infinity disables it.
 * @param {Function} options.depthError Called with (maxAsyncDepth, depth) to create
 *   the error a render past the cap fails with.
 * @param {Function} cb
 */
function resolveOutput(cache, html, options, cb) {
  const { escape, maxAsyncDepth, depthError } = options;

  const replaceValue = (values, text) => {
    if (typeof text === 'string') {
      for (const id of Object.keys(values)) {
        // Replace every occurrence: a sync helper can repeat one placeholder, and each
        // pass must resolve a whole level of nesting for the maxAsyncDepth count to hold.
        text = text.replaceAll(id, () => values[id]);
        text = text.replaceAll(escape(id), () => escape(values[id]));
      }
    }
    return text;
  };

  // Each pass resolves one level of nested async helpers, so `depth` is the nesting
  // depth reached so far.
  const pass = (res, depth) => {
    resolver.done(cache, (err, values) => {
      if (err) return cb(err);
      for (const key of Object.keys(values)) {
        values[key] = replaceValue(values, values[key]);
      }
      const replaced = replaceValue(values, res);
      // Re-check against the live cache: nested async helpers may have registered new IDs
      // while resolving. Stop if a pass made no progress so unknown IDs can never loop forever.
      if (replaced !== res && resolver.hasResolvers(replaced, cache, escape)) {
        if (maxAsyncDepth && depth >= maxAsyncDepth) {
          // Helpers still in flight may settle later; closing the cache drops their
          // results and stops them from starting more async work.
          resolver.close(cache);
          return cb(depthError(maxAsyncDepth, depth + 1));
        }
        return pass(replaced, depth + 1);
      }
      cb(null, replaced);
    });
  };

  pass(html, 1);
}

module.exports = { registerAsyncHelper, registerPromiseHelper, resolveOutput };
