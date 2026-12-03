'use strict';

const { isThenable } = require('./output');

/**
 * Replaces the built-in `each` helper.
 */
function registerEach(hb, runtime) {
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
}

module.exports = { registerEach };
