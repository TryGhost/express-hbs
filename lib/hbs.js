'use strict';

const fs = require('fs');
const path = require('path');
const readdirp = require('readdirp');
const handlebars = require('handlebars');
const resolver = require('./resolver');
const asyncCompiler = require('./async-compiler');
const _ = require('lodash');

/**
 * Regex pattern for layout directive. {{!< layout }}
 */
const layoutPattern = /{{!<\s+([A-Za-z0-9._\-/]+)\s*}}/;

/**
 * Default cap on how deeply async helpers may nest before a render fails.
 */
const DEFAULT_MAX_ASYNC_DEPTH = 32;

/**
 * Values of the `asyncHelpers` option.
 */
const ASYNC_HELPER_MODES = ['legacy', 'native'];

// Errors withFilename prefixed: the message it set and the message before.
const prefixedErrors = new WeakMap();

// A copy of `err` with another message: an error of the same class, with the same
// own properties (e.g. a status code) and stack. Private class fields aren't copied.
function copyError(err, message) {
  let copy;
  try {
    copy = Reflect.construct(Error, [message], err.constructor);
  } catch {
    // The constructor can't be used, e.g. it is not a function.
    copy = new Error(message);
  }
  for (const key of Reflect.ownKeys(err)) {
    if (key === 'message' || key === 'stack') continue;
    try {
      Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(err, key));
    } catch {
      // A property the copy can't take.
    }
  }
  if (typeof err.stack === 'string') {
    copy.stack = err.stack.replace(String(err.message), message);
  }
  return copy;
}

const NATIVE_ENVIRONMENT_ERROR =
  "A Handlebars environment set up for asyncHelpers: 'native' can only be used by" +
  ' the instance that created it, through instance.handlebars.';

function asyncDepthError(maxAsyncDepth, depth, filename) {
  const err = new Error(
    `Async helpers${filename ? ` in ${filename}` : ''} are nested more than ` +
      `${maxAsyncDepth} ${maxAsyncDepth === 1 ? 'level' : 'levels'} deep. ` +
      'This is usually caused by a partial that includes itself inside an' +
      ' async helper such as {{#get}}. Raise maxAsyncDepth if the nesting is intentional.',
  );
  err.code = 'ASYNC_HELPER_DEPTH_EXCEEDED';
  err.maxAsyncDepth = maxAsyncDepth;
  err.depth = depth;
  return err;
}

/**
 * Deepest directory that contains every file in `files`.
 */
function commonDir(files) {
  return files.map(path.dirname).reduce((common, dir) => {
    while (dir !== common && !dir.startsWith(common + path.sep)) {
      const parent = path.dirname(common);
      if (parent === common) break;
      common = parent;
    }
    return common;
  });
}

/**
 * Key for a layout stack in `ExpressHbs#cache`. Page templates are cached under their
 * plain filename, so layouts use their own namespace: a file can be both.
 */
function layoutCacheKey(file) {
  return `layout:${file}`;
}

function layoutCycleError(layouts) {
  const base = commonDir(layouts);
  const names = layouts.map((file) => path.relative(base, file).split(path.sep).join('/'));
  const err = new Error(`Recursive layout inheritance: ${names.join(' → ')}`);
  err.code = 'LAYOUT_CYCLE';
  err.layouts = layouts;
  return err;
}

/**
 * Finds the resolver cache an async or promise helper should register with.
 */
function getResolverCache(self, name, context, options) {
  const resolverCache =
    self.resolverCache ||
    _.get(context, 'data.root.resolverCache') ||
    _.get(options, 'data.root.resolverCache');
  if (!resolverCache) {
    throw new Error(`Could not find resolver cache in async helper ${name}.`);
  }
  return resolverCache;
}

class ExpressHbs {
  /**
   * Constructor
   */
  constructor(options) {
    if (options != null && typeof options !== 'object') {
      throw new TypeError(
        `create() takes an options object, e.g. { asyncHelpers: 'native' }, got ${String(options)}`,
      );
    }
    const asyncHelpers =
      options && options.asyncHelpers !== undefined ? options.asyncHelpers : 'legacy';
    if (!ASYNC_HELPER_MODES.includes(asyncHelpers)) {
      throw new TypeError(`asyncHelpers must be 'legacy' or 'native', got ${String(asyncHelpers)}`);
    }
    this.handlebars = handlebars.create();
    // Native mode sets up the instance's own environment for good, so templates it
    // compiles can return a promise. express4() can change the depth cap.
    this._nativeAsync = asyncHelpers === 'native';
    if (this._nativeAsync) {
      asyncCompiler.install(this.handlebars).maxAsyncDepth = DEFAULT_MAX_ASYNC_DEPTH;
    }
    this.SafeString = this.handlebars.SafeString;
    this.Utils = this.handlebars.Utils;
    this.beautify = null;
    this.beautifyrc = null;
    this.cwd = process.cwd();
  }

  /**
   * Defines content for a named block declared in layout.
   *
   * @example
   *
   * {{#contentFor "pageStylesheets"}}
   * <link rel="stylesheet" href='{{{URL "css/style.css"}}}' />
   * {{/contentFor}}
   */
  content(name, options, context) {
    const block = options.data.root.blockCache[name] || (options.data.root.blockCache[name] = []);
    const output = options.fn(context);
    block.push(output);
    // With asyncHelpers: 'native', wait for async block output here, so a failure in it
    // fails the render even if no layout uses the block.
    if (asyncCompiler.isThenable(output)) return asyncCompiler.mapOutput(output, () => '');
    return undefined;
  }

  /**
   * Returns the layout filepath given the template filename and layout used.
   * Backward compatible with specifying layouts in locals like 'layouts/foo',
   * but if you have specified a layoutsDir you can specify layouts in locals with just the layout name.
   *
   * @param {String} filename Path to template file.
   * @param {String} layout Layout path.
   */
  layoutPath(filename, layout) {
    let dirs;
    if (layout[0] === '.') {
      dirs = path.dirname(filename);
    } else if (this.layoutsDir) {
      dirs = this.layoutsDir;
    } else {
      dirs = this.viewsDir;
    }
    // When there are several directories, only the first one is used.
    const dirList = [].concat(dirs);
    return dirList.length > 0 ? path.resolve(dirList[0], layout) : undefined;
  }

  /**
   * Find the path of the declared layout in `str`, if any
   *
   * @param  {String} str The template string to parse
   * @param {String} filename Path to template
   * @returns {String|undefined} Returns the path to layout.
   */
  declaredLayoutFile(str, filename) {
    const matches = str.match(layoutPattern);
    if (matches) {
      let layout = matches[1];
      // behave like `require`, if '.' then relative, else look in
      // usual location (layoutsDir)
      if (this.layoutsDir && layout[0] !== '.') {
        layout = path.resolve(this.layoutsDir, layout);
      }
      return path.resolve(path.dirname(filename), layout);
    }
  }

  /**
   * Compiles a layout file.
   *
   * The function checks whether the layout file declares a parent layout.
   * If it does, the parent layout is loaded recursively and checked as well
   * for a parent layout, and so on, until the top layout is reached.
   * All layouts are then returned as a stack to the caller via the callback.
   *
   * @param {String}      layoutFile  The path to the layout file to compile
   * @param {Boolean}     useCache    Cache the compiled layout?
   * @param {Function}    cb          Callback called with layouts stack
   * @param {String[]}    [chain]     Internal: absolute paths of the files already
   *                                  visited in this layout chain, used to detect cycles
   */
  cacheLayout(layoutFile, useCache, cb, chain) {
    if (this.restrictLayoutsTo) {
      const relativePath = path.relative(this.restrictLayoutsTo, layoutFile);
      const outside =
        relativePath === '..' ||
        relativePath.startsWith('..' + path.sep) ||
        path.isAbsolute(relativePath);

      if (outside) {
        const err = new Error(
          `Cannot read ${layoutFile} it does not reside in ${this.restrictLayoutsTo}`,
        );
        return cb(err, null);
      }
    }

    // assume hbs extension
    if (path.extname(layoutFile) === '') layoutFile += this._options.extname;
    layoutFile = path.resolve(layoutFile);

    // A layout whose parent chain leads back to itself would recurse forever.
    chain = chain || [];
    const seenAt = chain.indexOf(layoutFile);
    if (seenAt !== -1) {
      return cb(layoutCycleError([...chain.slice(seenAt), layoutFile]), null);
    }
    chain = [...chain, layoutFile];

    const layoutTemplates = this.cache[layoutCacheKey(layoutFile)];
    if (layoutTemplates) return cb(null, layoutTemplates);

    fs.readFile(layoutFile, 'utf8', (err, str) => {
      if (err) return cb(err);

      //  File path of eventual declared parent layout
      const parentLayoutFile = this.declaredLayoutFile(str, layoutFile);

      // This function returns the current layout stack to the caller
      const returnLayouts = (parentLayouts) => {
        const layouts = [...parentLayouts, this.compile(str, layoutFile)];
        if (useCache) {
          this.cache[layoutCacheKey(layoutFile)] = layouts.slice(0);
        }
        cb(null, layouts);
      };

      if (parentLayoutFile) {
        // Recursively compile/cache parent layouts
        this.cacheLayout(
          parentLayoutFile,
          useCache,
          (err, parentLayouts) => {
            if (err) return cb(err);
            returnLayouts(parentLayouts);
          },
          chain,
        );
      } else {
        // No parent layout: return current layout with an empty stack
        returnLayouts([]);
      }
    });
  }

  /**
   * Cache partial templates found under directories configure in partialsDir.
   */
  cachePartials(cb) {
    if (!(this.partialsDir instanceof Array)) {
      this.partialsDir = [this.partialsDir];
    }

    // Use to iterate all folder in series
    let count = 0;

    const readNext = () => {
      readdirp(this.partialsDir[count], { fileFilter: `*${this._options.extname}` })
        .on('warn', (err) => {
          console.warn('Non-fatal error in express-hbs cachePartials.', err);
        })
        .on('error', (err) => {
          console.error('Fatal error in express-hbs cachePartials', err);
          return cb(err);
        })
        .on('data', (entry) => {
          if (!entry) return;
          const source = fs.readFileSync(entry.fullPath, 'utf8');
          let dirname = path.dirname(entry.path);
          dirname = dirname === '.' ? '' : `${dirname}/`;

          let name = dirname + path.basename(entry.basename, this._options.extname);
          // fix the path in windows
          name = name.split('\\').join('/');
          this.registerPartial(name, source, entry.fullPath);
        })
        .on('end', () => {
          count += 1;

          // If all directories aren't read, read the next directory
          if (count < this.partialsDir.length) {
            readNext();
          } else {
            this.isPartialCachingComplete = true;
            if (cb) cb(null, true);
          }
        });
    };

    readNext();
  }

  /**
   * Express 3.x template engine compliance.
   *
   * @param {Object} options = {
   *   handlebars: "override handlebars",
   *   defaultLayout: "path to default layout",
   *   partialsDir: "absolute path to partials (one path or an array of paths)",
   *   layoutsDir: "absolute path to the layouts",
   *   extname: "extension to use",
   *   contentHelperName: "contentFor",
   *   blockHelperName: "block",
   *   beautify: "{Boolean} whether to pretty print HTML",
   *   maxAsyncDepth: "{Number} max async helper nesting depth, 0 or Infinity to disable (default 32)",
   *   onCompile: function(self, source, filename) {
   *       return self.handlebars.compile(source);
   *   }
   * }
   */
  express3(options) {
    const self = this;

    // Set defaults
    if (!options) options = {};
    if (options.maxAsyncDepth === undefined) options.maxAsyncDepth = DEFAULT_MAX_ASYNC_DEPTH;
    if (
      options.maxAsyncDepth !== Infinity &&
      !(Number.isInteger(options.maxAsyncDepth) && options.maxAsyncDepth >= 0)
    ) {
      throw new TypeError(
        `maxAsyncDepth must be a non-negative integer or Infinity, got ${String(options.maxAsyncDepth)}`,
      );
    }

    if (options.asyncHelpers !== undefined) {
      throw new TypeError(
        'asyncHelpers is set when the instance is created, e.g.' +
          " hbs.create({ asyncHelpers: 'native' }), not in express3() or express4().",
      );
    }
    // Check the Handlebars environment before changing any state, so a configuration
    // that throws leaves this instance as it was.
    if (this._nativeAsync && options.handlebars) {
      throw new Error(
        "The handlebars option is not supported with asyncHelpers: 'native'." +
          " Native mode uses the instance's own Handlebars environment, instance.handlebars.",
      );
    }
    if (options.handlebars && asyncCompiler.isInstalled(options.handlebars)) {
      throw new Error(NATIVE_ENVIRONMENT_ERROR);
    }

    if (!options.extname) options.extname = '.hbs';
    if (!options.contentHelperName) options.contentHelperName = 'contentFor';
    if (!options.blockHelperName) options.blockHelperName = 'block';
    if (!options.templateOptions) options.templateOptions = {};
    if (options.handlebars) this.handlebars = options.handlebars;
    if (options.onCompile) this.onCompile = options.onCompile;

    this._options = options;
    if (this._options.handlebars) this.handlebars = this._options.handlebars;

    if (this._nativeAsync)
      asyncCompiler.install(this.handlebars).maxAsyncDepth = options.maxAsyncDepth;

    if (options.i18n) {
      const i18n = options.i18n;
      this.handlebars.registerHelper('__', (...args) => {
        const options = args.pop();
        return i18n.__.apply(options.data.root, args);
      });
      this.handlebars.registerHelper('__n', (...args) => {
        const options = args.pop();
        return i18n.__n.apply(options.data.root, args);
      });
    }

    // Regular functions: Handlebars calls helpers with the template context as `this`.
    this.handlebars.registerHelper(this._options.blockHelperName, function (name, options) {
      let val = options.data.root.blockCache[name];
      if (val === undefined && typeof options.fn === 'function') {
        val = options.fn(this);
      }
      if (Array.isArray(val)) {
        const parts = [];
        val.forEach((part, i) => {
          if (i) parts.push('\n');
          parts.push(part);
        });
        val = self.joinOutput(parts);
      }
      return val;
    });

    // Pass 'this' as context of helper function to don't lose context call of helpers.
    this.handlebars.registerHelper(this._options.contentHelperName, function (name, options) {
      return self.content(name, options, this);
    });

    // Absolute path to partials directory.
    this.partialsDir = this._options.partialsDir;

    // Absolute path to the layouts directory
    this.layoutsDir = this._options.layoutsDir;

    this.restrictLayoutsTo = this._options.restrictLayoutsTo;

    // express passes this through ___express func, gulp pass in an option
    this.viewsDir = null;
    this.viewsDirOpt = this._options.viewsDir;

    // Cache for templates, express 3.x doesn't do this for us
    this.cache = {};

    // Holds the default compiled layout if specified in options configuration.
    this.defaultLayoutTemplates = null;

    // Keep track of if partials have been cached already or not.
    this.isPartialCachingComplete = false;

    return this.___express.bind(this);
  }

  /**
   * Tries to load the default layout.
   *
   * @param {Boolean} useCache Whether to cache.
   */
  loadDefaultLayout(useCache, cb) {
    if (!this._options.defaultLayout) return cb();
    if (useCache && this.defaultLayoutTemplates) return cb(null, this.defaultLayoutTemplates);

    this.cacheLayout(this._options.defaultLayout, useCache, (err, templates) => {
      if (err) return cb(err);
      this.defaultLayoutTemplates = templates.slice(0);
      return cb(null, templates);
    });
  }

  /**
   * Expose useful methods.
   */
  registerHelper(name, fn) {
    this.handlebars.registerHelper(name, fn);
  }

  /**
   * Registers a partial.
   *
   * @param {String} name The name of the partial as used in a template.
   * @param {String} source String source of the partial.
   */
  registerPartial(name, source, filename) {
    this.handlebars.registerPartial(name, this.compile(source, filename));
  }

  /**
   * Compiles a string.
   *
   * @param {String} source The source to compile.
   * @param {String} filename The path used to embed into __filename for errors.
   */
  compile(source, filename) {
    // Handlebars has a bug with comment only partial causes errors. This must
    // be a string so the block below can add a space.
    if (typeof source !== 'string') {
      throw new Error('registerPartial must be a string for empty comment workaround');
    }
    if (source.length >= 2 && source.indexOf('}}') === source.length - 2) {
      source += ' ';
    }

    let compiled;
    if (this.onCompile) {
      compiled = this.onCompile(this, source, filename);
    } else {
      compiled = this.handlebars.compile(source);
    }

    if (filename) {
      if (Array.isArray(this.viewsDir) && this.viewsDir.length > 0) {
        compiled.__filename = path.relative(this.cwd, filename).replace(path.sep, '/');
      } else {
        compiled.__filename = path.relative(this.viewsDir || '', filename).replace(path.sep, '/');
      }
    }
    return compiled;
  }

  /**
   * Registers an asynchronous helper.
   *
   * @param {String} name The name of the partial as used in a template.
   * @param {String} fn The `function(options, cb)`
   */
  registerAsyncHelper(name, fn) {
    const exhbs = this;
    // Regular function: Handlebars calls helpers with the template context as `this`.
    this.handlebars.registerHelper(name, function (context, options) {
      // The mode is read per call: helpers are usually registered before express4().
      if (exhbs._nativeAsync) {
        return new Promise((resolve) => {
          if (options && fn.length > 2) {
            fn.call(this, context, options, resolve);
          } else {
            fn.call(this, context, resolve);
          }
        });
      }

      const resolverCache = getResolverCache(this, name, context, options);
      if (options && fn.length > 2) {
        const resolveFunc = (arr, cb) => fn.call(this, arr[0], arr[1], cb);
        return resolver.resolve(resolverCache, resolveFunc, [context, options]);
      }
      return resolver.resolve(resolverCache, fn.bind(this), context);
    });
  }

  /**
   * Registers a helper that returns its result, or a promise for it.
   *
   * Unlike `registerAsyncHelper`, the returned value is used as the output, so
   * `async` functions work directly. A rejection or thrown error fails the render.
   *
   * With `asyncHelpers: 'native'`, any helper may return a promise, so this behaves
   * like `registerHelper` except that a synchronous throw is reported like a rejection.
   *
   * @param {String} name The name of the helper as used in a template.
   * @param {Function} fn Called like a sync helper, `function(...params, options)`, and
   *   returns a value or a promise for one.
   */
  registerPromiseHelper(name, fn) {
    const exhbs = this;
    // Regular function: Handlebars calls helpers with the template context as `this`.
    this.handlebars.registerHelper(name, function (...args) {
      if (exhbs._nativeAsync) {
        try {
          return fn.apply(this, args);
        } catch (err) {
          return Promise.reject(err);
        }
      }

      const options = args[args.length - 1];
      const resolverCache = getResolverCache(this, name, args[0], options);
      return resolver.resolvePromise(resolverCache, () => fn.apply(this, args));
    });
  }

  /**
   * Joins block output, such as the results of several `options.fn()` calls, into one
   * output value. `null` and `undefined` parts render as an empty string.
   *
   * Block helpers that combine block output should use this rather than string
   * concatenation. With `asyncHelpers: 'native'`, block output that contains async
   * helpers is a promise, and so is the result when any part is one. Otherwise it is
   * a string.
   *
   * @param {Array} parts Block output, strings, or SafeStrings.
   * @returns {String|Promise<String>}
   */
  joinOutput(parts) {
    return asyncCompiler.joinOutput(parts);
  }

  /**
   * Applies `fn` to block output, such as an `options.fn()` result, and returns what it
   * returns.
   *
   * Block helpers that transform block output (trim it, wrap it, test whether it is
   * empty) should use this rather than calling string methods on it directly. With
   * `asyncHelpers: 'native'`, block output that contains async helpers is a promise;
   * `fn` is then called once it resolves, and the result is a promise.
   *
   * @param {String|Promise<String>} output Block output.
   * @param {Function} fn Called with the output as a string.
   */
  mapOutput(output, fn) {
    return asyncCompiler.mapOutput(output, fn);
  }

  getTemplateOptions() {
    return this._options.templateOptions;
  }

  updateTemplateOptions(templateOptions) {
    this._options.templateOptions = templateOptions;
  }

  getLocalTemplateOptions(locals) {
    return locals._templateOptions || {};
  }

  updateLocalTemplateOptions(locals, localTemplateOptions) {
    return (locals._templateOptions = localTemplateOptions);
  }

  /**
   * Creates a new instance of ExpressHbs.
   *
   * @param {Object} [options] {
   *   asyncHelpers: "'legacy' (default) or 'native' (beta): how async helpers are rendered"
   * }
   */
  create(options) {
    return new ExpressHbs(options);
  }

  /**
   * express 3.x, 4.x template engine compliance
   *
   * @param {String} filename Full path to template.
   * @param {Object} options Is the context or locals for templates. {
   *  {Object} settings - subset of Express settings, `settings.views` is
   *                      the views directory
   * }
   * @param {Function} cb The callback expecting the rendered template as a string.
   *
   * @example
   *
   * Example options from express
   *
   *      {
   *        settings: {
   *           'x-powered-by': true,
   *           env: 'production',
   *           views: '/home/coder/barc/code/express-hbs/example/views',
   *           'jsonp callback name': 'callback',
   *           'view cache': true,
   *           'view engine': 'hbs'
   *         },
   *         cache: true,
   *
   *         // the rest are app-defined locals
   *         title: 'My favorite veggies',
   *         layout: 'layout/veggie'
   *       }
   */
  ___express(filename, source, options, cb) {
    // support running as a gulp/grunt filter outside of express
    if (arguments.length === 3) {
      cb = options;
      options = source;
      source = null;
    }

    options.blockCache = {};
    options.resolverCache = {};

    this.viewsDir = (options.settings && options.settings.views) || this.viewsDirOpt;

    /**
     * Allow a layout to be declared as a handlebars comment to remain spec
     * compatible with handlebars.
     *
     * Valid directives
     *
     *  {{!< foo}}                      # foo.hbs in same directory as template
     *  {{!< ../layouts/default}}       # default.hbs in parent layout directory
     *  {{!< ../layouts/default.html}}  # default.html in parent layout directory
     */
    const parseLayout = (str, filename, cb) => {
      const layoutFile = this.declaredLayoutFile(str, filename);
      if (layoutFile) {
        // Seed the chain with the template itself so one that names itself as its
        // layout, directly or through its parents, is caught as a cycle.
        this.cacheLayout(layoutFile, options.cache, cb, [path.resolve(filename)]);
      } else {
        cb(null, null);
      }
    };

    // Prefixes an error from rendering `template` with its file name. The error keeps
    // its identity, e.g. its class and status code. Once prefixed, an error is not
    // changed again, since whoever it was reported to may still hold it: an error
    // thrown again from another file, e.g. one a helper caches and fails with on every
    // render, is reported as a copy with that file's name. An error whose message is
    // read-only (a DOMException such as an AbortSignal's reason, or a frozen error) is
    // left as it is. Callers use `if (err)`, so a falsy value is replaced with an Error.
    const withFilename = (template, err, what) => {
      if (!err) err = new Error(`${what} failed with ${String(err)}`);
      const prefix = `[${template.__filename}] `;
      if (typeof err === 'string') return err.startsWith(prefix) ? err : prefix + err;
      if (typeof err !== 'object' || !err.message) return err;
      const message = String(err.message);
      if (message.startsWith(prefix)) return err;
      const prefixed = prefixedErrors.get(err);
      // Prefixed here before, from another file, and not changed since.
      if (prefixed && prefixed.message === message) {
        return copyError(err, prefix + prefixed.original);
      }
      try {
        err.message = prefix + message;
        prefixedErrors.set(err, { message: err.message, original: message });
      } catch {
        // Read-only message.
      }
      return err;
    };

    /**
     * Renders `template` with given `locals` and calls `cb` with the
     * resulting HTML string.
     *
     * @param template
     * @param locals
     * @param cb
     */
    const renderTemplate = (template, locals, cb) => {
      let res;

      try {
        const localTemplateOptions = this.getLocalTemplateOptions(locals);
        const localsClone = _.extend({}, locals);
        this.updateLocalTemplateOptions(localsClone, undefined);
        res = template(
          localsClone,
          _.merge({}, this._options.templateOptions, localTemplateOptions),
        );
      } catch (err) {
        return cb(withFilename(template, err, 'Template render'), null);
      }
      // With asyncHelpers: 'native', output that contains async helpers is a promise.
      if (asyncCompiler.isThenable(res)) {
        // cb runs outside the promise chain, so an exception it throws surfaces as
        // usual instead of becoming an unhandled rejection.
        return res.then(
          (html) => {
            process.nextTick(cb, null, String(html));
          },
          (err) => {
            // The depth error names the file itself.
            err =
              err && err.code === asyncCompiler.DEPTH_CODE
                ? asyncDepthError(err.maxAsyncDepth, err.depth, filename)
                : withFilename(template, err, 'Async helper');
            process.nextTick(cb, err, null);
          },
        );
      }
      cb(null, res);
    };

    /**
     * Renders `template` with an optional set of nested `layoutTemplates` using
     * data in `locals`.
     */
    const render = (template, locals, layoutTemplates, cb) => {
      if (!layoutTemplates) layoutTemplates = [];

      // We'll render templates from bottom to top of the stack, each template
      // being passed the rendered string of the previous ones as `body`
      let i = layoutTemplates.length - 1;

      const stackRenderer = (err, htmlStr) => {
        if (err) return cb(err);

        if (i >= 0) {
          locals.body = htmlStr;
          renderTemplate(layoutTemplates[i--], locals, stackRenderer);
        } else {
          cb(null, htmlStr);
        }
      };

      // Start the rendering with the innermost page template
      renderTemplate(template, locals, stackRenderer);
    };

    /**
     * Lazy loads js-beautify, which should not be used in production env.
     */
    const loadBeautify = () => {
      if (!this.beautify) {
        this.beautify = require('js-beautify').html;
        const rc = path.join(process.cwd(), '.jsbeautifyrc');
        if (fs.existsSync(rc)) {
          this.beautifyrc = JSON.parse(fs.readFileSync(rc, 'utf8'));
        }
      }
    };

    /**
     * Gets the source and compiled template for filename either from the cache
     * or compiling it on the fly.
     */
    const getSourceTemplate = (cb) => {
      if (options.cache) {
        const info = this.cache[filename];
        if (info) {
          return cb(null, info.source, info.template);
        }
      }

      fs.readFile(filename, 'utf8', (err, source) => {
        if (err) return cb(err);

        const template = this.compile(source, filename);
        if (options.cache) {
          this.cache[filename] = { source, template };
        }
        return cb(null, source, template);
      });
    };

    /**
     * Compiles a file into a template and a layoutTemplate, then renders it above.
     */
    const compileFile = (locals, cb) => {
      getSourceTemplate((err, source, template) => {
        if (err) return cb(err);

        // Try to get the layout
        parseLayout(source, filename, (err, layoutTemplates) => {
          if (err) return cb(err);

          const renderIt = (layoutTemplates) => {
            if (this._options.beautify) {
              return render(template, locals, layoutTemplates, (err, html) => {
                if (err) return cb(err);
                loadBeautify();
                return cb(null, this.beautify(html, this.beautifyrc));
              });
            }
            return render(template, locals, layoutTemplates, cb);
          };

          // Determine which layout to use

          if (typeof options.layout !== 'undefined' && !options.layout) {
            // If options.layout is falsy, behave as if no layout should be used - suppress defaults
            renderIt(null);
          } else if (layoutTemplates) {
            // 1. Layout specified in template
            renderIt(layoutTemplates);
          } else if (typeof options.layout !== 'undefined' && options.layout) {
            // 2. Layout specified by options from render
            const layoutFile = this.layoutPath(filename, options.layout);
            this.cacheLayout(layoutFile, options.cache, (err, layoutTemplates) => {
              if (err) return cb(err);
              renderIt(layoutTemplates);
            });
          } else if (this.defaultLayoutTemplates) {
            // 3. Default layout specified when middleware was configured.
            renderIt(this.defaultLayoutTemplates);
          } else {
            // render without a template
            renderIt(null);
          }
        });
      });
    };

    const replaceValue = (values, text) => {
      if (typeof text === 'string') {
        for (const id of Object.keys(values)) {
          // Replace every occurrence: a sync helper can repeat one placeholder, and each
          // pass must resolve a whole level of nesting for the maxAsyncDepth count to hold.
          text = text.replaceAll(id, () => values[id]);
          text = text.replaceAll(this.Utils.escapeExpression(id), () =>
            this.Utils.escapeExpression(values[id]),
          );
        }
      }
      return text;
    };

    // Handles waiting for async helpers. Each pass resolves one level of nested async
    // helpers, so `depth` is the nesting depth reached so far.
    const handleAsync = (err, res, depth) => {
      if (err) return cb(err);
      depth = depth || 1;
      resolver.done(options.resolverCache, (err, values) => {
        if (err) return cb(err);
        for (const key of Object.keys(values)) {
          values[key] = replaceValue(values, values[key]);
        }
        const replaced = replaceValue(values, res);
        // Re-check against the live cache: nested async helpers may have registered new IDs
        // while resolving. Stop if a pass made no progress so unknown IDs can never loop forever.
        if (
          replaced !== res &&
          resolver.hasResolvers(replaced, options.resolverCache, this.Utils.escapeExpression)
        ) {
          const maxAsyncDepth = this._options.maxAsyncDepth;
          if (maxAsyncDepth && depth >= maxAsyncDepth) {
            // Helpers still in flight may settle later; closing the cache drops their
            // results and stops them from starting more async work.
            resolver.close(options.resolverCache);
            return cb(asyncDepthError(maxAsyncDepth, depth + 1, filename));
          }
          return handleAsync(null, replaced, depth + 1);
        }
        cb(null, replaced);
      });
    };

    // The native engine resolves async helpers while rendering; the legacy one replaces
    // their placeholders afterwards.
    const done = this._nativeAsync ? cb : handleAsync;

    // kick it off by loading default template (if any)
    this.loadDefaultLayout(options.cache, (err) => {
      if (err) return cb(err);

      // Force reloading of all partials if caching is not used. Inefficient but there
      // is no loading partial event.
      if (this.partialsDir && (!options.cache || !this.isPartialCachingComplete)) {
        return this.cachePartials((err) => {
          if (err) return cb(err);
          return compileFile(options, done);
        });
      }

      return compileFile(options, done);
    });
  }
}

/**
 * Express 4.x template engine compliance.
 *
 * @param {Object} options = {
 *   handlebars: "override handlebars",
 *   defaultLayout: "path to default layout",
 *   partialsDir: "absolute path to partials (one path or an array of paths)",
 *   layoutsDir: "absolute path to the layouts",
 *   extname: "extension to use",
 *   contentHelperName: "contentFor",
 *   blockHelperName: "block",
 *   beautify: "{Boolean} whether to pretty print HTML",
 *   maxAsyncDepth: "{Number} max async helper nesting depth, 0 or Infinity to disable (default 32)",
 * }
 */
ExpressHbs.prototype.express4 = ExpressHbs.prototype.express3;

module.exports = new ExpressHbs();
