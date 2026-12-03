'use strict';

const { isThenable } = require('./output');

// Lets a generator run its cleanup code after a block threw, like for...of does.
function closeIterator(iterator) {
  try {
    if (typeof iterator.return === 'function') iterator.return();
  } catch {
    // The block's error is the one to report.
  }
}

/**
 * Replaces the built-in `each` helper.
 */
function registerEach(hb, runtime) {
  // Like the built-in `each`, but collects iterations that may be pending. Every
  // iteration starts straight away, so async content in them renders concurrently.
  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper('each', function (context, options) {
    if (!options) throw new hb.Exception('Must pass iterator to #each');
    if (typeof context === 'function') context = context.call(this);
    const fn = options.fn;
    // With the trackIds compile option, as in the built-in each.
    const contextPath =
      options.data && options.ids
        ? `${hb.Utils.appendContextPath(options.data.contextPath, options.ids[0])}.`
        : undefined;
    let out = '';
    let parts;
    let count = 0;

    const iterate = (item, key, index, last) => {
      // A frame per item, unlike the built-in each, so an async helper that keeps a
      // reference to its frame across an await still sees its own item.
      const data = options.data ? hb.createFrame(options.data) : undefined;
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

    let emptyArray;
    if (context && typeof context === 'object') {
      if (Array.isArray(context)) {
        emptyArray = context.length === 0;
        context.forEach((item, i) => iterate(item, i, i, i === context.length - 1));
      } else if (typeof context[Symbol.iterator] === 'function') {
        // Like the built-in each, read one item ahead to know which is last, so the
        // iterator advances as items render.
        const iterator = context[Symbol.iterator]();
        let current = iterator.next();
        for (let i = 0; !current.done; i++) {
          const next = iterator.next();
          try {
            iterate(current.value, i, i, next.done);
          } catch (err) {
            if (!next.done) closeIterator(iterator);
            throw err;
          }
          current = next;
        }
      } else {
        const keys = Object.keys(context);
        keys.forEach((key, i) => iterate(context[key], key, i, i === keys.length - 1));
      }
    }
    // Like the built-in each, an array is empty by its length before iterating, so one
    // with only holes renders nothing rather than the inverse block, and so does one a
    // block empties.
    if (emptyArray === undefined ? count === 0 : emptyArray) return options.inverse(this);
    return parts ? runtime.finish(parts, out) : out;
  });
}

module.exports = { registerEach };
