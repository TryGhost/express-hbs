'use strict';

// Handlebars spec tests that are expected to fail with asyncHelpers: 'native', by mode,
// with the reason. Titles are mocha's full titles.

const DECORATORS =
  'Decorators other than inline partials are not supported in native mode (see README).';
const GENERATED_SOURCE =
  'Checks the text of the generated JavaScript, which the native compiler changes.';
const SYNC_ASSERTION =
  'Asserts a side effect or result synchronously, right after starting the render, ' +
  'outside the assertions env.js can wait for. Passes once the render is awaited.';
const BLOCK_OUTPUT_AS_STRING =
  'A test helper concatenates block output that contains async content, which native ' +
  'mode refuses on purpose: block helpers use joinOutput / mapOutput (see README).';
const HELPER_RUNS_LATER =
  'Expects a helper to run while each is still iterating, or a block error to close ' +
  'the iterator. A delayed helper runs after each has read every item.';
const STOCK_PRECOMPILED =
  'A template precompiled by Handlebars 4.0-4.2 cannot wait for async helpers (see README).';

const decorators = [
  'blocks decorators should apply mustache decorators',
  'blocks decorators should apply allow undefined return',
  'blocks decorators should apply block decorators',
  'blocks decorators should support nested decorators',
  'blocks decorators should apply multiple decorators',
  'blocks decorators should access parent variables',
  'blocks decorators should work with root program',
  'blocks decorators should fail when accessing variables from root',
  'security issues GHSA-9cx6-37pm-9jff: malformed decorators should fail safely should throw a controlled error for unknown decorators',
];

const generatedSource = [
  'compiler #precompile can utilize AST instance',
  'compiler #precompile can pass through an empty string',
];

const syncAssertion = [
  'builtin helpers #each each with an object and @key',
  'builtin helpers #log should call logger at default level',
  'builtin helpers #log should call logger at data level',
  'builtin helpers #log should output to info',
  'builtin helpers #log should log at data level',
  'builtin helpers #log should handle missing logger',
  'builtin helpers #log should handle string log levels',
  'builtin helpers #log should handle hash log levels',
  'builtin helpers #log should pass multiple log arguments',
  'builtin helpers #log should pass zero log arguments',
  // Covered for native mode in test/nativeAsyncSpecs.js.
  'security issues GHSA-2w6w-674q-4c4q, GHSA-xhpv-hc6g-r9c6, GHSA-3mfm-83xf-c92r, GHSA-8r5x-fm3f-whwj: untrusted AST inputs should reject AST objects passed via dynamic partial lookup',
  'security issues GHSA-2w6w-674q-4c4q, GHSA-xhpv-hc6g-r9c6, GHSA-3mfm-83xf-c92r, GHSA-8r5x-fm3f-whwj: untrusted AST inputs should not compile data objects passed via dynamic partial lookup',
  // The title ends with a space upstream.
  'security issues GH-1558: Prevent explicit call of helperMissing-helpers with the option "allowCallsToHelperMissing" set to true should not throw an exception when calling  "{{blockHelperMissing "abc" .}}" ',
];

const blockOutputAsString = [
  'data passing in data to a compiled function that expects data - data is passed to with block helpers where children use ..',
  'helpers nested block helpers',
  'helpers name conflicts helpers take precedence over same-named context properties$',
  'helpers name conflicts Scoped names take precedence over block helpers',
];

const helperRunsLater = [
  'builtin helpers #each each on iterable with lazy iterator renders while iterating instead of collecting all values first',
  'builtin helpers #each each on iterable with lazy iterator closes the iterator when the block throws',
  'builtin helpers #each each on iterable with lazy iterator rethrows the block error when closing the iterator fails',
  'builtin helpers #each each on iterable with lazy iterator rethrows the block error when reading the return method fails',
];

const stockPrecompiled = [
  'Regressions GH-1561: 4.3.x should still work with precompiled templates from 4.0.0 <= x < 4.3.0 should compile and execute templates',
  'Regressions GH-1561: 4.3.x should still work with precompiled templates from 4.0.0 <= x < 4.3.0 should call "helperMissing" if a helper is missing',
  'Regressions GH-1561: 4.3.x should still work with precompiled templates from 4.0.0 <= x < 4.3.0 should pass "options.lookupProperty" to "lookup"-helper, even with old templates',
];

const withReason = (titles, reason) => titles.map((title) => [title, reason]);

const sync = new Map([
  ...withReason(decorators, DECORATORS),
  ...withReason(generatedSource, GENERATED_SOURCE),
]);

const deferred = new Map([
  ...sync,
  ...withReason(syncAssertion, SYNC_ASSERTION),
  ...withReason(blockOutputAsString, BLOCK_OUTPUT_AS_STRING),
  ...withReason(helperRunsLater, HELPER_RUNS_LATER),
  ...withReason(stockPrecompiled, STOCK_PRECOMPILED),
]);

module.exports = { sync, deferred };
