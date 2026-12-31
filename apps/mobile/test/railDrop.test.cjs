const assert = require('node:assert/strict');
const test = require('node:test');
const { applyRailDrop, railDropAt } = require('../src/app/railDrop.ts');

const server = port => ({ host: 'srv.test', port });
const node = port => ({ type: 'server', ...server(port) });
const folder = (id, collapsed, ...ports) => ({ type: 'folder', id, name: '', collapsed, children: ports.map(node) });
const shape = layout => layout.map(entry => entry.type === 'server' ? entry.port : entry.children.map(child => child.port));

/** Items 40 tall, one every 50, as the rail draws them: an open folder's servers follow it. */
function draw(layout) {
  const slots = [];
  const add = (item, folderId, index) => slots.push({ item, folderId, index, top: slots.length * 50, height: 40 });
  layout.forEach((entry, index) => {
    if (entry.type === 'server') return add({ server: server(entry.port) }, null, index);
    add({ folderId: entry.id }, null, index);
    if (!entry.collapsed) entry.children.forEach((child, at) => add({ server: server(child.port) }, entry.id, at));
  });
  return slots;
}

function drop(layout, dragged, y) {
  const target = railDropAt(layout, draw(layout), dragged, y);
  return target && shape(applyRailDrop(layout, dragged, target));
}

test('a server goes beside an item at its edges and with it at its middle', () => {
  const layout = [node(1), node(2), node(3)];
  assert.deepEqual(drop(layout, { server: server(3) }, 2), [3, 1, 2]);
  assert.deepEqual(drop(layout, { server: server(1) }, 88), [2, 1, 3]);
  assert.deepEqual(drop(layout, { server: server(3) }, 20), [[1, 3], 2]);
  assert.equal(drop(layout, { server: server(2) }, 70), null, 'over itself');
  assert.deepEqual(drop(layout, { server: server(1) }, 900), [2, 3, 1]);
});

test('a server joins, moves inside and leaves a folder', () => {
  const layout = [folder('a', false, 1, 2, 3), node(4)];
  assert.deepEqual(drop(layout, { server: server(4) }, 20), [[1, 2, 3, 4]]);
  assert.deepEqual(drop(layout, { server: server(4) }, 38), [[4, 1, 2, 3]], 'below an open folder is its first place');
  assert.deepEqual(drop(layout, { server: server(3) }, 52), [[3, 1, 2], 4]);
  assert.deepEqual(drop(layout, { server: server(1) }, 2), [1, [2, 3], 4]);
  assert.equal(drop(layout, { server: server(1) }, 20), null, 'its own folder');
  assert.deepEqual(drop([folder('a', true, 1, 2), node(4), node(5)], { server: server(5) }, 38), [[1, 2], 5, 4]);
});

test('a folder only lands on the rail itself', () => {
  const layout = [folder('a', false, 1, 2), node(3), folder('b', false, 4, 5)];
  assert.deepEqual(drop(layout, { folderId: 'b' }, 70), [[1, 2], [4, 5], 3], 'over another folder, after it');
  assert.deepEqual(drop(layout, { folderId: 'a' }, 185), [3, [1, 2], [4, 5]]);
  assert.equal(drop(layout, { folderId: 'a' }, 70), null, 'over its own servers');
});
