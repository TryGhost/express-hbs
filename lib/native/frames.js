'use strict';

// @data frames of async helpers.
//
// An async helper (see runtime.js) gets a copy of its data frame, taken when it is
// called, and its blocks render with that copy, also after its await. So nothing it
// does with options.data reaches the rest of the template, and later changes to the
// frame, e.g. from a loop helper that reuses one frame for every item, don't reach the
// helper. Sync helpers get the frame itself, as with stock Handlebars.

// The copies record the helper call they belong to under a private key, so that a
// template rendered with one joins that call's render while it is still running (see
// template.js).
const NODE_KEY = Symbol('express-hbs helper call');

const isObject = (value) => Boolean(value) && typeof value === 'object';

// Copies a frame and the frames it was created from (_parent), keeping the order of
// keys. Getters stay getters and are not called, and non-enumerable and read-only
// properties stay so. Records `node` if given.
//
// Only ordinary objects are copied, which is what Handlebars and helpers create frames
// as. Anything else, e.g. a class instance the app passed as @data, is the app's own
// object and is used as it is: a copy can't have its private fields, which its getters
// may read.
function snapshot(frame, node) {
  if (!isObject(frame)) return frame;
  const prototype = Object.getPrototypeOf(frame);
  if (prototype !== Object.prototype && prototype !== null) return frame;
  const copy = plainCopy(frame) || exactCopy(frame);
  if (node) Object.defineProperty(copy, NODE_KEY, { value: node, configurable: true });
  if (!Object.isExtensible(frame)) Object.preventExtensions(copy);
  return copy;
}

// A copy of a frame that is a plain object with only ordinary data properties, the
// usual case, as an ordinary object; or undefined.
function plainCopy(frame) {
  if (Object.getPrototypeOf(frame) !== Object.prototype || !Object.isExtensible(frame)) {
    return undefined;
  }
  const copy = {};
  for (const key of Reflect.ownKeys(frame)) {
    // A copy's helper call, which the new copy records itself if it belongs to one.
    if (key === NODE_KEY) continue;
    const descriptor = Reflect.getOwnPropertyDescriptor(frame, key);
    if (
      !('value' in descriptor) ||
      !descriptor.writable ||
      !descriptor.enumerable ||
      !descriptor.configurable
    ) {
      return undefined;
    }
    // defineProperty, not assignment: an own "__proto__" key stays a plain property.
    if (key === '__proto__') Object.defineProperty(copy, key, descriptor);
    else copy[key] = key === '_parent' ? snapshot(descriptor.value) : descriptor.value;
  }
  return copy;
}

// A copy with the same property descriptors, also read-only and non-configurable
// ones, e.g. of a frozen frame. A _parent value is copied too, whatever its descriptor:
// the copy is a new object, so it can hold a copy of the parent read-only.
function exactCopy(frame) {
  const descriptors = Object.getOwnPropertyDescriptors(frame);
  // A copy's helper call, which the new copy records itself if it belongs to one. It is
  // read-only once a helper froze its copy.
  delete descriptors[NODE_KEY];
  const parent = descriptors._parent;
  if (parent && 'value' in parent) parent.value = snapshot(parent.value);
  return Object.create(Object.getPrototypeOf(frame), descriptors);
}

// The helper call `frame` belongs to, if its render is still running.
function ownerOf(frame) {
  for (; isObject(frame); frame = frame._parent) {
    const node = frame[NODE_KEY];
    if (node) return node.render && !node.render.done ? node : undefined;
  }
  return undefined;
}

module.exports = { NODE_KEY, snapshot, ownerOf };
