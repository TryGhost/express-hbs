'use strict';

// The built-in `each`, ported from Handlebars 4.7.10 (lib/handlebars/helpers/each.js)
// with two changes, marked CHANGE below:
//
// 1. A data frame per item instead of one frame updated for every item, so an async
//    helper that keeps a reference to its frame across an await still sees its own
//    item.
// 2. Iterations that return pending output are collected instead of concatenated.
//    Every iteration starts straight away, so async content in them renders
//    concurrently.
//
// Everything else follows the original line by line, including which properties of
// the context it reads and when, so edge cases (sparse arrays, arrays a block changes,
// iterators, getters) behave the same. Keep it that way: test/nativeAsyncSpecs.js
// compares this helper with the built-in one.

const { isThenable } = require('./output');

/**
 * Replaces the built-in `each` helper.
 */
function registerEach(hb, runtime) {
  const { appendContextPath, blockParams, createFrame, isArray, isFunction } = hb.Utils;

  // Close an unfinished iterator after the block body threw, like for...of does, so
  // that generators can run their cleanup code. Errors thrown while closing are
  // ignored: the block's error is the one the caller must see.
  function closeIterator(iterator) {
    try {
      const close = iterator['return'];
      if (isFunction(close)) {
        close.call(iterator);
      }
    } catch {
      // NOP
    }
  }

  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper('each', function (context, options) {
    if (!options) {
      throw new hb.Exception('Must pass iterator to #each');
    }

    const fn = options.fn,
      inverse = options.inverse;
    let i = 0,
      ret = '',
      // CHANGE 2: output collected once an iteration is pending.
      parts,
      contextPath;

    if (options.data && options.ids) {
      contextPath = appendContextPath(options.data.contextPath, options.ids[0]) + '.';
    }

    if (isFunction(context)) {
      context = context.call(this);
    }

    function execIteration(field, index, last, value) {
      // CHANGE 1: a new frame for every item.
      let data;
      if (options.data) {
        data = createFrame(options.data);
        data.key = field;
        data.index = index;
        data.first = index === 0;
        data.last = !!last;

        if (contextPath) {
          data.contextPath = contextPath + field;
        }
      }

      const result = fn(value, {
        data: data,
        blockParams: blockParams([value, field], [contextPath + field, null]),
      });
      // CHANGE 2: pending output is collected rather than concatenated.
      if (isThenable(result)) {
        parts = runtime.defer(parts, ret, result);
        ret = '';
      } else {
        ret = ret + result;
      }
    }

    if (context && typeof context === 'object') {
      if (isArray(context)) {
        for (let j = context.length; i < j; i++) {
          if (i in context) {
            execIteration(i, i, i === context.length - 1, context[i]);
          }
        }
      } else if (typeof Symbol === 'function' && context[Symbol.iterator]) {
        const iterator = context[Symbol.iterator]();
        let current = iterator.next();
        while (!current.done) {
          const next = iterator.next();
          try {
            execIteration(i, i, next.done, current.value);
          } catch (e) {
            if (!next.done) {
              closeIterator(iterator);
            }
            throw e;
          }
          current = next;
          i++;
        }
      } else {
        let priorKey;

        Object.keys(context).forEach(function (key) {
          // We're running the iterations one step out of sync so we can detect
          // the last iteration without have to scan the object twice and create
          // an itermediate keys array.
          if (priorKey !== undefined) {
            execIteration(priorKey, i - 1, false, context[priorKey]);
          }
          priorKey = key;
          i++;
        });
        if (priorKey !== undefined) {
          execIteration(priorKey, i - 1, true, context[priorKey]);
        }
      }
    }

    if (i === 0) {
      ret = inverse(this);
    }

    // CHANGE 2
    return parts ? runtime.finish(parts, ret) : ret;
  });
}

module.exports = { registerEach };
