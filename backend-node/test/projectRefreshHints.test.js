const test = require('node:test');
const assert = require('node:assert/strict');
const { record, changes, editedShot } = require('../src/services/projectRefreshHints');

test('only contiguous edits on this project and connection permit partial refresh', () => {
  const db = {};
  record(db, 8, 2, 3, 41);
  record(db, 8, 3, 5, 42);
  record(db, 8, 5, 6, 41);
  assert.deepEqual(changes(db, 8, 2, 6), { from_revision: 2, ids: [41, 42] });
  record(db, 8, 7, 8, 41);
  for (const [from, to] of [[undefined, 6], [2, 8], [4, 6], [6, 6], [8, 7]]) {
    assert.equal(changes(db, 8, from, to), undefined);
  }
  assert.equal(changes(db, 9, 2, 6), undefined);
  assert.equal(changes({}, 8, 2, 6), undefined);
  for (let i = 8; i < 150; i++) record(db, 8, i, i + 1, 42);
  assert.equal(changes(db, 8, 2, 6), undefined);
});

test('only known editor fields, never media results or reorder, qualify', () => {
  const edit = { method: 'PUT', path: '/storyboards/123', body: { _project_edit: {}, omni_asset_ids: [12] } };
  assert.equal(editedShot(edit), 123);
  for (const change of [{ method: 'DELETE' }, { path: '/storyboards/reorder' }, { body: { video_url: 'a' } },
    { body: { status: 'completed' } }, { body: { title: 'x', new_field: true } }]) {
    assert.equal(editedShot({ ...edit, ...change }), undefined);
  }
});
