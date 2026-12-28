'use strict';

// Only committed, known editor writes can narrow a refresh. Never infer the
// scope of a gap (including writes from another process) from the last edit.
const history = new WeakMap();
const limit = 128;
const editorFields = new Set([
  '_project_edit', 'expected_updated_at', 'title', 'description', 'dialogue', 'narration',
  'universal_segment_text', 'omni_prompt_document', 'omni_asset_ids', 'omni_asset_usage_json',
  'omni_creation_mode', 'omni_asset_send_policy', 'omni_first_frame_asset_id', 'omni_last_frame_asset_id',
  'audio_strategy', 'keep_original_audio', 'audio_volume', 'audio_fade_seconds',
]);

function editedShot(req) {
  if (req.method !== 'PUT') return;
  const match = /^\/storyboards\/(\d+)$/.exec(req.path);
  if (match && Object.keys(req.body || {}).every(key => editorFields.has(key))) return Number(match[1]);
}

function record(db, dramaId, before, after, id) {
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after) || after <= before ||
      !Number.isSafeInteger(id) || id <= 0) return;
  let entries = history.get(db);
  if (!entries) history.set(db, entries = new Map());
  entries.set(dramaId + ':' + after, { before, id });
  if (entries.size > limit) entries.delete(entries.keys().next().value);
}

function changes(db, dramaId, from, to) {
  const entries = history.get(db);
  if (!entries || !Number.isSafeInteger(from) || from >= to) return;
  const ids = new Set();
  while (to > from) {
    const edit = entries.get(dramaId + ':' + to);
    if (!edit || edit.before < from) return;
    ids.add(edit.id);
    to = edit.before;
  }
  return { from_revision: from, ids: [...ids] };
}

module.exports = { editedShot, record, changes };
