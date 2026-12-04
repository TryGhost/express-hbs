# express-hbs

Express Handlebars template engine for Express apps, with nested layouts,
named content blocks, cached partials, i18n helpers, and asynchronous helpers.

`express-hbs` exposes Express-compatible view engine functions and a shared
Handlebars instance. It is used by apps that want Handlebars templates with
layout inheritance and block-style content regions while keeping the familiar
`app.engine()` integration.

## Requirements

- Node.js 22 or later
- the pinned pnpm version when working on this repository

## v2.0.0

Version 2 was a rewrite and cleanup, with no known breaking changes. Lots of bugs were fixed which may have subtly changed behaviour.

Full details: https://github.com/TryGhost/express-hbs/releases/tag/2.0.0

## v1.0.0 Breaking Changes

If you're upgrading from v0.8.4 to v1.0.0 there are some potentially breaking changes to be aware of:

1. Handlebars @v4.0.5 - please see the [handlebars v4.0 compatibility notes](https://github.com/wycats/handlebars.js/blob/master/release-notes.md#v400---september-1st-2015)
2. The file extension for partial files must now match the extension configured in `extname` - please see [the PR](https://github.com/TryGhost/express-hbs/pull/88)

## Usage

Register the engine with Express using `hbs.express4()`.

```js
var hbs = require('express-hbs');

// Use `.hbs` for extensions and find partials in `views/partials`.
app.engine('hbs', hbs.express4({
  partialsDir: __dirname + '/views/partials'
}));
app.set('view engine', 'hbs');
app.set('views', __dirname + '/views');
```

`hbs.express3()` is still available for legacy apps and accepts the same
options:

```js
app.engine('hbs', hbs.express3({
  partialsDir: __dirname + '/views/partials'
}));
```

Options for `express3()` and `express4()`:

```js
hbs.express4({
  partialsDir: "{String/Array} [Required] Path to partials templates, one or several directories",

  // OPTIONAL settings
  restrictLayoutsTo: "{String} Absolute path to a directory to restrict layout directive reading from",
  blockHelperName: "{String} Override 'block' helper name.",
  contentHelperName: "{String} Override 'contentFor' helper name.",
  defaultLayout: "{String} Absolute path to default layout template",
  extname: "{String} Extension for templates & partials, defaults to `.hbs`",
  handlebars: "{Module} Use external handlebars instead of express-hbs dependency",
  i18n: "{Object} i18n object",
  layoutsDir: "{String} Path to layout templates",
  templateOptions: "{Object} options to pass to template()",
  beautify: "{Boolean} whether to pretty print HTML, see github.com/einars/js-beautify .jsbeautifyrc",
  maxAsyncDepth: "{Number} Max nesting depth of async helpers, defaults to 32. 0 or Infinity disables the cap",

  // override the default compile
  onCompile: function(exhbs, source, filename) {
    var options;
    if (filename && filename.indexOf('partials') > -1) {
      options = {preventIndent: true};
    }
    return exhbs.handlebars.compile(source, options);
  }
});
```

## TypeScript

Type declarations ship with the package (`index.d.ts`), so no `@types` package
is needed:

```ts
import hbs = require('express-hbs');

app.engine('hbs', hbs.express4({ partialsDir: __dirname + '/views/partials' }));
```

Supporting types such as `hbs.Options` and `hbs.AsyncHelperCallback` are
available on the `hbs` namespace.

Async helpers come in two forms, `(context, cb)` and `(context, options, cb)`.
TypeScript infers parameter types for the first form only. For the second, add
`satisfies hbs.AsyncHelperWithOptions` so the parameters are inferred:

```ts
hbs.registerAsyncHelper('lookup', function (context, options, cb) {
  cb(options.hash.fallback ?? context);
} satisfies hbs.AsyncHelperWithOptions);
```

Promise helpers infer `context` and `options` without `satisfies`:

```ts
hbs.registerPromiseHelper('lookup', async (context, options) => options.hash.fallback ?? context);
```

An instance created with `hbs.create({ asyncHelpers: 'native' })` (see
[native async helpers](#native-async-helpers-beta)) is typed for native mode: its
compiled templates return `string | Promise<string>`:

```ts
const engine = hbs.create({ asyncHelpers: 'native' });
app.engine('hbs', engine.express4());
const html = await engine.compile('{{title}}')({ title: 'Hi' });
```

Other instances keep the existing types, for placeholders mode. If the mode is only known at runtime, the
instance is typed for both modes, `hbs.ExpressHbs<hbs.AsyncHelpersMode>`.

On a native instance, `registerHelper`, `registerAsyncHelper` and
`registerPromiseHelper` type `options` as `hbs.HelperOptions<'native'>` for the
common `(context, options)` form, which types `options.fn()` and `options.inverse()`
as block output that may be pending, and includes `options.signal`. For other forms,
annotate `options`:

```ts
engine.registerPromiseHelper('post', (id: string, options: hbs.HelperOptions<'native'>) =>
  db.posts.find(id, { signal: options.signal }),
);
```

## Syntax

To mark where a layout should insert page content:

    {{{body}}}

To declare a block placeholder in a layout:

    {{{block "pageScripts"}}}

To define block content in a page:

    {{#contentFor "pageScripts"}}
      CONTENT HERE
    {{/contentFor}}

## Layouts

There are three ways to use a layout, listed in precedence order:

1.  Declarative within a page. Use handlebars comment

        {{!< LAYOUT}}

    Layout file resolution:

        If path starts with '.'
            LAYOUT is relative to template
        Else If `layoutsDir` is set
            LAYOUT is relative to `layoutsDir`
        Else
            LAYOUT from path.resolve(dirname(template), LAYOUT)

2.  As an option to render

    ⚠️ Passing user-controlled data into the `layout` option can read arbitrary
    files unless `restrictLayoutsTo` confines layout resolution to a safe
    directory. Do not call `res.render('index', req.query)` or similar without
    setting `restrictLayoutsTo`.

    ```js
    res.render('veggies', {
      title: 'My favorite veggies',
      veggies: veggies,
      layout: 'layout/veggie'
    });
    ```

    This option also allows layout suppression, including the default layout and
    template-declared layouts, by passing a falsey JavaScript value:

    ```js
    res.render('veggies', {
      title: 'My favorite veggies',
      veggies: veggies,
      layout: null // render without using a layout template
    });
    ```

    Layout file resolution:

        If path starts with '.'
            layout is relative to template
        Else If `layoutsDir` is set
            layout is relative to `layoutsDir`
        Else
            layout from path.resolve(viewsDir, layout)

3.  Lastly, use `defaultLayout` if specified in hbs configuration options.

Layouts can be nested: just include a declarative layout tag within any layout
template to have its content included in the declared "parent" layout.  Be
aware that too much nesting can impact performances.

A layout chain that leads back to an absolute path already in it, such as a
layout that declares itself as its parent or a template that names itself as
its layout, fails the render with an error whose `code` is `LAYOUT_CYCLE`. Its
`layouts` property lists the absolute paths in the cycle, in order, and its
message reads like `Recursive layout inheritance: default.hbs → base.hbs →
default.hbs`. Layouts are compared by the absolute path they resolve to, so
spellings such as `{{!< default}}`, `{{!< ./default}}` and `{{!< default.hbs}}`
count as one file when they resolve to the same path.
With `layoutsDir` set, `default` and `./default` can name different files (see
layout file resolution above), and are then treated as different files.
Symlinks are not followed when comparing paths, so two different paths to the
same file through a symlink count as different files. A chain that repeats an
absolute path is still reported as `LAYOUT_CYCLE`, but one that reaches the
same file through a new path on every hop is not; that render fails with the
filesystem error (such as `ELOOP`) raised once the path holds too many links.
A template with no layout declaration that is itself the outermost layout of
the `layout` render option or of `defaultLayout` is not treated as a cycle,
since nothing loops: it is rendered as the page and again as the layout
around it.

## Helpers

### Synchronous helpers

```js
hbs.registerHelper('link', function(text, options) {
  var attrs = [];
  for(var prop in options.hash) {
    attrs.push(prop + '="' + options.hash[prop] + '"');
  }
  return new hbs.SafeString(
    "<a " + attrs.join(" ") + ">" + text + "</a>"
  );
});
```

in markup
```
{{{link 'barc.com' href='http://barc.com'}}}
```

### Asynchronous helpers

```js
hbs.registerAsyncHelper('readFile', function(filename, cb) {
  fs.readFile(path.join(viewsDir, filename), 'utf8', function(err, content) {
    cb(new hbs.SafeString(content));
  });
});
```

in markup
```
{{{readFile 'tos.txt'}}}
```

The value returned by an async helper is ignored; only `cb` delivers output.

### Async helper nesting depth

Async and promise helpers resolve one level of nesting at a time, so a partial
that includes itself inside an async block helper (for example
`{{#asyncHelper}}{{> card}}{{/asyncHelper}}` in `partials/card.hbs`) would
otherwise render forever. A render whose async helpers nest more than
`maxAsyncDepth` levels deep (default `32`) fails with an error whose `code` is
`ASYNC_HELPER_DEPTH_EXCEEDED` and that carries `maxAsyncDepth` and `depth`
properties. The number of async helpers on a page does not count towards the
cap, only how deeply they nest. An async block helper counts as a level whether it
renders its block before or after its own `await`.

```js
app.engine('hbs', hbs.express4({
  partialsDir: __dirname + '/views/partials',
  maxAsyncDepth: 64 // 0 or Infinity disables the cap
}));
```

### Promise helpers

`registerPromiseHelper` renders whatever the helper returns, waiting for it when
it is a promise, so `async` functions work directly. The helper is called like a
synchronous helper: template params first, then `options`.

```js
hbs.registerPromiseHelper('readFile', async function(filename, options) {
  var content = await fs.promises.readFile(path.join(viewsDir, filename), 'utf8');
  return new hbs.SafeString(content);
});
```

in markup
```
{{readFile 'tos.txt'}}
```

- A rejected promise or a thrown error fails the render and is passed to the
  render callback.
- `null` and `undefined` render as an empty string.
- Strings are escaped in `{{ }}` and not in `{{{ }}}`; return `hbs.SafeString`
  to skip escaping.
- With `asyncHelpers: 'placeholders'`, the default, the result is only available as output. Like
  async helpers, a promise helper returns a placeholder that is replaced after rendering, so subexpressions and
  block conditions such as `{{#if (enabled)}}` or `{{upper (readFile 'a')}}`
  see the placeholder string, not the resolved value. Do that work inside the
  helper instead, or use [native async helpers](#native-async-helpers-beta).

Use `registerAsyncHelper` for callback-style helpers. It does not wait for a
returned promise, because an `async function (context, cb)` that calls `cb`
later returns a promise that resolves to `undefined` first.

### Combining block output

Block helpers that combine the output of `options.fn()` should use
`hbs.joinOutput` instead of string concatenation. A helper that needs block
output as a string, e.g. to trim it or test whether it is empty, should be a
promise helper that awaits it:

```js
hbs.registerHelper('repeat', function (times, options) {
  var parts = [];
  for (var i = 0; i < times; i++) {
    parts.push(options.fn(this));
  }
  return hbs.joinOutput(parts); // instead of parts.join('') or +=
});

hbs.registerPromiseHelper('trimmed', async function (options) {
  return (await options.fn(this)).trim(); // instead of options.fn(this).trim()
});
```

`joinOutput(parts)` joins block output, strings, and `SafeString`s; `null` and
`undefined` render as an empty string. By default block output is always a
string, so it behaves exactly like the concatenation it replaces. With
[native async helpers](#native-async-helpers-beta), block output that contains
async helpers is pending, and `joinOutput` then returns pending output for the
joined result. Only block output is waited for: another promise passed to it is
converted to a string straight away. `joinOutput` works when destructured:
`const { joinOutput } = hbs;`.

Helpers that combine block output with `joinOutput` work the same with either
engine. Awaiting block output works in both modes too, but only native mode gives
the block's final text. In placeholders mode the block's async helpers are still
placeholders when it is awaited, and are filled in after the template has
rendered. So a helper can trim or wrap such output in either mode, but only one
that runs in native mode sees those helpers' values: a block whose only content is
an async helper that renders nothing isn't empty in placeholders mode.

### Choosing an async helper engine

express-hbs has two engines for async helpers, chosen per instance with
`hbs.create({ asyncHelpers })`. Placeholders mode stays the default and stays
supported, but it is frozen: it gets bug and security fixes, and new async helper
features go into native mode.

- **`'placeholders'`** (the default): an async helper renders a placeholder
  straight away, and once the template has rendered the placeholders are replaced
  with the helpers' results. Async values are only available as output.
- **`'native'`** (beta): templates wait for a helper's promise wherever its value
  is used, including subexpressions and block conditions. See
  [native async helpers](#native-async-helpers-beta).

Placeholders mode suits apps with few async helpers whose results are only
output. Pages with no async helpers render somewhat faster than in native mode,
decorators work, the `handlebars` option can supply another Handlebars build, and
block output is always a string, so existing block helpers keep working
unchanged.

Native mode suits templates that use async values in conditions,
subexpressions or nested async helpers, and pages with many async helpers: they
run concurrently, and there are no placeholders to replace afterwards, so
async-heavy pages render much faster and make less garbage. Block helpers combine
block output with `joinOutput`, and await it in promise helpers, which work in both
modes.

### Native async helpers (beta)

Create an instance with `hbs.create({ asyncHelpers: 'native' })` to have
templates wait for promises wherever a helper's value is used, instead of
rendering placeholders and replacing them afterwards. The mode is set when the
instance is created and can't be changed; the default instance and
`hbs.create()` use placeholders mode, and `express4()` rejects the `asyncHelpers`
option.

The native engine is in beta. It is off by default, and its behaviour may still
change before it leaves beta. Please report any problems you run into.

```js
var engine = hbs.create({ asyncHelpers: 'native' });

app.engine('hbs', engine.express4({
  partialsDir: __dirname + '/views/partials',
}));

engine.registerPromiseHelper('post', async function (id) {
  return db.posts.find(id);
});
```

```
{{#with (post 1)}}<h1>{{title}}</h1>{{/with}}
{{#if (post 2)}}...{{/if}}
```

What changes:

- Helpers that return promises are registered with `registerPromiseHelper`, or
  `registerAsyncHelper` for callback helpers, as in placeholders mode. Helpers
  registered with `registerHelper`, and the built-in ones, are sync helpers, called
  exactly as stock Handlebars calls them, with the `@data` frame itself. A sync
  helper may return block output that is pending, but if it returns a promise the
  render fails with an error that names the helper. To pass an async helper
  in a template's runtime options (`{ helpers }`), use the function registered
  with `registerPromiseHelper`, from `instance.handlebars.helpers`.
- Subexpressions, block conditions, hash values and partial contexts see the
  resolved value, so `{{#if (enabled)}}` and `{{upper (readFile 'a')}}` work.
- Async helpers run concurrently: a helper starts as soon as its arguments are
  ready, without waiting for the helpers before it.
- When a render fails, work in it that has not started yet does not start:
  helpers waiting for their arguments, blocks that async helpers render later,
  and partials waiting for their name or context. Async helpers get the render's
  `AbortSignal` as `options.signal`. It aborts, with the error as its `reason`,
  when the render fails, so a helper can cancel work it has started:

  ```js
  engine.registerPromiseHelper('post', async function (id, options) {
    return db.posts.find(id, { signal: options.signal });
  });
  ```

  A block helper that catches an error from its block, and renders something
  else, does not fail the render, so the signal is not aborted. Partials share
  the render's signal. A template a helper renders with `@data` is part of the
  render while the helper runs. An async helper's template is also part of it
  after the helper's `await`, if it passes its `options.data` (`{ data:
  options.data }`) and the render is still running. Any other template a helper
  renders, or one rendered with `@data` from a render that has finished, is a
  separate render with its own signal.
- A template with no async helpers renders synchronously; the compiled template
  returns a string. When something is async it returns a promise. This also
  applies to templates compiled with `hbs.handlebars.compile`.
- Partials wait for a promised name, context or hash value.
- A function partial (`hbs.handlebars.registerPartial(name, fn)`) must return its
  output: a string, or a template's output. One that returns a promise fails the
  render, since it would only get a copy of `@data` once it had returned, too late
  to keep it from seeing a loop's later items. Put async work in an async helper.
- Only values from helpers are waited for. A value in the template's context that
  has a `then` method, such as a promise, renders as it would with stock
  Handlebars. Resolve promises before rendering, or return them from a helper.
- `maxAsyncDepth` works as before: every async helper counts as a level, as in
  placeholders mode. An async helper past the cap fails the render without being
  called.
- A partial that includes itself overflows the stack, as with stock Handlebars.
  Native templates use more stack per nested partial, so this happens sooner:
  at a few hundred levels with Node's default stack size, against roughly twice
  that for stock Handlebars.
  When it includes itself through async helpers or a promised partial name or
  context, the stack never overflows, so the render fails once partials are nested
  more than 1024 levels deep, with an error whose `code` is
  `PARTIAL_DEPTH_EXCEEDED`.
- An async helper gets its own copy of the `@data` frame (and the frames it was
  created from, `options.data._parent`), taken when it is called, and its blocks
  render with that copy, before and after an `await`, unless the helper passes them
  a frame of its own. So an async helper and its blocks keep their item's `@index`,
  `@key` and `@first` after an `await`, also inside `each` and other helpers that
  reuse one frame for every item. What an async helper writes to `options.data`
  is seen by its blocks, but not by the rest of the template. Only plain objects
  are copied: `@data` the app passes in that is something else, such as a class
  instance with its own `root` (Handlebars wraps other `@data` in a plain frame),
  is shared as it is. Such a frame doesn't record the helper call either, so a
  template a helper renders with it after its `await` is a separate render.
- A layout starts rendering straight away, without waiting for the page's async
  helpers: the page's output is filled into `{{{body}}}` once it is ready, so the
  async helpers of the page and its layouts run concurrently. The layout sees what
  `{{#contentFor}}` set while the page rendered up to its async helpers; a
  `{{#contentFor}}` block inside an async helper's block is not seen by the
  layout, as in placeholders mode. `body` is pending output while the page is
  still rendering, so a helper that reads it should treat it as block output. The
  page and its layouts are one render: they share one `options.signal`, and when
  one of them fails, work still pending in the others stops.

What block helpers need to do differently:

- Block output that contains async helpers is pending output: a thenable, so it
  can be awaited and has `then`, `catch` and `finally`, but it is not a `Promise`
  (`instanceof Promise` is false). It is resolved once something waits for it,
  which keeps the cost of async helpers low. A block helper that
  returns `options.fn(this)` or `options.inverse(this)` unchanged needs no
  changes, and neither does one that wraps it: `new hbs.SafeString(options.fn(this))`.
- A block helper that builds a string from block output must use
  [`joinOutput`](#combining-block-output), or be a promise helper that awaits
  `options.fn()`. Concatenating pending output
  fails the render with an error that says so, and calling a string method on
  it fails the render with a `TypeError`. Neither happens when the block contains no async
  helpers, so test block helpers with an async helper inside their block.
- For the same reason, don't test block output directly: pending output is always
  truthy and never equal to a string, so `out ? a : b` or `out === ''` gives the
  wrong answer without an error. Await it in a promise helper.
- A block helper registered with `registerAsyncHelper` calls `options.fn()` in
  its own callback, outside the render. If that code throws, the exception is
  uncaught rather than failing the render. Prefer promise helpers for block
  helpers that render their block later.
- A sync helper (`registerHelper`) renders its blocks while it runs, as with
  stock Handlebars: nothing it does after returning is part of the render. A
  block helper that renders its blocks later, e.g. after an `await`, must be a
  promise helper, which gets its copy of `@data` before it runs (see above).

Limitations:

- Native mode uses the instance's own Handlebars environment, `instance.handlebars`,
  and sets it up for good. The `handlebars` option of `express4()` is not
  supported, and a native instance's environment can't be passed as the
  `handlebars` option of a placeholders instance. Use separate instances for each mode.
- Decorators other than inline partials (`{{#*inline}}`) are not supported; a
  template that uses one fails to compile.
- Native mode builds on internals of Handlebars' compiler, so it supports
  Handlebars 4.7.x only, and express-hbs depends on Handlebars `~4.7.10`.
- Templates must be compiled with native mode installed. A template precompiled by
  stock Handlebars renders `[object Promise]` where an async helper's value goes.
- Helpers are code you write, so native mode leaves their correctness to you:
  an async helper that shares state with other helpers, or keeps objects it was
  given and changes them after an `await`, can see or make changes in a different
  order than the template suggests. What templates can do is limited the same way
  whatever the helpers do: `maxAsyncDepth` and the partial depth limit hold, and
  every render keeps its own helpers, partials and signal.
- Async helpers run concurrently, so side effects can happen in a different order
  than in the template. For example, `{{#contentFor}}` blocks inside async block
  helpers are added in the order they render, not the order they appear in.


## i18n support

Express-hbs supports [i18n](https://github.com/mashpie/i18n-node)

```js
var i18n = require('i18n');

// minimal config
i18n.configure({
    locales: ['en', 'fr'],
    cookie: 'locale',
    directory: __dirname + "/locales"
});

app.engine('hbs', hbs.express3({
    // ... options from above
    i18n: i18n,  // registers __ and __n helpers
}));
app.set('view engine', 'hbs');
app.set('views', viewsDir);

// cookies are needed
app.use(express.cookieParser());

// init i18n module
app.use(i18n.init);
```

## Engine Instances

Create isolated engine instances with their own cache system and handlebars engine.

```js
var hbs = require('express-hbs');
var instance1 = hbs.create();
var instance2 = hbs.create();
```

## Template options

The main use case for template options is setting the Handlebars `data` object,
which creates global template variables accessible with an `@` prefix.

Template options can be passed when creating an engine instance, updated with
`updateTemplateOptions(templateOptions)`, or set for one request with
`updateLocalTemplateOptions(locals, templateOptions)` on `res.locals`.

Both of these methods have a companion method `getTemplateOptions()` and `getLocalTemplateOptions(locals)`, which should be used when extending or merging the current options.

## Example

in File `app.js`

```js
// http://expressjs.com/api.html#app.locals
app.locals({
    'PROD_MODE': 'production' === app.get('env')
});

```

File `views/layout/default.hbs`

```html
<html>
  <head>
    <title>{{title}}</title>
    <link type="text/css" rel="stylesheet" href="/css/style.css"/>
    {{{block "pageStyles"}}}
  </head>
  <body>
    {{{body}}}

    {{> scripts}}

    {{#if PROD_MODE}}
    {{{block 'googleAnalyticsScripts'}}}
    {{/if}}

  </body>
</html>
```


File `views/index.hbs`

```html
{{!< default}}

{{#contentFor 'pageStyles'}}
<style>
  .clicker {
    color: blue;
  };
</style>
{{/contentFor}}

<h1>{{title}}</h1>
<p class="clicker">Click me!</p>
```

To run example project

```sh
pnpm install
node example/app.js
```

The example server listens on <http://localhost:3000>.

## Testing

Install dependencies and run the test suite:

```sh
pnpm install
pnpm test
```

Useful maintainer commands:

```sh
pnpm lint          # oxlint plus oxfmt --check
pnpm lint:fix      # apply safe lint fixes and formatting
pnpm coverage      # mocha under nyc with enforced coverage thresholds
```


## Credits

Inspiration and code from [donpark/hbs](https://github.com/donpark/hbs)

Big thanks to all [CONTRIBUTORS](https://github.com/TryGhost/express-hbs/contributors)


## License

The MIT License (MIT)

Copyright (c) 2012-2026 Barc, Inc., Ghost Foundation - Released under the [MIT license](LICENSE).
