const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

function installMockDom() {
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    textContent: '',
    innerHTML: '',
    style: {},
    classList: {
      classes: new Set(),
      add(...c) { c.forEach((x) => this.classes.add(x)); },
      remove(...c) { c.forEach((x) => this.classes.delete(x)); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.classes.has(c)) this.classes.delete(c);
          else this.classes.add(c);
        } else if (force) {
          this.classes.add(c);
        } else {
          this.classes.delete(c);
        }
      },
      contains(c) { return this.classes.has(c); }
    },
    appendChild() {}
  });

  global.document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    createElement(tag) {
      return makeEl(tag);
    },
    querySelectorAll() {
      return [];
    }
  };
  global.window = { speechSynthesis: null };
}

test('handleDrillKeydown ignores rapid keystrokes during 420ms transition window', async () => {
  installMockDom();
  const stateMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'state.js')).href);
  const engineMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'drill-engine.js')).href);

  stateMod.state.profile = { settings: { autoSpeak: false, speechRate: 0.95 } };
  engineMod.openDrillSession({
    title: 'Test Drill',
    contextText: '',
    sentences: [
      { en: 'Hi', tw: '嗨' },
      { en: 'Go', tw: '走' }
    ]
  });

  const press = (key) =>
    engineMod.handleDrillKeydown({
      key,
      isComposing: false,
      keyCode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault() {}
    });

  // Complete first sentence ("Hi")
  press('H');
  press('i');
  assert.equal(stateMod.state.drill.transitioning, true);
  assert.equal(stateMod.state.drill.index, 0);

  // Rapidly mash keys during the 420ms transition window — must NOT mutate input or double-advance!
  press('G');
  press('o');
  press('x');
  assert.equal(stateMod.state.drill.index, 0);
  assert.equal(stateMod.state.drill.input, 'Hi');
  assert.equal(stateMod.state.drill.totalMistakes, 0);

  // Wait for transition to complete
  await new Promise((r) => setTimeout(r, 480));
  assert.equal(stateMod.state.drill.index, 1);
  assert.equal(stateMod.state.drill.transitioning, false);
  assert.equal(stateMod.state.drill.input, '');

  // Clean up
  engineMod.closeDrillSession();
});
