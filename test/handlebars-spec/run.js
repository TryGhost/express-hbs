'use strict';

// Runs Handlebars' own spec suite against asyncHelpers: 'native', once with helpers as
// they are and once with every helper delayed (see env.js). Failures are compared with
// expected.js: a failure not listed there fails the run, and so does a listed test that
// now passes, so the list stays accurate.
//
//   pnpm test:handlebars-spec            both modes
//   pnpm test:handlebars-spec deferred   one mode
//
// The spec files are not in the handlebars npm package. They are read from a checkout
// of the Handlebars repository at HANDLEBARS_SPEC_REF in .handlebars-spec/ (or
// $HANDLEBARS_SPEC_DIR), which is cloned when it is missing. CI checks it out instead.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const HANDLEBARS_SPEC_REPO = 'https://github.com/handlebars-lang/handlebars.js.git';
const HANDLEBARS_SPEC_TAG = 'v4.7.10';
const HANDLEBARS_SPEC_REF = '45ce15255e0f430ac6d19742b18e316b7539264e';

const MODES = ['sync', 'deferred'];

const PROTO_ACCESS_WARNING = [
  'Handlebars: Access has been denied to resolve the property',
  'You can add a runtime option to disable the check or this warning',
  'See https://handlebarsjs.com/api-reference/runtime-options.html',
];

// spec.js (the Mustache spec) needs a git submodule. The others test the parser,
// tokenizer, AST, precompiler CLI, source maps and browser builds, which native mode
// does not change.
const SPEC_FILES = [
  'basic',
  'blocks',
  'builtins',
  'compiler',
  'data',
  'helpers',
  'partials',
  'regressions',
  'runtime',
  'security',
  'strict',
  'string-params',
  'subexpressions',
  'track-ids',
  'utils',
  'whitespace-control',
];

const specRoot = path.resolve(
  process.env.HANDLEBARS_SPEC_DIR || path.join(__dirname, '../../.handlebars-spec'),
);

function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed:\n${result.stderr}`);
  return result.stdout.trim();
}

function ensureSpecs() {
  if (!fs.existsSync(path.join(specRoot, 'spec'))) {
    console.log(`Cloning Handlebars ${HANDLEBARS_SPEC_TAG} into ${specRoot}`);
    git(
      'clone',
      '--quiet',
      '--depth',
      '1',
      '--branch',
      HANDLEBARS_SPEC_TAG,
      HANDLEBARS_SPEC_REPO,
      specRoot,
    );
  }
  const head = git('-C', specRoot, 'rev-parse', 'HEAD');
  if (head !== HANDLEBARS_SPEC_REF) {
    throw new Error(
      `${specRoot} is at ${head}, not Handlebars ${HANDLEBARS_SPEC_TAG} (${HANDLEBARS_SPEC_REF}).` +
        ' Remove it to clone the right version.',
    );
  }
}

function runMode(mode) {
  const { Mocha } = require('mocha');
  const { setup } = require('./env');
  const expected = require('./expected')[mode];
  const { wrapTest } = setup(path.join(specRoot, 'spec'), mode);

  const failed = new Map();
  let passed = 0;
  class Reporter {
    constructor(runner) {
      runner.on('pass', () => passed++);
      runner.on('fail', (test, err) => failed.set(test.fullTitle(), err));
    }
  }

  const mocha = new Mocha({ reporter: Reporter, timeout: 5000 });
  mocha.suite.on('pre-require', (context) => {
    const wrap = (it) =>
      Object.assign((title, fn) => it(title, wrapTest(fn)), {
        only: (title, fn) => it.only(title, wrapTest(fn)),
        skip: it.skip,
      });
    context.it = wrap(context.it);
  });
  for (const file of SPEC_FILES) mocha.addFile(path.join(specRoot, 'spec', `${file}.js`));

  mocha.run(() => {
    const unexpected = [...failed].filter(([title]) => !expected.has(title));
    const nowPassing = [...expected.keys()].filter((title) => !failed.has(title));
    console.log(
      `${mode}: ${passed} passing, ${failed.size} failing ` +
        `(${failed.size - unexpected.length} expected, ${unexpected.length} unexpected)`,
    );
    for (const [title, err] of unexpected) {
      console.log(
        `\n  Unexpected failure: ${title}\n    ${String(err && err.stack)
          .split('\n')
          .slice(0, 6)
          .join('\n    ')}`,
      );
    }
    for (const title of nowPassing) {
      console.log(`\n  Listed in expected.js but passes, remove it: ${title}`);
    }
    process.exitCode = unexpected.length || nowPassing.length ? 1 : 0;
  });
}

const mode = process.argv[2];
if (mode && !MODES.includes(mode)) {
  console.error(`Unknown mode ${mode}; use ${MODES.join(' or ')}.`);
  process.exitCode = 1;
} else if (process.env.HANDLEBARS_SPEC_CHILD) {
  runMode(mode);
} else {
  ensureSpecs();
  // A process per mode: the spec files and env.js set globals.
  let failures = 0;
  for (const m of mode ? [mode] : MODES) {
    const result = spawnSync(process.execPath, [__filename, m], {
      encoding: 'utf8',
      env: { ...process.env, HANDLEBARS_SPEC_CHILD: '1' },
    });
    // Leave out the prototype access warnings that the security specs trigger on purpose.
    const output = `${result.stdout}${result.stderr}`
      .split('\n')
      .filter((line) => !PROTO_ACCESS_WARNING.some((prefix) => line.startsWith(prefix)))
      .join('\n');
    process.stdout.write(output);
    if (result.status !== 0) failures++;
  }
  process.exitCode = failures ? 1 : 0;
}
