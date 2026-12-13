import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function browserTimerFixture() {
  const source = readFileSync(new URL('../lib/auth/google-connect-window.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  const context = vm.createContext({ exports, module: { exports } });
  vm.runInContext(`
    globalThis.elapsed = 0;
    globalThis.removed = 0;
    globalThis.cleared = 0;
    globalThis.setTimeout = function(callback, delay) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      globalThis.scheduled = callback;
      globalThis.delay = delay;
      return 17;
    };
    globalThis.clearTimeout = function(id) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      if (id !== 17) throw new Error('Unexpected timer');
      globalThis.cleared++;
    };
  ` + compiled + `
    globalThis.guard = exports.createGoogleConnectWindow(600000, () => removed++,
      exports.googleConnectBrowserClock(() => elapsed, () => elapsed));
  `, context);
  return context;
}

test('browser timer receiver supports start and exact expiry without Illegal invocation', () => {
  const context = browserTimerFixture();
  assert.equal(context.delay, 600000);
  assert.equal(context.guard.check(), true);
  vm.runInContext('elapsed = 600000; scheduled();', context);
  assert.equal(context.guard.check(), false);
  assert.equal(context.removed, 1);
  assert.equal(context.cleared, 1);
});

test('browser timer receiver supports stale-window disposal without removing a replacement', () => {
  const context = browserTimerFixture();
  context.guard.dispose();
  assert.equal(context.cleared, 1);
  vm.runInContext('elapsed = 600000; scheduled();', context);
  assert.equal(context.removed, 0);
});
