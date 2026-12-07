'use strict';

// Globals that Handlebars' spec files expect (spec/env/common.js and spec/env/node.js
// upstream), set up to compile with native async helpers. Loaded in a child process
// per mode, see run.js.
//
// mode 'sync':     helpers are unchanged, so native templates must behave like stock.
// mode 'deferred': every helper, built-ins included, is registered as an async helper
//                  and runs after a macrotask. Blocks therefore render after the
//                  template, helper or partial that called them has moved on, and
//                  the output must still match stock Handlebars.

const path = require('path');
const chai = require('chai');
const sinon = require('sinon');
const stock = require('handlebars');
const nativeEngine = require('../../lib/native');

const isThenable = (value) => value != null && typeof value.then === 'function';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(specDir, mode) {
  // Renders and checks started by the running test; the runner waits for them.
  // `handled` holds the renders an assertion consumed. The rest must not reject.
  const state = { pending: [], checks: [], handled: new Set() };

  const DELAYED = Symbol('delayed');
  // `runtime` is the native runtime of the environment the helper is used in.
  const delay = (runtime, fn) => {
    if (mode !== 'deferred' || typeof fn !== 'function' || fn[DELAYED]) return fn;
    const delayed = runtime.asyncHelper(function (...args) {
      return tick().then(() => fn.apply(this, args));
    });
    delayed[DELAYED] = true;
    return delayed;
  };
  const delayAll = (runtime, helpers) => {
    if (!helpers || mode !== 'deferred') return helpers;
    const out = {};
    for (const key of Object.keys(helpers)) out[key] = delay(runtime, helpers[key]);
    return out;
  };

  // Wraps a compiled template to delay helpers passed at render time and to record
  // top-level renders, so assertions can wait for them.
  const track = (runtime, template) => {
    if (typeof template !== 'function') return template;
    const tracked = function (context, options) {
      if (options && options.helpers) {
        options = { ...options, helpers: delayAll(runtime, options.helpers) };
      }
      const result = template.call(this, context, options);
      if (!(options && options.partial) && isThenable(result)) {
        result.catch(() => {});
        state.pending.push(result);
      }
      return result;
    };
    return Object.assign(tracked, template);
  };

  const nativeEnv = () => {
    const env = stock.create();
    const runtime = nativeEngine.install(env);
    const { compile, template, registerHelper } = env;
    env.compile = function (...args) {
      return track(runtime, compile.apply(this, args));
    };
    env.template = function (...args) {
      return track(runtime, template.apply(this, args));
    };
    env.registerHelper = function (name, fn, ...rest) {
      if (typeof name === 'object') {
        return registerHelper.call(this, delayAll(runtime, name), fn, ...rest);
      }
      return registerHelper.call(this, name, delay(runtime, fn), ...rest);
    };
    for (const key of Object.keys(env.helpers)) env.helpers[key] = delay(runtime, env.helpers[key]);
    return env;
  };

  chai.use(require('dirty-chai'));
  global.expect = chai.expect;
  global.sinon = sinon;
  global.Handlebars = nativeEnv();
  global.Handlebars.create = nativeEnv;
  global.CompilerContext = {
    compile(source, options) {
      const spec = global.handlebarsEnv.precompile(source, options);
      // Precompiled output is evaluated the way upstream's spec/env/node.js does.
      // oxlint-disable-next-line no-eval
      return global.handlebarsEnv.template(eval(`(${spec})`));
    },
    compileWithPartial(source, options) {
      return global.handlebarsEnv.compile(source, options);
    },
  };
  require(path.join(specDir, 'env/common'));

  // Assertions that wait for promised output. Upstream's assert synchronously.
  // A check that fails before the runner waits for it is not an unhandled rejection;
  // the runner reports it.
  const check = (promise) => {
    promise.catch(() => {});
    state.checks.push(promise);
  };
  const handle = (render) => state.handled.add(render);
  const throwsLike = (err, errorLike, matcher, message) =>
    chai
      .expect(() => {
        throw err;
      })
      .to.throw(errorLike, matcher, message);

  const Bench = global.expectTemplate('').constructor;
  Bench.prototype.toCompileTo = function (expected) {
    const result = this._compileAndExecute();
    if (!isThenable(result)) return chai.expect(result).to.equal(expected, this.message);
    handle(result);
    check(result.then((actual) => chai.expect(actual).to.equal(expected, this.message)));
  };
  Bench.prototype.toThrow = function (errorLike, matcher) {
    let result;
    try {
      result = this._compileAndExecute();
    } catch (err) {
      return throwsLike(err, errorLike, matcher, this.message);
    }
    if (!isThenable(result)) throw new chai.AssertionError(`Expected to throw: ${this.message}`);
    handle(result);
    check(
      result.then(
        () => {
          throw new chai.AssertionError(`Expected to reject: ${this.message}`);
        },
        (err) => throwsLike(err, errorLike, matcher, this.message),
      ),
    );
  };

  const equals = global.equals;
  global.equals = global.equal = (actual, expected, message) => {
    if (isThenable(actual)) {
      handle(actual);
      check(actual.then((value) => equals(value, expected, message)));
    } else equals(actual, expected, message);
  };
  global.shouldCompileToWithPartials = (source, hashOrArray, partials, expected, message) =>
    global.equals(global.compileWithPartials(source, hashOrArray, partials), expected, message);

  const shouldThrow = global.shouldThrow;
  global.shouldThrow = (callback, type, message) => {
    const before = state.pending.length;
    let threw = false;
    let error;
    try {
      callback();
    } catch (err) {
      threw = true;
      error = err;
    }
    const started = state.pending.slice(before);
    // Upstream's shouldThrow checks the outcome of this call, rather than calling the
    // callback again, which could behave differently the second time.
    if (threw) {
      return shouldThrow(
        () => {
          throw error;
        },
        type,
        message,
      );
    }
    if (started.length === 0) return shouldThrow(() => {}, type, message);
    started.forEach(handle);
    check(
      Promise.allSettled(started).then((results) => {
        const rejected = results.find((result) => result.status === 'rejected');
        if (!rejected) throw new chai.AssertionError('It failed to throw');
        shouldThrow(
          () => {
            throw rejected.reason;
          },
          type,
          message,
        );
      }),
    );
  };

  // Runs a test body, then waits for the renders and checks it started.
  const wrapTest = (fn) => {
    if (typeof fn !== 'function' || fn.length > 0) return fn;
    return async function () {
      state.pending = [];
      state.checks = [];
      state.handled = new Set();
      // Everything the test started is waited for even once something has failed, so
      // no render or check outlives its test. The first failure is reported.
      let failure;
      const attempt = async (run) => {
        try {
          await run();
        } catch (err) {
          if (!failure) failure = { err };
        }
      };
      await attempt(() => fn.call(this));
      // Checks and renders can start more of both (e.g. an assertion in a helper of a
      // render no assertion consumed), so wait until neither list grows.
      let checked = 0;
      let rendered = 0;
      while (checked < state.checks.length || rendered < state.pending.length) {
        if (checked < state.checks.length) {
          const promise = state.checks[checked++];
          await attempt(() => promise);
          continue;
        }
        // A render no assertion consumed must still succeed, as it would have to with
        // stock Handlebars, where it throws synchronously.
        const render = state.pending[rendered++];
        if (state.handled.has(render)) continue;
        await attempt(() =>
          render.catch((reason) => {
            const message = reason instanceof Error ? reason.message : String(reason);
            throw new Error(`A render the test did not assert on rejected: ${message}`, {
              cause: reason,
            });
          }),
        );
      }
      if (failure) throw failure.err;
    };
  };

  return { wrapTest };
}

module.exports = { setup };
