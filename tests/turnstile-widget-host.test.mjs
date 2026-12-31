import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWidgetHost, disposeWidgetHost} from '../src/lib/turnstile-widget-host.ts';

function fakeElement() {
  const el = {
    style: {},
    children: [],
    parent: null,
    ownerDocument: {createElement: () => fakeElement()},
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
    },
    remove() {
      if (el.parent) el.parent.children = el.parent.children.filter(c => c !== el);
      el.parent = null;
    },
  };
  return el;
}

/** 模擬正式 api.js：同一容器已有元件時，改變 theme 會丟例外。 */
function fakeTurnstile() {
  const widgets = new Map();
  let seq = 0;
  return {
    widgets,
    render(el, opts) {
      for (const w of widgets.values()) {
        if (w.el === el && w.theme !== opts.theme) {
          throw new Error('The parameters ... is/are not allowed be changed');
        }
      }
      const id = `w${++seq}`;
      widgets.set(id, {el, theme: opts.theme});
      return id;
    },
    remove(id) {
      if (!widgets.delete(id)) throw new Error('Nothing to remove');
    },
  };
}

const nextTick = () => new Promise(resolve => setTimeout(resolve, 5));

test('切換主題：舊元件尚未移除時，新元件仍可掛載，之後只留下新元件', async () => {
  const container = fakeElement();
  const turnstile = fakeTurnstile();

  const oldHost = createWidgetHost(container);
  const oldId = turnstile.render(oldHost, {theme: 'dark'});
  disposeWidgetHost(oldHost, oldId, () => turnstile);

  const newHost = createWidgetHost(container);
  const newId = turnstile.render(newHost, {theme: 'light'});
  await nextTick();

  assert.deepEqual([...turnstile.widgets.keys()], [newId]);
  assert.deepEqual(container.children, [newHost]);
});

test('掛載失敗沒有元件 ID，或移除時丟例外，都會清掉子容器', async () => {
  const container = fakeElement();
  const turnstile = fakeTurnstile();
  disposeWidgetHost(createWidgetHost(container), null, () => turnstile);
  disposeWidgetHost(createWidgetHost(container), 'gone', () => turnstile);
  disposeWidgetHost(createWidgetHost(container), 'gone', () => undefined);
  await nextTick();
  assert.equal(container.children.length, 0);
});
