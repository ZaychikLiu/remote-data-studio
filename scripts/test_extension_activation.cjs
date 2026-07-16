const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");

test("activates and registers every Data Studio command", () => {
  const commands = [];
  const disposable = { dispose() {} };
  class EventEmitter {
    constructor() {
      this.listeners = new Set();
      this.event = (listener) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
      };
    }

    fire(value) {
      for (const listener of this.listeners) listener(value);
    }

    dispose() {
      this.listeners.clear();
    }
  }

  const vscode = {
    EventEmitter,
    commands: {
      registerCommand(command) {
        commands.push(command);
        return disposable;
      },
    },
    window: {
      createOutputChannel() {
        return { appendLine() {}, clear() {}, dispose() {}, show() {} };
      },
      registerCustomEditorProvider() {
        return disposable;
      },
    },
  };
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === "vscode") return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const extensionPath = require.resolve("../vscode/extension.cjs");
    delete require.cache[extensionPath];
    const extension = require(extensionPath);
    const context = { subscriptions: { push() {} } };
    extension.activate(context);
  } finally {
    Module._load = originalLoad;
  }

  assert.deepEqual(commands, [
    "remoteDataStudio.openVisualizer",
    "remoteDataStudio.probeActiveFile",
    "remoteDataStudio.checkEnvironment",
    "remoteDataStudio.setupEnvironment",
  ]);
});
