'use strict';

// The built-in `each`, wrapped so that items whose output is pending are collected
// instead of concatenated. Every item starts straight away, so async content in them
// renders concurrently. Handlebars' own helper still does all the work: it builds its
// result only from what options.fn and options.inverse return (`ret = ret + fn(...)`
// per item, or `ret = inverse(this)` when there are none), so they record their output
// and return '', and the wrapper joins what they recorded. Like the original, it updates
// one data frame for every item; an async helper in an item still sees its own item,
// because async helpers get a copy of their frame (see frames.js).

const { isPending, joinOutput } = require('./output');

/**
 * Wraps the built-in `each` helper.
 */
function registerEach(hb) {
  const each = hb.helpers.each;
  // Regular function: Handlebars calls helpers with the template context as `this`.
  hb.registerHelper('each', function (context, options) {
    if (!options) return each.call(this, context, options);
    const { fn, inverse } = options;
    // The output as a string, as the built-in builds it, until an item's is pending.
    let out = '';
    let parts;
    // Regular functions: blocks may be called with a `this`. The built-in calls them
    // with (context, options).
    const record = (block) =>
      function (blockContext, blockOptions) {
        const value = block.call(this, blockContext, blockOptions);
        if (parts) parts.push(value);
        else if (isPending(value)) parts = out ? [out, value] : [value];
        else out += value;
        return '';
      };
    // The options are this call's own, so they are changed for the built-in's call and
    // put back for any later use, e.g. options.fn in a block of an async helper.
    if (typeof fn === 'function') options.fn = record(fn);
    if (typeof inverse === 'function') options.inverse = record(inverse);
    try {
      each.call(this, context, options);
    } finally {
      options.fn = fn;
      options.inverse = inverse;
    }
    return parts ? joinOutput(parts) : out;
  });
}

module.exports = { registerEach };
