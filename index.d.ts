import Handlebars = require('handlebars');

declare namespace hbs {
  type HandlebarsEnvironment = typeof Handlebars;

  /** Compiled Handlebars template, tagged with the file it came from when known. */
  type CompiledTemplate = Handlebars.TemplateDelegate & { __filename?: string };

  /** Values of the `asyncHelpers` option. */
  type AsyncHelpersMode = 'placeholders' | 'native';

  /**
   * Template compiled with `asyncHelpers: 'native'`: returns a string when nothing in
   * it is async, else a promise for the string.
   */
  type NativeTemplateDelegate<T = any> = (
    context: T,
    options?: NativeRuntimeOptions,
  ) => string | Promise<string>;

  /**
   * Options for rendering a template compiled with `asyncHelpers: 'native'`:
   * Handlebars' `RuntimeOptions`, whose per-render partials may also be native
   * templates. Like stock partials, they may also be template source.
   */
  type NativeRuntimeOptions = Omit<Handlebars.RuntimeOptions, 'partials'> & {
    partials?: { [name: string]: NativeTemplateDelegate | string };
  };

  /** The options for rendering a template of an instance in mode `M`. */
  type RuntimeOptionsFor<M extends AsyncHelpersMode> = M extends 'native'
    ? NativeRuntimeOptions
    : Handlebars.RuntimeOptions;

  /**
   * `SafeString` in native mode, which also takes block output, such as the result
   * of `options.fn()`: `new SafeString(options.fn(this))` is pending output while the
   * block is.
   */
  interface NativeSafeStringConstructor {
    new (str: BlockOutput): Handlebars.SafeString;
    readonly prototype: Handlebars.SafeString;
  }

  /** The `SafeString` constructor of an instance in mode `M`. */
  type SafeStringFor<M extends AsyncHelpersMode> = M extends 'native'
    ? NativeSafeStringConstructor
    : typeof Handlebars.SafeString;

  /** Native-mode compiled template, tagged with the file it came from when known. */
  type NativeCompiledTemplate = NativeTemplateDelegate & { __filename?: string };

  /** The compiled template type of an instance in mode `M`. */
  type CompiledTemplateFor<M extends AsyncHelpersMode> = M extends 'native'
    ? NativeCompiledTemplate
    : CompiledTemplate;

  /** The Handlebars environment of an instance in native mode. */
  type NativeHandlebarsEnvironment = Omit<
    HandlebarsEnvironment,
    'compile' | 'template' | 'registerPartial' | 'SafeString'
  > & {
    SafeString: NativeSafeStringConstructor;
    compile<T = any>(input: any, options?: CompileOptions): NativeTemplateDelegate<T>;
    template<T = any>(precompilation: TemplateSpecification): NativeTemplateDelegate<T>;
    /** Registers a partial: a template source string or a compiled template. */
    registerPartial(name: string, partial: string | NativeTemplateDelegate): void;
    registerPartial(spec: { [name: string]: string | NativeTemplateDelegate }): void;
  };

  /** The Handlebars environment type of an instance in mode `M`. */
  type HandlebarsEnvironmentFor<M extends AsyncHelpersMode> = M extends 'native'
    ? NativeHandlebarsEnvironment
    : HandlebarsEnvironment;

  /** Minimal shape of the `i18n` module used to register the `__` and `__n` helpers. */
  interface I18n {
    __(...args: any[]): string;
    __n(...args: any[]): string;
  }

  /** Options shared by both `asyncHelpers` modes. */
  interface BaseOptions<M extends AsyncHelpersMode = 'placeholders'> {
    /** Path to partial templates; one directory or several. */
    partialsDir?: string | string[];
    /** Absolute path to a directory that layouts must reside in. */
    restrictLayoutsTo?: string;
    /** Name of the block helper. Defaults to `block`. */
    blockHelperName?: string;
    /** Name of the content helper. Defaults to `contentFor`. */
    contentHelperName?: string;
    /** Absolute path to the default layout template. */
    defaultLayout?: string;
    /** Extension for templates and partials. Defaults to `.hbs`. */
    extname?: string;
    /** i18n object; registers the `__` and `__n` helpers. */
    i18n?: I18n;
    /** Path to layout templates. */
    layoutsDir?: string;
    /** Views directory used when not rendering through Express. */
    viewsDir?: string | string[];
    /** Options passed to every compiled template call. */
    templateOptions?: RuntimeOptionsFor<M>;
    /** Pretty-print rendered HTML with js-beautify. */
    beautify?: boolean;
    /**
     * Maximum nesting depth of async and promise helpers before a render fails
     * with an `ASYNC_HELPER_DEPTH_EXCEEDED` error. Catches partials that
     * include themselves inside an async helper. Defaults to `32`; `0` or
     * `Infinity` disables the cap.
     */
    maxAsyncDepth?: number;
    /** Override template compilation. */
    onCompile?: (exhbs: ExpressHbs<M>, source: string, filename?: string) => CompiledTemplateFor<M>;
  }

  /**
   * Options that depend on the instance's `asyncHelpers` mode, which is set by
   * `hbs.create({ asyncHelpers })`.
   */
  type ModeOptions<M extends AsyncHelpersMode> = [M] extends ['native']
    ? {
        /** Not supported with `asyncHelpers: 'native'`. */
        handlebars?: never;
      }
    : [M] extends ['placeholders']
      ? {
          /** Handlebars module to use instead of the bundled instance. */
          handlebars?: HandlebarsEnvironment;
        }
      : // The mode, when it is only known at runtime: either shape.
        ModeOptions<'native'> | ModeOptions<'placeholders'>;

  /** Options for `hbs.create()`. */
  interface CreateOptions<M extends AsyncHelpersMode = AsyncHelpersMode> {
    /**
     * How async helpers are rendered. Defaults to `'placeholders'`: async helpers render
     * placeholders that are replaced after the template has rendered, and
     * subexpressions and block conditions see the placeholder, not the value.
     *
     * `'native'` (beta): templates wait for the promise a `registerPromiseHelper`
     * helper returns, and for the result a `registerAsyncHelper` helper passes to its
     * callback, wherever the value is used, including subexpressions and block
     * conditions. A helper registered with `registerHelper` that returns a promise
     * fails the render. Templates return a
     * promise when anything in them is async, and so does block output, so block
     * helpers must combine it with `joinOutput`, and helpers that need it as a string
     * must be async and await it. Sets up the instance's own Handlebars environment for
     * good, so it can't be combined with the `handlebars` option of `express4()`.
     * Decorators other than inline partials are not supported.
     */
    asyncHelpers?: M;
  }

  /** Options for `express3()` / `express4()` on an instance in mode `M`. */
  type Options<M extends AsyncHelpersMode = 'placeholders'> = BaseOptions<M> & ModeOptions<M>;

  /** Locals passed to `res.render()` / the engine function. */
  interface RenderOptions {
    settings?: { views?: string | string[]; [key: string]: any };
    cache?: boolean;
    /**
     * Layout to render with, or a falsy value to render without any layout.
     *
     * Passing user-controlled data here can read arbitrary files unless
     * `restrictLayoutsTo` is set.
     */
    layout?: string | null | false | 0;
    [key: string]: any;
  }

  type RenderCallback = (err: any, html?: string) => void;

  /** Express-compatible view engine function. */
  interface Engine {
    (filename: string, options: RenderOptions, cb: RenderCallback): void;
    (filename: string, source: string | null, options: RenderOptions, cb: RenderCallback): void;
  }

  /**
   * A block as a helper receives it, `options.fn` or `options.inverse`, in native
   * mode: what it returns is block output, a promise when the block contains async
   * helpers.
   */
  type BlockDelegate = (context?: any, options?: NativeRuntimeOptions) => BlockOutput;

  /**
   * The options helpers receive in mode `M`: Handlebars' `HelperOptions`, plus `signal`
   * with `asyncHelpers: 'native'`. In native mode `fn` and `inverse` return block
   * output, which may be a promise; use `hbs.HelperOptions<'native'>` there.
   */
  type HelperOptions<M extends AsyncHelpersMode = 'placeholders'> = Omit<
    Handlebars.HelperOptions,
    'fn' | 'inverse'
  > & {
    fn: M extends 'placeholders' ? Handlebars.TemplateDelegate : BlockDelegate;
    inverse: M extends 'placeholders' ? Handlebars.TemplateDelegate : BlockDelegate;
    /**
     * With `asyncHelpers: 'native'`, for helpers registered with `registerPromiseHelper`
     * or `registerAsyncHelper`, an `AbortSignal` that aborts, with the error, when the
     * render fails. Pass it to work the helper starts, e.g.
     * `fetch(url, { signal: options.signal })`. `undefined` for other helpers and in
     * placeholders mode.
     */
    signal?: AbortSignal;
  };

  /**
   * The helper type `registerHelper` checks first in mode `M`: Handlebars' own in
   * placeholders mode, else the `(context, options)` form with options of mode `M`, so
   * that block output may be pending also when the mode is only known at runtime.
   */
  type HelperFor<M extends AsyncHelpersMode> = [M] extends ['placeholders']
    ? Handlebars.HelperDelegate
    : PromiseHelper<M>;

  type AsyncHelperCallback = (result: any) => void;

  type AsyncHelper = (this: any, context: any, cb: AsyncHelperCallback) => void;

  type AsyncHelperWithOptions<M extends AsyncHelpersMode = 'placeholders'> = (
    this: any,
    context: any,
    options: HelperOptions<M>,
    cb: AsyncHelperCallback,
  ) => void;

  /**
   * Promise helper. Handlebars passes `(...params, options)`; this type covers
   * the common one-param form so TypeScript can infer every parameter.
   */
  type PromiseHelper<M extends AsyncHelpersMode = 'placeholders'> = (
    this: any,
    context: any,
    options: HelperOptions<M>,
  ) => unknown;

  /**
   * Block output, such as the result of `options.fn()`. With
   * `asyncHelpers: 'native'`, block output that contains async helpers is pending
   * output: it has the methods of a promise and can be awaited, but is not a
   * `Promise` instance. Otherwise it is a string.
   */
  type BlockOutput = string | Promise<string>;

  /**
   * An express-hbs instance. `M` is its `asyncHelpers` mode:
   * `hbs.create({ asyncHelpers: 'native' })` returns an instance typed for native mode,
   * whose templates may return promises.
   */
  interface ExpressHbs<M extends AsyncHelpersMode = 'placeholders'> {
    handlebars: HandlebarsEnvironmentFor<M>;
    SafeString: SafeStringFor<M>;
    Utils: typeof Handlebars.Utils;

    express3(options?: Options<M>): Engine;
    express4(options?: Options<M>): Engine;

    /**
     * Register a sync helper. In native mode its `options` are typed as
     * `hbs.HelperOptions<'native'>` for the common `(context, options)` form, so block
     * output is typed as possibly pending. For other forms, annotate `options`. In
     * native mode it may return block output, or `joinOutput()` of it, but returning a
     * promise fails the render: register helpers that return promises
     * with `registerPromiseHelper` or `registerAsyncHelper`.
     */
    registerHelper(name: string, fn: HelperFor<M>): void;
    registerHelper(name: string, fn: Handlebars.HelperDelegate): void;
    registerHelper(helpers: Handlebars.HelperDeclareSpec): void;
    /**
     * Register a helper that delivers its result later via `cb(result)`. The
     * helper receives `options` only when it declares three parameters.
     *
     * TypeScript infers parameter types for the `(context, cb)` form. For the
     * `(context, options, cb)` form, add `satisfies hbs.AsyncHelperWithOptions`
     * to the function so its parameters are inferred.
     *
     * @example
     * hbs.registerAsyncHelper('readFile', function (filename, cb) {
     *   fs.readFile(filename, 'utf8', (err, content) => cb(content));
     * });
     *
     * hbs.registerAsyncHelper('lookup', function (context, options, cb) {
     *   cb(options.hash.fallback ?? context);
     * } satisfies hbs.AsyncHelperWithOptions);
     */
    registerAsyncHelper(name: string, fn: AsyncHelper): void;
    registerAsyncHelper(name: string, fn: AsyncHelperWithOptions<M>): void;
    /**
     * Register a helper whose return value, or the value its promise resolves
     * to, is rendered. A rejection or thrown error fails the render, and
     * `null`/`undefined` render as an empty string. It is called like a sync
     * helper, with the template params followed by `options`.
     *
     * With the default `asyncHelpers: 'placeholders'`, the result is only usable as
     * output: subexpressions and block conditions such as `{{#if (helper)}}` see a
     * placeholder string, not the resolved value. With `asyncHelpers: 'native'`
     * they see the resolved value, and the helper gets its own copy of `@data`.
     *
     * @example
     * hbs.registerPromiseHelper('readFile', async function (filename, options) {
     *   return new hbs.SafeString(await fs.promises.readFile(filename, 'utf8'));
     * });
     */
    registerPromiseHelper(name: string, fn: PromiseHelper<M>): void;
    registerPromiseHelper(name: string, fn: (this: any, ...args: any[]) => unknown): void;
    /**
     * Joins block output, such as the results of several `options.fn()` calls.
     * `null` and `undefined` parts render as an empty string. Use it in block helpers
     * instead of string concatenation.
     *
     * @example
     * hbs.registerHelper('repeat', function (this: any, n: number, options) {
     *   const parts = [];
     *   for (let i = 0; i < n; i++) parts.push(options.fn(this));
     *   return hbs.joinOutput(parts);
     * });
     */
    joinOutput(parts: readonly unknown[]): BlockOutput;
    registerPartial(name: string, source: string, filename?: string): void;
    compile(source: string, filename?: string): CompiledTemplateFor<M>;

    getTemplateOptions(): RuntimeOptionsFor<M>;
    updateTemplateOptions(templateOptions: RuntimeOptionsFor<M>): void;
    getLocalTemplateOptions(locals: object): RuntimeOptionsFor<M>;
    updateLocalTemplateOptions<T extends RuntimeOptionsFor<M> | undefined>(
      locals: object,
      localTemplateOptions: T,
    ): T;

    /**
     * Creates an isolated instance with its own cache and Handlebars environment.
     * `asyncHelpers` sets its mode, which can't be changed later.
     */
    create(options?: CreateOptions<'placeholders'>): ExpressHbs<'placeholders'>;
    create<N extends AsyncHelpersMode>(
      options: CreateOptions<N> & { asyncHelpers: N },
    ): ExpressHbs<N>;
    create(options?: CreateOptions): ExpressHbs<AsyncHelpersMode>;
  }
}

declare const hbs: hbs.ExpressHbs;

export = hbs;
