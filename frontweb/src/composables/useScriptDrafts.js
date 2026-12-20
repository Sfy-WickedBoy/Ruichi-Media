import { computed, ref } from 'vue'
import { readAuthUser, readSessionToken } from '../utils/authUser.js'
import { digestJson } from '../utils/submissionJournal.js'
import { createClientRequestId } from '../utils/requestId.js'

const labels = { description: '故事梗概', title: '集标题', script_content: '剧本正文' }

// Only native edits reach record(). Programmatic loads, Yjs updates and
// generated scripts never replace unsaved input in this journal.
export function useScriptDrafts(fields, canEdit) {
  const identity = readAuthUser()?.id
  const token = readSessionToken()
  const valid = () => identity && token && readSessionToken() === token && readAuthUser()?.id === identity && canEdit()
  const records = ref({})
  const memory = new Map()
  const drafts = computed(() => Object.values(records.value))
  const conflicts = computed(() => drafts.value.some(item => item.conflict))
  let scope
  function keyFor(field) {
    const target = field === 'description' ? 'project' : scope.episode || 'new'
    return ['lmd:script:v1', identity, scope.project || 'new', target, field].join(':')
  }
  function read(key) {
    if (memory.has(key)) return memory.get(key)
    try {
      const item = JSON.parse(localStorage.getItem(key))
      if (item?.key === key && typeof item.value === 'string' && typeof item.base === 'string' && item.version) return item
    } catch { /* A tab can still retain unsaved edits without storage. */ }
  }
  function remove(item) {
    if (read(item.key)?.version !== item.version) return
    memory.delete(item.key)
    try { localStorage.removeItem(item.key) } catch { /* Read-only storage. */ }
    if (records.value[item.field]?.version === item.version) delete records.value[item.field]
  }
  function write(field, value, base, version = createClientRequestId()) {
    const item = { key: keyFor(field), field, value, base, version }
    try { localStorage.setItem(item.key, JSON.stringify(item)); memory.delete(item.key) }
    catch { item.volatile = true; memory.set(item.key, item) }
    return item
  }
  function describe(item, field, conflict) {
    const shared = scope.shared && field !== 'title'
    return { ...item, field, label: labels[field], server: scope.remote[field], conflict, shared }
  }
  function open(drama, episode) {
    scope = {
      project: drama?.id, episode: episode?.id, shared: !!drama?.permissions?.collaboration_enabled,
      remote: {
        description: (drama?.description || '').trim(),
        title: episode ? episode.title || '第' + (episode.episode_number || 0) + '集' : '',
        script_content: episode?.script_content || '',
      },
    }
    records.value = {}
    if (!valid() || drama?.permissions?.can_edit === false) return
    for (const field of Object.keys(labels)) {
      let item = read(keyFor(field))
      if (!item && field !== 'description' && episode?.episode_number === 1) {
        // Creation succeeded, but the append reply was lost before a real
        // episode ID could be bound to this tab's draft.
        const oldKey = keyFor(field).replace(':' + episode.id + ':' + field, ':new:' + field)
        const previous = read(oldKey)
        if (previous) {
          item = write(field, previous.value, previous.base, previous.version)
          remove(previous)
        }
      }
      if (!item) continue
      const remote = scope.remote[field]
      if (remote === item.value) { remove(item); continue }
      const differs = digestJson(remote) !== item.base
      const conflict = differs || (scope.shared && field !== 'title')
      records.value[field] = describe(item, field, conflict)
      if (!conflict) fields[field].value = item.value
    }
  }
  function record(field, value) {
    if (!valid() || !scope || !Object.hasOwn(labels, field)) return
    const current = records.value[field]
    if (current?.conflict) return
    const baseline = scope.remote[field]
    if (value === baseline) {
      if (current) remove(current)
      return
    }
    const item = write(field, value, current?.base || digestJson(baseline))
    records.value[field] = describe(item, field, false)
  }
  function choose(item, useLocal) {
    if (!valid() || records.value[item.field]?.version !== item.version) return
    if (useLocal) {
      if (item.shared) return
      const saved = write(item.field, item.value, digestJson(item.server))
      fields[item.field].value = item.value
      records.value[item.field] = describe(saved, item.field, false)
    } else {
      if (!item.shared && !item.conflict) fields[item.field].value = item.server
      remove(item)
    }
  }
  function moveToProject(drama) {
    if (!valid() || !scope || scope.project || !drama?.id) return
    const previous = drafts.value
    scope.project = drama.id
    scope.remote.description = (drama.description || '').trim()
    for (const old of previous) {
      const saved = write(old.field, old.value, digestJson(scope.remote[old.field]), old.version)
      remove(old)
      records.value[old.field] = describe(saved, old.field, false)
    }
  }
  function acknowledge(saved) {
    if (!valid()) return
    for (const item of saved) {
      const current = records.value[item.field]
      if (!current || current.version === item.version) {
        remove(current || item)
      } else if (item.key === current.key && !current.shared && !current.conflict) {
        // A later keystroke belongs to the next save. Advance its baseline
        // without dropping it when the preceding write is acknowledged.
        const updated = write(item.field, current.value, digestJson(item.value.trim()), current.version)
        records.value[item.field] = describe(updated, item.field, false)
      }
    }
  }
  return { drafts, conflicts, open, record, choose, acknowledge, moveToProject }
}
