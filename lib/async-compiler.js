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

const INSTALLED = Symbol('express-hbs async compiler');
const DEPTH_KEY = '_asyncDepth';
const DEPTH_CODE = 'ASYNC_HELPER_DEPTH_EXCEEDED';
const PARTIAL_DEPTH_KEY = '_partialDepth';
const PARTIAL_DEPTH_CODE = 'PARTIAL_DEPTH_EXCEEDED';
const DECORATOR_CODE = 'ASYNC_OUTPUT_CHANGED_BY_DECORATOR';
// Template instances kept for reuse per compiled template.
const MAX_POOLED_TEMPLATES = 16;
// Far deeper than templates nest partials in practice, and well within the call stack.
const MAX_PARTIAL_DEPTH = 128;
// Delimits pending template output in strings returned through Handlebars decorators.
const MARKER = `\u0000express-hbs-async-${Math.random().toString(36).slice(2)}\u0000`;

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
  const out = new PendingOutput((resolve, reject) => {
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
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (isThenable(parts[i])) {
      // Parts before this one are already converted; convert each part only once.
      const prefix = out;
      return pending(
        Promise.all(parts.slice(i)).then((values) => prefix + values.map(stringify).join('')),
      );
    }
    out += stringify(parts[i]);
  }
  return out;
}

/**
 * Calls `fn` with output as a string, once it is no longer pending. Returns fn's
 * result, or a PendingOutput for it if the output was pending.
 */
function mapOutput(output, fn) {
  if (!isThenable(output)) return fn(stringify(output));
  return pending(Promise.resolve(output).then((value) => fn(stringify(value))));
}

// Whether any value of a helper or partial hash is pending. Checked on every call, so
// it allocates nothing.
function hasPendingValue(hash) {
  for (const key in hash) {
    if (isThenable(hash[key])) return true;
  }
  return false;
}

// Waits for the pending values of `hash` and stores the resolved values in it.
function resolveHash(hash) {
  if (!hash) return undefined;
  const keys = Object.keys(hash).filter((key) => isThenable(hash[key]));
  return Promise.all(keys.map((key) => hash[key])).then((values) => {
    keys.forEach((key, i) => {
      hash[key] = values[i];
    });
  });
}

function partialDepthError(name) {
  const err = new Error(
    `Partials are nested more than ${MAX_PARTIAL_DEPTH} levels deep` +
      `${typeof name === 'string' ? ` at "${name}"` : ''}. Does a partial include itself?`,
  );
  err.code = PARTIAL_DEPTH_CODE;
  err.maxPartialDepth = MAX_PARTIAL_DEPTH;
  return err;
}

function depthError(maxAsyncDepth, depth) {
  const err = new Error(`Async helpers are nested more than ${maxAsyncDepth} levels deep.`);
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
  const copy = { ...data };
  if (data._parent) copy._parent = snapshotFrame(data._parent);
  return copy;
}

// Makes options.fn / options.inverse render with `data` merged into their data frame.
function rebindBlocks(options, data) {
  for (const key of ['fn', 'inverse']) {
    const block = options[key];
    if (typeof block !== 'function') continue;
    // Regular function: Handlebars may call blocks with a `this`.
    options[key] = Object.assign(function (context, blockOptions) {
      return block.call(this, context, { ...blockOptions, data: data(blockOptions) });
    }, block);
  }
}

function runtimeReference(compiler, name) {
  return compiler.aliasable(`container.__asyncRuntime.${name}`);
}

// Runs `emit` with compiler.source.functionCall rerouted by `reroute(fn, type, params)`,
// which returns the call to emit instead, or undefined to keep the original call.
function withRerouted(compiler, reroute, emit) {
  const source = compiler.source;
  const functionCall = source.functionCall;
  // Regular function: functionCall is a method of `source`.
  source.functionCall = function (...args) {
    return functionCall.apply(this, reroute(...args) || args);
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
  const rerouteHelperCalls = (compiler) => (fn, type, params) =>
    type === 'call' ? [runtimeReference(compiler, 'call'), '', [fn, ...params]] : undefined;

  class AsyncCompiler extends Base {
    // Child programs (options.fn / options.inverse) use this compiler too.
    get compiler() {
      return AsyncCompiler;
    }

    // The depth caps are carried in the data frame, so templates always get one,
    // even when compiled with `data: false`.
    compile(environment, options, ...rest) {
      return super.compile(environment, { ...options, data: true }, ...rest);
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
      const quotedIndent = indent ? this.quotedString(indent) : '""';
      const partial = runtimeReference(this, 'partial');
      return withRerouted(
        this,
        (fn, type, params) =>
          fn === 'container.invokePartial'
            ? [partial, '', ['container', ...params, quotedIndent]]
            : undefined,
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
      this.source.prepend(`var ${varDeclarations.substring(2)};\n`);
      return this.source.merge();
    }
  }

  return AsyncCompiler;
}

// Methods of Handlebars' JavaScriptCompiler that the async compiler overrides.
const OVERRIDDEN = [
  'invokeHelper',
  'invokeKnownHelper',
  'invokeAmbiguous',
  'blockValue',
  'ambiguousBlockValue',
  'invokePartial',
  'append',
  'appendEscaped',
  'compile',
];
// Helper calls, block helpers, ambiguous blocks and partials, static and dynamic.
const PROBE = '{{a}}{{{b c}}}{{#d}}{{e}}{{/d}}{{#f.g}}x{{/f.g}}{{> h}}{{> (i)}}';

/**
 * Throws unless the async compiler works with this Handlebars environment. It relies
 * on internals of Handlebars' compiler, so this compiles a probe template with it and
 * checks that helper calls and partials were rerouted. Changes nothing.
 */
function assertSupported(hb) {
  const fail = (reason) => {
    throw new Error(
      `asyncHelpers: 'native' does not support Handlebars ${String(hb.VERSION)}: ${reason}.` +
        " Use asyncHelpers: 'legacy', or a Handlebars version this express-hbs release supports.",
    );
  };
  const Base = hb.JavaScriptCompiler;
  if (typeof hb.template !== 'function' || typeof hb.Compiler !== 'function' || !Base) {
    fail('missing compiler or runtime');
  }
  const missing = OVERRIDDEN.filter((name) => typeof Base.prototype[name] !== 'function');
  if (missing.length) fail(`its compiler has no ${missing.join(', ')}`);
  let code;
  try {
    const environment = new hb.Compiler().compile(hb.parse(PROBE), {});
    code = String(new (createAsyncCompiler(Base))().compile(environment, {}));
  } catch (err) {
    fail(`compiling a probe template failed (${err.message})`);
  }
  // Every helper call goes through runtime.call, so no `.call(` is left other than
  // runtime.call itself and the one in Handlebars' lookupProperty. Partials go through
  // runtime.partial.
  const leftover = code.replace(/(__asyncRuntime|hasOwnProperty)\.call\(/g, '');
  if (
    !code.includes('__asyncRuntime.call') ||
    !code.includes('__asyncRuntime.partial') ||
    leftover.includes('.call(') ||
    code.includes('invokePartial')
  ) {
    fail('helper or partial calls were not rerouted');
  }
}

function install(hb) {
  if (hb[INSTALLED]) return hb[INSTALLED];
  assertSupported(hb);

  const escapeExpression = hb.Utils.escapeExpression;
  const SafeString = hb.SafeString;

  // A helper may wrap pending block output in a SafeString, e.g.
  // `cb(new SafeString(options.fn(this)))`. Treat that as pending output too.
  function unwrapSafeString(value) {
    if (value instanceof SafeString && isThenable(value.string)) {
      return pending(Promise.resolve(value.string).then((string) => new SafeString(string)));
    }
    return value;
  }

  // Partials nested on the current call stack. Partials that render later start on a
  // new stack, so the depth reached before that is carried in their data frame
  // (PARTIAL_DEPTH_KEY); see freeze().
  let stackPartialDepth = 0;
  const partialDepth = (data) => stackPartialDepth + ((data && data[PARTIAL_DEPTH_KEY]) || 0);

  // Copies a data frame for something that renders later, recording the partial depth.
  function freeze(data) {
    const snapshot = snapshotFrame(data);
    const depth = partialDepth(data);
    if (depth) snapshot[PARTIAL_DEPTH_KEY] = depth;
    return snapshot;
  }

  // Compiled templates copy these functions into local variables, so none of them may
  // depend on `this`.
  const runtime = {
    // 0 or Infinity disables the cap.
    maxAsyncDepth: 0,

    unwrapSafeString,

    // Called when an output value is a promise: start collecting parts.
    defer(parts, buffer, value) {
      if (!parts) parts = [];
      if (buffer) parts.push(buffer);
      parts.push(value);
      return parts;
    },

    finish(parts, buffer) {
      if (buffer) parts.push(buffer);
      return joinOutput(parts);
    },

    escape(value) {
      return pending(Promise.resolve(value).then(escapeExpression));
    },

    // `fn.call(context, ...args, options)`, waiting for promised args and hash values.
    call(fn, context, ...args) {
      const options = args[args.length - 1];
      const hash = options && options.hash;
      // Hot path: checked without allocating, since most calls have nothing pending.
      let deferred = false;
      for (let i = 0; i < args.length - 1 && !deferred; i++) deferred = isThenable(args[i]);
      if (!deferred && !(hash && hasPendingValue(hash))) {
        return invoke(fn, context, args, options);
      }

      // The helper runs later, so freeze the data frame its blocks will see now.
      if (options && options.data) {
        const snapshot = freeze(options.data);
        options.data = snapshot;
        rebindBlocks(options, (blockOptions) => (blockOptions && blockOptions.data) || snapshot);
      }
      return pending(
        Promise.all([Promise.all(args), resolveHash(hash)]).then(([resolvedArgs]) =>
          invoke(fn, context, resolvedArgs, options),
        ),
      );
    },

    // container.invokePartial, waiting for a promised partial name (dynamic partials),
    // context and hash values, and applying the indentation after the partial has
    // rendered (Handlebars applies it with result.split(), which a promise does not have).
    partial(container, partial, context, options, indent) {
      const run = (resolvedPartial, ctx) => {
        // Catches a partial that includes itself before it overflows the call stack,
        // or, through async helpers, renders forever. Rejects rather than throws, like
        // the async depth cap.
        if (partialDepth(options.data) >= MAX_PARTIAL_DEPTH) {
          return rejected(partialDepthError(options.name || resolvedPartial));
        }
        stackPartialDepth++;
        let result;
        try {
          result = container.invokePartial(resolvedPartial, ctx, options);
        } finally {
          stackPartialDepth--;
        }
        if (!indent) return result;
        return mapOutput(result, (string) => indentLines(String(string), indent));
      };
      const hash = options.hash;
      if (!isThenable(partial) && !isThenable(context) && !(hash && hasPendingValue(hash))) {
        return run(partial, context);
      }

      // The partial renders later, so freeze the data frame it will see now.
      if (options.data) options.data = freeze(options.data);
      return pending(
        Promise.all([partial, context, resolveHash(hash)]).then(([resolvedPartial, ctx]) =>
          run(resolvedPartial, ctx),
        ),
      );
    },
  };

  // Calls a helper. If it returns a promise it may render its blocks later, so they get
  // a copy of the data frame as it is now, one async level deeper than the block the
  // helper was called from.
  function invoke(fn, context, args, options) {
    const result = fn.apply(context, args);
    if (!isThenable(result)) return unwrapSafeString(result);

    const data = options && options.data;
    if (!data) return pending(Promise.resolve(result).then(unwrapSafeString));

    const max = runtime.maxAsyncDepth;
    const capped = Boolean(max) && max !== Infinity;
    const level = (data[DEPTH_KEY] || 0) + 1;
    // A helper past the cap fails the render, and so do its blocks when it renders them
    // later, so they start no further async work. Whether a helper is async is only
    // known once it has been called, so the helper itself has run. Both reject rather
    // than throw: a callback helper renders its blocks in its own callback, where a
    // throw would escape the render as an uncaught exception.
    if (capped && level > max) {
      if (typeof result.catch === 'function') result.catch(noop);
      for (const key of ['fn', 'inverse']) {
        if (typeof options[key] === 'function') {
          options[key] = () => rejected(depthError(max, level));
        }
      }
      return rejected(depthError(max, level));
    }
    // Block helpers such as `each` reuse one frame and update @index etc. for every
    // item, so by the time this helper renders its blocks the frame may have moved on.
    // Blocks rendered with their own data keep it. A helper that kept a reference to
    // options.fn before returning bypasses this and sees the live frame.
    if (typeof options.fn === 'function' || typeof options.inverse === 'function') {
      const snapshot = freeze(data);
      // Frames the helper derives from options.data later start from the copy too.
      options.data = snapshot;
      rebindBlocks(options, (blockOptions) => {
        const frame = (blockOptions && blockOptions.data) || snapshot;
        return capped ? { ...frame, [DEPTH_KEY]: level } : frame;
      });
    }
    return pending(Promise.resolve(result).then(unwrapSafeString));
  }

  hb.JavaScriptCompiler = createAsyncCompiler(hb.JavaScriptCompiler);

  // Handlebars' runtime returns `'' + templateSpec.main(...)`, which would turn a
  // promise into "[object Promise]". When main's result is pending, keep it and return
  // it instead. main also receives `container`, which is how compiled code reaches
  // `runtime`.
  //
  // A render that is still pending also needs its own instance of the template.
  // Handlebars stores a render's helpers, partials and decorators on the template's
  // container, and the next render of that template replaces them. Blocks that render
  // later read them from the container, so a shared one would give them another
  // render's helpers. Instances are taken from a pool for each render, and returned
  // once its output has resolved.
  const template = hb.template;
  hb.template = (spec) => {
    const main = spec.main;
    const instantiate = () => {
      const instance = { outputs: null, render: null };
      // Regular function: Handlebars calls main with a `this`.
      const wrappedMain = function (container, ...rest) {
        container.__asyncRuntime = runtime;
        const result = main.call(this, container, ...rest);
        if (!isThenable(result)) return result;
        // Pending output stands in as a marker in what Handlebars and any decorators
        // return, and is put back in afterwards.
        if (!instance.outputs) return '';
        instance.outputs.push(result);
        return `${MARKER}${instance.outputs.length - 1}${MARKER}`;
      };
      if (main.decorator) wrappedMain.decorator = main.decorator;
      instance.render = template.call(hb, { ...spec, main: wrappedMain });
      return instance;
    };
    const shared = instantiate().render;
    const pool = [];
    const release = (instance) => {
      instance.outputs = null;
      if (pool.length < MAX_POOLED_TEMPLATES) pool.push(instance);
    };
    // Regular function: Handlebars may call templates with a `this`.
    const render = function (context, options) {
      const instance = pool.pop() || instantiate();
      const outputs = (instance.outputs = []);
      // An instance whose render throws is dropped: blocks may still be using it.
      const string = instance.render.call(this, context, options);
      if (!outputs.length) {
        release(instance);
        return string;
      }
      const result = restoreOutputs(string, outputs);
      // Returned only once everything rendered, so a failed render's instance is dropped.
      result.then(
        () => release(instance),
        () => {},
      );
      return result;
    };
    return Object.assign(render, shared);
  };

  // Like the built-in `each`, but collects iterations that may be pending. Every
  // iteration starts straight away, so async content in them renders concurrently.
  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper('each', function (context, options) {
    if (typeof context === 'function') context = context.call(this);
    const fn = options.fn;
    const data = options.data ? hb.createFrame(options.data) : undefined;
    // With the trackIds compile option, as in the built-in each.
    const contextPath =
      options.data && options.ids
        ? `${hb.Utils.appendContextPath(options.data.contextPath, options.ids[0])}.`
        : undefined;
    let out = '';
    let parts;
    let count = 0;

    const iterate = (item, key, index, last) => {
      if (data) {
        data.key = key;
        data.index = index;
        data.first = index === 0;
        data.last = last;
        if (contextPath) data.contextPath = contextPath + key;
      }
      const blockParams = hb.Utils.blockParams([item, key], [contextPath + key, null]);
      const result = fn(item, { data, blockParams });
      count++;
      if (isThenable(result)) {
        parts = runtime.defer(parts, out, result);
        out = '';
      } else if (result != null) {
        out += result;
      }
    };

    if (context && typeof context === 'object') {
      if (Array.isArray(context)) {
        context.forEach((item, i) => iterate(item, i, i, i === context.length - 1));
      } else if (typeof context[Symbol.iterator] === 'function') {
        const items = Array.from(context);
        items.forEach((item, i) => iterate(item, i, i, i === items.length - 1));
      } else {
        const keys = Object.keys(context);
        keys.forEach((key, i) => iterate(context[key], key, i, i === keys.length - 1));
      }
    }
    if (!count) return options.inverse(this);
    return parts ? runtime.finish(parts, out) : out;
  });

  hb[INSTALLED] = runtime;
  return runtime;
}

// Puts pending outputs back where their markers are in a template's result.
function restoreOutputs(string, outputs) {
  const pieces = string.split(MARKER);
  // Odd pieces are marker indexes. Each output must still be there.
  const used = new Set();
  let intact = pieces.length % 2 === 1;
  for (let i = 1; intact && i < pieces.length; i += 2) {
    intact = /^\d+$/.test(pieces[i]) && Number(pieces[i]) < outputs.length;
    used.add(pieces[i]);
  }
  if (!intact || used.size !== outputs.length) {
    // The render failed, so nothing waits for the outputs; don't leave them unhandled.
    for (const output of outputs) output.catch(() => {});
    const err = new Error(
      "A decorator changed or removed async helper output. With asyncHelpers: 'native'," +
        ' decorators may add to or wrap the output they are given, but must keep it unchanged.',
    );
    err.code = DECORATOR_CODE;
    return rejected(err);
  }
  return joinOutput(pieces.map((piece, i) => (i % 2 ? outputs[piece] : piece)));
}

function indentLines(string, indent) {
  const lines = string.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] && i + 1 === lines.length) break;
    lines[i] = indent + lines[i];
  }
  return lines.join('\n');
}

function isInstalled(hb) {
  return Boolean(hb[INSTALLED]);
}

// The runtime of an environment set up for native mode, or undefined.
function runtimeOf(hb) {
  return hb[INSTALLED];
}

module.exports = {
  assertSupported,
  DECORATOR_CODE,
  DEPTH_CODE,
  PARTIAL_DEPTH_CODE,
  install,
  isInstalled,
  isThenable,
  joinOutput,
  mapOutput,
  runtimeOf,
};
