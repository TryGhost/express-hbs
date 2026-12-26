import express = require('express');
import hbs = require('../../');
import Handlebars = require('handlebars');
// Named and default imports, as Ghost uses them (esModuleInterop).
import defaultHbs, { SafeString, create } from '../../';

const app = express();

// Engine plugs into Express.
app.engine(
  'hbs',
  hbs.express4({
    partialsDir: [__dirname + '/views/partials'],
    defaultLayout: __dirname + '/views/layout/default.hbs',
    restrictLayoutsTo: __dirname + '/views',
    templateOptions: { data: { site: 'test' } },
    maxAsyncDepth: 16,
    onCompile(exhbs, source) {
      return exhbs.handlebars.compile(source, { preventIndent: true });
    },
  }),
);
app.engine('html', hbs.express3());
hbs.create({ asyncHelpers: 'placeholders' }).express4();
// @ts-expect-error asyncHelpers must be 'placeholders' or 'native'
hbs.create({ asyncHelpers: true });
// @ts-expect-error asyncHelpers is set by create(), not express4()
hbs.create().express4({ asyncHelpers: 'placeholders' });

// Native mode: templates may return a promise.
const native = hbs.create({ asyncHelpers: 'native' });
native.express4({
  maxAsyncDepth: 0,
  onCompile(exhbs, source) {
    return exhbs.handlebars.compile(source, { preventIndent: true });
  },
});
native.express4();
// @ts-expect-error the handlebars option is not supported in native mode
native.express4({ handlebars: Handlebars.create() });
// @ts-expect-error asyncHelpers is set by create(), not express4()
native.express4({ asyncHelpers: 'native' });
const nativeTpl = native.compile('{{x}}', 'x.hbs');
const nativeOut: string | Promise<string> = nativeTpl({ x: 1 });
const nativeFile: string | undefined = nativeTpl.__filename;
// @ts-expect-error a native template may return a promise
const nativeString: string = nativeTpl({ x: 1 });
const envOut: string | Promise<string> = native.handlebars.compile('{{x}}')({ x: 1 });
// @ts-expect-error a native template may return a promise
native.handlebars.compile('{{x}}')({ x: 1 }).trim();
native.registerPromiseHelper('later', async (value: unknown) => value);
const nativeEngine: hbs.Engine = native.express4({ viewsDir: __dirname });
// A mode chosen at runtime gets both shapes.
const mode: hbs.AsyncHelpersMode = process.env.NATIVE ? 'native' : 'placeholders';
const either: hbs.ExpressHbs<hbs.AsyncHelpersMode> = hbs.create({ asyncHelpers: mode });
either.express4();
// @ts-expect-error a runtime mode may be native, whose templates may return a promise
const eitherString: string = either.compile('{{x}}')({});
const eitherOut: string | Promise<string> = either.compile('{{x}}')({});
// Native templates, compiled or as source, register as partials.
native.handlebars.registerPartial('p', native.handlebars.compile('Hi'));
native.handlebars.registerPartial({ q: '{{x}}', r: native.handlebars.compile('{{x}}') });
// @ts-expect-error a partial is a template or its source
native.handlebars.registerPartial('p', 1);
void [nativeOut, nativeFile, nativeString, envOut, nativeEngine, eitherOut, eitherString];

// Helpers.
hbs.registerHelper('link', function (text: string, options) {
  return new hbs.SafeString('<a href="' + options.hash.href + '">' + text + '</a>');
});
hbs.registerAsyncHelper('later', function (context, cb) {
  setImmediate(() => cb(context));
});
hbs.registerAsyncHelper(
  'withOptions',
  function (context: string, options: Handlebars.HelperOptions, cb: hbs.AsyncHelperCallback) {
    cb(options.hash.value ?? context);
  },
);
// Options form inferred via `satisfies`, as documented.
hbs.registerAsyncHelper('withOptionsSatisfies', function (context, options, cb) {
  cb(options.hash.value ?? context);
} satisfies hbs.AsyncHelperWithOptions);
const typedHelper: hbs.AsyncHelperWithOptions = async (_context, options, cb) => cb(options.data);
hbs.registerAsyncHelper('typedHelper', typedHelper);

// Promise helpers infer `context` and `options` from one signature.
hbs.registerPromiseHelper('fetchTitle', async function (context, options) {
  const fallback: string = options.hash.fallback;
  return new hbs.SafeString(String(context ?? fallback));
});
hbs.registerPromiseHelper('inferredOptions', async (_context, options) => {
  // @ts-expect-error options is inferred as HelperOptions, not any
  return options.notAnOption;
});
hbs.registerPromiseHelper('plainValue', (context) => context);
hbs.registerHelper('registeredWithSignal', (url: string, options: hbs.HelperOptions) => {
  const signal: AbortSignal | undefined = options.signal;
  return signal?.aborted ? '' : url;
});
hbs.registerPromiseHelper('withSignal', async (url: string, options) => {
  const signal: AbortSignal | undefined = options.signal;
  return signal?.aborted ? '' : url;
});
// Extra template params use the variadic overload.
hbs.registerPromiseHelper('join', async (a: string, b: string, options: Handlebars.HelperOptions) =>
  [a, b].join(options.hash.sep),
);
const typedPromiseHelper: hbs.PromiseHelper = async (_context, options) => options.data;
hbs.registerPromiseHelper('typedPromiseHelper', typedPromiseHelper);
// @ts-expect-error fn must be a function
hbs.registerPromiseHelper('notAFunction', 'nope');

// Block output helpers: results may be a promise, so callers must handle both.
hbs.registerHelper('repeat', function (this: any, n: number, options: Handlebars.HelperOptions) {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) parts.push(options.fn(this));
  return hbs.joinOutput(parts);
});
const joined: hbs.BlockOutput = hbs.joinOutput(['a', new hbs.SafeString('b'), null, undefined]);
// @ts-expect-error joinOutput may return a promise
const joinedString: string = hbs.joinOutput(['a']);
const { joinOutput } = create();
void [joined, joinedString, joinOutput];
// @ts-expect-error mapOutput was removed: await block output in an async helper instead
hbs.mapOutput(' x ', (html: string) => html.trim());

hbs.registerHelper({
  upper: (text: string) => text.toUpperCase(),
  lower: (text: string) => text.toLowerCase(),
});

// Template options.
hbs.updateTemplateOptions({ data: { foo: 1 } });
const opts = hbs.getTemplateOptions();
const merged = { ...opts, data: { ...opts.data, bar: 2 } };
app.use((_req, res, next) => {
  hbs.updateLocalTemplateOptions(res.locals, merged);
  hbs.getLocalTemplateOptions(res.locals);
  next();
});

// Instances and compile.
const instance = hbs.create();
const tpl = instance.compile('{{x}}', 'x.hbs');
const html: string = tpl({ x: 1 });
const file: string | undefined = tpl.__filename;
instance.registerPartial('p', '{{y}}');

// Non-Express rendering.
const engine = instance.express4({ viewsDir: __dirname });
engine(__dirname + '/a.hbs', { cache: false, layout: null }, (err, out) => {
  if (!err) void [out, html, file];
});

// @ts-expect-error extname must be a string
hbs.express4({ extname: 1 });

// Ghost-style usage.
new SafeString('<b>x</b>');
const themeEngine = create();
themeEngine.handlebars.logger.level = 0;
themeEngine.handlebars.createFrame({});
void themeEngine.handlebars.partials['name'];
defaultHbs.Utils.escapeExpression('<');

// Every falsy layout value suppresses layouts.
engine(__dirname + '/b.hbs', { layout: false }, () => {});
engine(__dirname + '/c.hbs', { layout: 0 }, () => {});
// @ts-expect-error layout must be a string or a falsy value
engine(__dirname + '/d.hbs', { layout: 1 }, () => {});

// Existing uses of the Options type keep working.
const placeholdersOptions: hbs.Options = { extname: '.hbs', handlebars: Handlebars.create() };
interface AppOptions extends hbs.Options {
  appName: string;
}
const appOptions: AppOptions = { appName: 'x' };
hbs.express4(appOptions);
const nativeOptions: hbs.Options<'native'> = { maxAsyncDepth: 8 };
const createOptions: hbs.CreateOptions = { asyncHelpers: mode };
hbs.create(createOptions);
native.express4(nativeOptions);
void placeholdersOptions;

// Block output is a string in placeholders mode, and may be a promise in native mode.
hbs.registerPromiseHelper('placeholdersTrim', (_context, options) => options.fn({}).trim());
// @ts-expect-error block output may be a promise in native mode
native.registerPromiseHelper('nativeTrim', (_context, options) => options.fn({}).trim());
native.registerPromiseHelper('nativeAwaited', async (_context, options) =>
  (await options.inverse({})).trim(),
);
native.registerAsyncHelper('nativeAsync', function (_context, options, cb) {
  const out: hbs.BlockOutput = options.fn({});
  cb(out);
} satisfies hbs.AsyncHelperWithOptions<'native'>);
either.registerPromiseHelper('eitherOutput', (_context, options) => {
  const out: hbs.BlockOutput = options.fn({});
  // @ts-expect-error block output may be a promise when the mode is only known at runtime
  const str: string = options.fn({});
  return [out, str];
});
const nativeHelperOptions = (options: hbs.HelperOptions<'native'>): hbs.BlockOutput =>
  options.fn({});
const placeholdersHelperOptions = (options: hbs.HelperOptions): string => options.fn({});
void [nativeHelperOptions, placeholdersHelperOptions];

// Native SafeString takes block output, also through the Handlebars environment.
native.registerPromiseHelper('safe', (_context, options) => new native.SafeString(options.fn({})));
native.registerPromiseHelper(
  'envSafe',
  (_context, options) => new native.handlebars.SafeString(options.fn({})),
);
const nativeSafe: Handlebars.SafeString = new native.SafeString('<b>x</b>');
void (nativeSafe instanceof native.SafeString);
// @ts-expect-error placeholders-mode SafeString takes a string
new hbs.SafeString(Promise.resolve('x'));
// @ts-expect-error SafeString takes block output or a string
new native.SafeString(1);
either.registerPromiseHelper('eitherSafe', (_context, options) => {
  // @ts-expect-error block output may be a promise when the mode is only known at runtime
  return new either.SafeString(options.fn({}));
});

// Native templates render with native templates as per-render partials.
const card = native.handlebars.compile('{{later}}');
native.handlebars.compile('{{> card}}')({}, { partials: { card } });
native.compile('{{> card}}')({}, { partials: { card, source: '{{x}}' } });
// @ts-expect-error a stock template can't render the pending output of native helpers
native.compile('{{> card}}')({}, { partials: { stock: Handlebars.compile('{{x}}') } });
native.updateTemplateOptions({ partials: { card } });
const nativeTemplateOptions: hbs.NativeRuntimeOptions = native.getTemplateOptions();
native.updateLocalTemplateOptions({}, { partials: { card } });
native.express4({ templateOptions: { partials: { card } } });
void nativeTemplateOptions;
// @ts-expect-error placeholders-mode partials must return strings
hbs.handlebars.compile('{{> card}}')({}, { partials: { card } });
// @ts-expect-error placeholders-mode template options take stock partials
hbs.updateTemplateOptions({ partials: { card } });
// @ts-expect-error a partial is a template or its source
native.handlebars.compile('{{> card}}')({}, { partials: { card: 1 } });

// Native registerHelper types options for the (context, options) form.
// @ts-expect-error block output may be a promise in native mode
native.registerHelper('nativeHelperTrim', (_context, options) => options.fn({}).trim());
native.registerHelper('nativeHelperJoined', (_context, options) =>
  native.joinOutput(['<b>', options.fn({}), '</b>']),
);
native.registerHelper('nativeHelperArgs', (a: string, b: string) => a + b);
native.registerHelper('nativeHelperSpread', (...args: unknown[]) => args.length);
hbs.registerHelper('placeholdersHelperTrim', (_context, options) => options.fn({}).trim());
either.registerHelper('eitherHelper', (_context, options) => options.fn({}));
// @ts-expect-error block output may be a promise when the mode is only known at runtime
either.registerHelper('eitherHelperTrim', (_context, options) => options.fn({}).trim());
