'use strict';

/**
 * Makes a Handlebars environment render helpers that return promises.
 *
 * Compiled templates stay synchronous until something is actually async:
 *
 * - Helper calls go through `call`, which invokes the helper directly unless one of its
 *   arguments or hash values is a promise, in which case it waits for them first.
 * - Output is built as a string, as in stock Handlebars. When an output value turns out
 *   to be a promise the program switches to collecting parts and returns a
 *   PendingOutput (a Promise) for the joined result. A template with no async helpers
 *   therefore still returns a plain string.
 * - A PendingOutput used as a string (a block helper doing `s += options.fn(x)` around
 *   async content) throws, pointing at joinOutput / mapOutput.
 *
 * This works by extending Handlebars' JavaScriptCompiler and wrapping `template()`.
 * Every override delegates to the original where it can; see the notes on each.
 *
 * express-hbs installs it when the `asyncHelpers: 'native'` option is set. Installing
 * changes the Handlebars environment for good.
 */

var INSTALLED = Symbol('express-hbs async compiler');
var DEPTH_KEY = '_asyncDepth';
var DEPTH_CODE = 'ASYNC_HELPER_DEPTH_EXCEEDED';

function isThenable(value) {
  return value != null && typeof value.then === 'function';
}

function noop() {}

class PendingOutput extends Promise {
  static get [Symbol.species]() {
    return Promise;
  }

  [Symbol.toPrimitive]() {
    throw new TypeError(
      'Block output that contains async content was used as a string. In block helpers,' +
        ' collect options.fn() results with hbs.joinOutput(parts), transform them with' +
        ' hbs.mapOutput(output, fn), or make the helper async and await them.',
    );
  }
}

function pending(promise) {
  var out = new PendingOutput(function (resolve, reject) {
    promise.then(resolve, reject);
  });
  // The render reports rejections. This stops Node flagging ones that are dropped
  // because the render already failed.
  out.catch(noop);
  return out;
}

function rejected(err) {
  return pending(Promise.reject(err));
}

function stringify(value) {
  return value == null ? '' : String(value);
}

/**
 * Joins output parts. Returns a string when no part is pending, else a PendingOutput.
 */
function joinOutput(parts) {
  var out = '';
  for (var i = 0; i < parts.length; i++) {
    var value = parts[i];
    if (isThenable(value)) {
      return pending(
        Promise.all(parts).then(function (values) {
          return values.map(stringify).join('');
        }),
      );
    }
    if (value != null) out += value;
  }
  return out;
}

/**
 * Calls `fn` with output as a string, once it is no longer pending. Returns fn's
 * result, or a PendingOutput for it if the output was pending.
 */
function mapOutput(output, fn) {
  if (!isThenable(output)) return fn(stringify(output));
  return pending(
    Promise.resolve(output).then(function (value) {
      return fn(stringify(value));
    }),
  );
}

function depthError(maxAsyncDepth, depth) {
  var err = new Error('Async helpers are nested more than ' + maxAsyncDepth + ' levels deep.');
  err.code = DEPTH_CODE;
  err.maxAsyncDepth = maxAsyncDepth;
  err.depth = depth;
  return err;
}

// Copies a data frame and its parents. Used when a block runs later than it was
// called: block helpers commonly reuse one frame and update @index etc. in a loop.
function snapshotFrame(data) {
  if (!data || typeof data !== 'object') return data;
  // Spread, not Object.assign: an own "__proto__" key must stay a plain property
  // instead of replacing the copy's prototype.
  var copy = { ...data };
  if (data._parent) copy._parent = snapshotFrame(data._parent);
  return copy;
}

// Makes options.fn / options.inverse render with `data` merged into their data frame.
function rebindBlocks(options, data) {
  ['fn', 'inverse'].forEach(function (key) {
    var block = options[key];
    if (typeof block !== 'function') return;
    options[key] = Object.assign(function (context, blockOptions) {
      return block.call(this, context, { ...blockOptions, data: data(blockOptions) });
    }, block);
  });
}

function runtimeReference(compiler, name) {
  return compiler.aliasable('container.__asyncRuntime.' + name);
}

// Runs `emit` with this.source.functionCall rerouted by `reroute(fn, type, params)`,
// which returns the call to emit instead, or undefined to keep the original call.
function withRerouted(compiler, reroute, emit) {
  var source = compiler.source;
  var functionCall = source.functionCall;
  source.functionCall = function (fn, type, params) {
    var rerouted = reroute(fn, type, params);
    if (rerouted) return functionCall.apply(this, rerouted);
    return functionCall.apply(this, arguments);
  };
  try {
    return emit();
  } finally {
    source.functionCall = functionCall;
  }
}

/**
 * Subclass of Handlebars' JavaScriptCompiler that emits the code described at the top
 * of this file. Extends `Base`, the environment's compiler, so a custom one is kept.
 */
function createAsyncCompiler(Base) {
  // Helper-invoking opcodes emit `fn.call(context, ...)`. Reroute those through
  // runtime.call. Relies on these opcodes using this.source.functionCall(fn, 'call', ...).
  function rerouteHelperCalls(compiler) {
    return function (fn, type, params) {
      if (type !== 'call') return undefined;
      return [runtimeReference(compiler, 'call'), '', [fn].concat(params)];
    };
  }

  class AsyncCompiler extends Base {
    // Child programs (options.fn / options.inverse) use this compiler too.
    get compiler() {
      return AsyncCompiler;
    }

    invokeHelper(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeHelper(...args));
    }

    invokeKnownHelper(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeKnownHelper(...args));
    }

    invokeAmbiguous(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeAmbiguous(...args));
    }

    blockValue(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.blockValue(...args));
    }

    ambiguousBlockValue(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.ambiguousBlockValue(...args));
    }

    // Reroutes `container.invokePartial(...)` through runtime.partial, which handles
    // the indentation itself.
    invokePartial(isDynamic, name, indent) {
      var quotedIndent = indent ? this.quotedString(indent) : '""';
      var partial = runtimeReference(this, 'partial');
      return withRerouted(
        this,
        function (fn, type, params) {
          if (fn !== 'container.invokePartial') return undefined;
          return [partial, '', ['container'].concat(params, [quotedIndent])];
        },
        () => super.invokePartial(isDynamic, name, undefined),
      );
    }

    // Output is appended to a string buffer. A promise switches the program to parts.
    append() {
      this.useRegister('value');
      this.useRegister('parts');
      this.pushSource([
        'if ((value = ',
        this.popStack(),
        ') != null) { if (typeof value.then === "function") { parts = ',
        runtimeReference(this, 'defer'),
        '(parts, buffer, value); buffer = ""; } else { buffer += value; } }',
      ]);
    }

    appendEscaped() {
      this.useRegister('value');
      this.useRegister('parts');
      this.pushSource([
        'value = ',
        this.popStack(),
        '; if (value != null && typeof value.then === "function") { parts = ',
        runtimeReference(this, 'defer'),
        '(parts, buffer, ',
        runtimeReference(this, 'escape'),
        '(value)); buffer = ""; } else { buffer += ',
        this.aliasable('container.escapeExpression'),
        '(value); }',
      ]);
    }

    // With append/appendEscaped overridden, this is only used for static template text.
    appendToBuffer(source, location) {
      if (!Array.isArray(source)) source = [source];
      return ['buffer += ', this.source.wrap(source, location), ';'];
    }

    // Replaces Handlebars' buffer merging: every program returns its buffer, or the
    // joined parts once something was pending.
    mergeSource(varDeclarations) {
      if (!this.registers.parts) varDeclarations += ', parts';
      varDeclarations += ', buffer = ""';
      this.source.push('return parts ? container.__asyncRuntime.finish(parts, buffer) : buffer;');
      this.source.prepend('var ' + varDeclarations.substring(2) + ';\n');
      return this.source.merge();
    }
  }

  return AsyncCompiler;
}

function install(hb) {
  if (hb[INSTALLED]) return hb[INSTALLED];

  var escapeExpression = hb.Utils.escapeExpression;
  var SafeString = hb.SafeString;

  // A helper may wrap pending block output in a SafeString, e.g.
  // `cb(new SafeString(options.fn(this)))`. Treat that as pending output too.
  function unwrapSafeString(value) {
    if (value instanceof SafeString && isThenable(value.string)) {
      return pending(
        Promise.resolve(value.string).then(function (string) {
          return new SafeString(string);
        }),
      );
    }
    return value;
  }

  var runtime = {
    // 0 or Infinity disables the cap.
    maxAsyncDepth: 0,

    unwrapSafeString: unwrapSafeString,

    // Called when an output value is a promise: start collecting parts.
    defer: function (parts, buffer, value) {
      if (!parts) parts = [];
      if (buffer) parts.push(buffer);
      parts.push(value);
      return parts;
    },

    finish: function (parts, buffer) {
      if (buffer) parts.push(buffer);
      return joinOutput(parts);
    },

    escape: function (value) {
      return pending(Promise.resolve(value).then(escapeExpression));
    },

    // `fn.call(context, ...args, options)`, waiting for promised args and hash values.
    call: function (fn, context) {
      var n = arguments.length;
      var options = arguments[n - 1];
      var hash = options && options.hash;
      var deferred = false;
      for (var i = 2; i < n - 1 && !deferred; i++) deferred = isThenable(arguments[i]);
      if (!deferred && hash) {
        for (var key in hash) {
          if (isThenable(hash[key])) {
            deferred = true;
            break;
          }
        }
      }
      var args = Array.prototype.slice.call(arguments, 2);
      if (!deferred) return invoke(fn, context, args, options);

      // The helper runs later, so freeze the data frame its blocks will see now.
      if (options && options.data) {
        var snapshot = snapshotFrame(options.data);
        options.data = snapshot;
        rebindBlocks(options, function (blockOptions) {
          return (blockOptions && blockOptions.data) || snapshot;
        });
      }
      var hashKeys = hash
        ? Object.keys(hash).filter(function (k) {
            return isThenable(hash[k]);
          })
        : [];
      return pending(
        Promise.all([
          Promise.all(args),
          Promise.all(
            hashKeys.map(function (k) {
              return hash[k];
            }),
          ),
        ]).then(function (resolved) {
          hashKeys.forEach(function (k, j) {
            hash[k] = resolved[1][j];
          });
          return invoke(fn, context, resolved[0], options);
        }),
      );
    },

    // container.invokePartial, waiting for a promised context, and applying the
    // indentation after the partial has rendered (Handlebars applies it with
    // result.split(), which a promise does not have).
    partial: function (container, partial, context, options, indent) {
      function run(ctx) {
        var result = container.invokePartial(partial, ctx, options);
        if (!indent) return result;
        return mapOutput(result, function (string) {
          return indentLines(String(string), indent);
        });
      }
      return isThenable(context) ? pending(Promise.resolve(context).then(run)) : run(context);
    },
  };

  // Calls a helper. If it returns a promise it is one async level deeper than the block
  // it was called from; blocks it renders later run at that level.
  function invoke(fn, context, args, options) {
    var result = fn.apply(context, args);
    if (!isThenable(result)) return unwrapSafeString(result);

    var data = options && options.data;
    var max = runtime.maxAsyncDepth;
    if (data && max && max !== Infinity) {
      var level = (data[DEPTH_KEY] || 0) + 1;
      // Rebind first: a helper past the cap that is still running must not render its
      // blocks later, or it would keep starting more async work.
      // A helper past the cap fails instead of rendering, and so do its blocks when it
      // renders them later, so it starts no further async work. Both reject rather than
      // throw: a callback helper renders its blocks in its own callback, where a throw
      // would escape the render as an uncaught exception.
      if (level > max) {
        if (typeof result.catch === 'function') result.catch(noop);
        ['fn', 'inverse'].forEach(function (key) {
          if (typeof options[key] === 'function') {
            options[key] = function () {
              return rejected(depthError(max, level));
            };
          }
        });
        return rejected(depthError(max, level));
      }
      rebindBlocks(options, function (blockOptions) {
        var frame = { ...((blockOptions && blockOptions.data) || data) };
        frame[DEPTH_KEY] = level;
        return frame;
      });
    }
    return pending(Promise.resolve(result).then(unwrapSafeString));
  }

  hb.JavaScriptCompiler = createAsyncCompiler(hb.JavaScriptCompiler);

  // Handlebars' runtime returns `'' + templateSpec.main(...)`, which would turn a
  // promise into "[object Promise]". Keep main's real result and return that instead.
  // main also receives `container`, which is how compiled code reaches `runtime`.
  var template = hb.template;
  hb.template = function (spec) {
    var result;
    var main = spec.main;
    var wrappedMain = function (container) {
      container.__asyncRuntime = runtime;
      result = main.apply(this, arguments);
      return '';
    };
    if (main.decorator) wrappedMain.decorator = main.decorator;
    var compiled = template.call(hb, Object.assign({}, spec, { main: wrappedMain }));
    var render = function (context, options) {
      result = undefined;
      var string = compiled.call(this, context, options);
      var output = result;
      result = undefined;
      return output === undefined ? string : output;
    };
    return Object.assign(render, compiled);
  };

  // Like the built-in `each`, but collects iterations that may be pending. Every
  // iteration starts straight away, so async content in them renders concurrently.
  hb.registerHelper('each', function (context, options) {
    if (typeof context === 'function') context = context.call(this);
    var fn = options.fn;
    var data = options.data ? hb.createFrame(options.data) : undefined;
    var out = '';
    var parts;
    var count = 0;

    function iterate(item, key, index, last) {
      if (data) {
        data.key = key;
        data.index = index;
        data.first = index === 0;
        data.last = last;
      }
      var result = fn(item, { data: data, blockParams: [item, key] });
      count++;
      if (isThenable(result)) {
        parts = runtime.defer(parts, out, result);
        out = '';
      } else if (result != null) {
        out += result;
      }
    }

    if (context && typeof context === 'object') {
      var i, l;
      if (Array.isArray(context)) {
        for (i = 0, l = context.length; i < l; i++) iterate(context[i], i, i, i === l - 1);
      } else if (typeof context[Symbol.iterator] === 'function') {
        var items = Array.from(context);
        for (i = 0, l = items.length; i < l; i++) iterate(items[i], i, i, i === l - 1);
      } else {
        var keys = Object.keys(context);
        for (i = 0, l = keys.length; i < l; i++) {
          iterate(context[keys[i]], keys[i], i, i === l - 1);
        }
      }
    }
    if (!count) return options.inverse(this);
    return parts ? runtime.finish(parts, out) : out;
  });

  hb[INSTALLED] = runtime;
  return runtime;
}

function indentLines(string, indent) {
  var lines = string.split('\n');
  for (var i = 0, l = lines.length; i < l; i++) {
    if (!lines[i] && i + 1 === l) break;
    lines[i] = indent + lines[i];
  }
  return lines.join('\n');
}

function isInstalled(hb) {
  return Boolean(hb[INSTALLED]);
}

module.exports = {
  DEPTH_CODE: DEPTH_CODE,
  install: install,
  isInstalled: isInstalled,
  isThenable: isThenable,
  joinOutput: joinOutput,
  mapOutput: mapOutput,
};
