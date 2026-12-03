'use strict';

// The JavaScriptCompiler subclass that emits native-mode template code. Compiled code
// reaches the runtime (./runtime.js) through `container.__asyncRuntime`.

function runtimeReference(compiler, name) {
  return compiler.aliasable(`container.__asyncRuntime.${name}`);
}

// Runs `emit` with compiler.source.functionCall rerouted by `reroute(fn, type, params)`,
// which returns the call to emit instead, or undefined to keep the original call.
function withRerouted(compiler, reroute, emit) {
  const source = compiler.source;
  const functionCall = source.functionCall;
  // Regular function: functionCall is a method of `source`.
  source.functionCall = function (...args) {
    return functionCall.apply(this, reroute(...args) || args);
  };
  try {
    return emit();
  } finally {
    source.functionCall = functionCall;
  }
}

/**
 * Subclass of Handlebars' JavaScriptCompiler that emits the code described at the top
 * of lib/async-compiler.js. Extends `Base`, the environment's compiler, so a custom one is kept.
 */
function createAsyncCompiler(Base) {
  // Helper-invoking opcodes emit `fn.call(context, ...)`. Reroute those through
  // runtime.call. Relies on these opcodes using this.source.functionCall(fn, 'call', ...).
  const rerouteHelperCalls = (compiler) => (fn, type, params) =>
    type === 'call'
      ? [runtimeReference(compiler, 'call'), '', ['container', fn, ...params]]
      : undefined;

  class AsyncCompiler extends Base {
    // Child programs (options.fn / options.inverse) use this compiler too.
    get compiler() {
      return AsyncCompiler;
    }

    // Decorators can change a template's output, which may be pending. Only inline
    // partials, which leave it unchanged, are supported.
    registerDecorator(paramSize, name) {
      if (name !== 'inline') {
        throw new Error(
          `Decorators other than inline partials are not supported with` +
            ` asyncHelpers: 'native', found "${name}".`,
        );
      }
      return super.registerDecorator(paramSize, name);
    }

    // The depth caps are carried in the data frame, so templates always get one,
    // even when compiled with `data: false`.
    compile(environment, options, ...rest) {
      return super.compile(environment, { ...options, data: true }, ...rest);
    }

    invokeHelper(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeHelper(...args));
    }

    invokeKnownHelper(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeKnownHelper(...args));
    }

    invokeAmbiguous(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.invokeAmbiguous(...args));
    }

    blockValue(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.blockValue(...args));
    }

    ambiguousBlockValue(...args) {
      return withRerouted(this, rerouteHelperCalls(this), () => super.ambiguousBlockValue(...args));
    }

    // Reroutes `container.invokePartial(...)` through runtime.partial, which handles
    // the indentation itself.
    invokePartial(isDynamic, name, indent) {
      const quotedIndent = indent ? this.quotedString(indent) : '""';
      const partial = runtimeReference(this, 'partial');
      return withRerouted(
        this,
        (fn, type, params) =>
          fn === 'container.invokePartial'
            ? [partial, '', ['container', ...params, quotedIndent]]
            : undefined,
        () => super.invokePartial(isDynamic, name, undefined),
      );
    }

    // Output is appended to a string buffer. Pending output switches the program to parts.
    append() {
      this.useRegister('value');
      this.useRegister('parts');
      this.pushSource([
        'if ((value = ',
        this.popStack(),
        ') != null) { if (typeof value.then === "function" && value instanceof ',
        runtimeReference(this, 'PendingOutput'),
        ') { parts = ',
        runtimeReference(this, 'defer'),
        '(parts, buffer, value); buffer = ""; } else { buffer += value; } }',
      ]);
    }

    appendEscaped() {
      this.useRegister('value');
      this.useRegister('parts');
      this.pushSource([
        'value = ',
        this.popStack(),
        '; if (value != null && typeof value.then === "function" && value instanceof ',
        runtimeReference(this, 'PendingOutput'),
        ') { parts = ',
        runtimeReference(this, 'defer'),
        '(parts, buffer, ',
        runtimeReference(this, 'escape'),
        '(value)); buffer = ""; } else { buffer += ',
        this.aliasable('container.escapeExpression'),
        '(value); }',
      ]);
    }

    // With append/appendEscaped overridden, this is only used for static template text.
    appendToBuffer(source, location) {
      if (!Array.isArray(source)) source = [source];
      return ['buffer += ', this.source.wrap(source, location), ';'];
    }

    // Replaces Handlebars' buffer merging: every program returns its buffer, or the
    // joined parts once something was pending.
    mergeSource(varDeclarations) {
      if (!this.registers.parts) varDeclarations += ', parts';
      varDeclarations += ', buffer = ""';
      this.source.push('return parts ? container.__asyncRuntime.finish(parts, buffer) : buffer;');
      this.source.prepend(`var ${varDeclarations.substring(2)};\n`);
      return this.source.merge();
    }
  }

  return AsyncCompiler;
}

module.exports = { createAsyncCompiler };
