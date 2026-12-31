import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dissolveRailFolder, groupRailServers, moveRailServer, orderByRail, parseRailLayout, railSteps, replaceRailServer, stepRailItem,
  syncRailLayout, type RailNode,
} from '../src';

const at = (port: number) => ({ host: 'srv.test', port });
const shape = (layout: readonly RailNode[]) =>
  layout.map(node => node.type === 'server' ? node.port : node.children.map(child => child.port));
const folder = (id: string, ...ports: number[]) =>
  ({ type: 'folder', id, name: '', collapsed: false, children: ports.map(port => ({ type: 'server', ...at(port) })) });

test('a stored rail keeps what is valid and follows the saved servers', () => {
  const stored = parseRailLayout([
    null, 'x', { type: 'server', host: 'srv.test' }, { type: 'server', ...at(1) },
    { ...folder('a', 2, 9), color: '#ABCDEF' }, { ...folder('b', 3, 4), color: 'red' }, { type: 'folder', id: 'broken' },
  ]);
  assert.deepEqual(shape(stored), [1, [2, 9], [3, 4]]);
  const synced = syncRailLayout(stored, [at(5), at(4), at(3), at(2), at(1)]);
  assert.deepEqual(shape(synced), [1, 2, [3, 4], 5], 'a folder left with one server gives way and a new server goes last');
  assert.equal(synced[2].type === 'folder' && synced[2].color, undefined);
  assert.deepEqual(orderByRail(synced, [at(5), at(4), at(3), at(2), at(1)]).map(server => server.port), [1, 2, 3, 4, 5]);
  assert.deepEqual(shape(syncRailLayout(stored, [])), []);
});

test('one-place moves stay among the neighbours and stop at the ends', () => {
  const layout = parseRailLayout([{ type: 'server', ...at(1) }, folder('a', 2, 3, 4), { type: 'server', ...at(5) }]);
  assert.deepEqual(railSteps(layout, { server: at(1) }), { up: false, down: true });
  assert.deepEqual(railSteps(layout, { server: at(4) }), { up: true, down: false });
  assert.deepEqual(railSteps(layout, { server: at(9) }), { up: false, down: false });
  assert.deepEqual(shape(stepRailItem(layout, { server: at(1) }, 1)), [[2, 3, 4], 1, 5], 'a loose server passes the whole folder');
  assert.deepEqual(shape(stepRailItem(layout, { folderId: 'a' }, -1)), [[2, 3, 4], 1, 5]);
  assert.deepEqual(shape(stepRailItem(layout, { folderId: 'a' }, 1)), [1, 5, [2, 3, 4]]);
  assert.deepEqual(shape(stepRailItem(layout, { server: at(2) }, 1)), [1, [3, 2, 4], 5]);
  assert.deepEqual(shape(stepRailItem(layout, { server: at(4) }, -1)), [1, [2, 4, 3], 5]);
  assert.deepEqual(shape(stepRailItem(layout, { server: at(2) }, -1)), [1, [2, 3, 4], 5]);
});

test('a server changes folders without being lost or repeated', () => {
  const layout = parseRailLayout([folder('a', 1, 2), folder('b', 3, 4), { type: 'server', ...at(5) }]);
  assert.deepEqual(shape(moveRailServer(layout, at(5), 'a', 0)), [[5, 1, 2], [3, 4]]);
  assert.deepEqual(shape(moveRailServer(layout, at(1), 'b')), [2, [3, 4, 1], 5]);
  assert.deepEqual(shape(moveRailServer(layout, at(3), null, 0)), [3, [1, 2], 4, 5]);
  assert.deepEqual(shape(moveRailServer(layout, at(3), 'gone')), [[1, 2], [3, 4], 5]);
  const grouped = groupRailServers(layout, at(5), at(1));
  assert.deepEqual(shape(grouped?.layout ?? []), [2, [3, 4], [5, 1]]);
  assert.equal(groupRailServers(layout, at(9), at(1)), null);
  assert.deepEqual(shape(dissolveRailFolder(layout, 'b')), [[1, 2], 3, 4, 5]);
  assert.deepEqual(shape(replaceRailServer(layout, at(2), at(8))), [[1, 8], [3, 4], 5]);
  assert.deepEqual(shape(layout), [[1, 2], [3, 4], 5], 'the layout given is never changed');
});
