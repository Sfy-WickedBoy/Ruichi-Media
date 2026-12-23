import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseToolMediaFeatured, loadToolImages } from '../src/utils/toolMediaHistory.js'

const activeStatuses = new Set(['processing', 'pending'])
const keyOf = (item) => item ? `${item.history_kind}:${item.id}` : ''

test('image tool reloads the signed-in creator’s history and follows the project selected for the edit', async () => {
  const calls = []
  const completed = { id: 12, drama_id: 7, status: 'completed', image_url: '/static/boat.png' }
  const api = { list: async query => {
    calls.push(query)
    return { items: query.drama_id === 8 ? [] : [completed] }
  } }
  assert.deepEqual(await loadToolImages(api, null), [completed])
  const rows = await loadToolImages(api, '7', completed.id)
  const current = { ...completed, status: 'processing', image_url: null }
  assert.equal(chooseToolMediaFeatured(rows, { keyOf, current, currentSubmissionKey: keyOf(current), activeStatuses }), completed)
  assert.deepEqual(await loadToolImages(api, 8), [])
  assert.deepEqual(calls, [
    { page_size: 30, tool_only: 1 },
    { page_size: 30, tool_only: 1, drama_id: 7 },
    { page_size: 30, tool_only: 1, drama_id: 8 },
  ])
})

test('an active edit outside the first page can finish without leaking into another project', async () => {
  const latest = Array.from({ length: 30 }, (_, i) => ({ id: 40 - i }))
  const api = {
    list: async () => ({ items: latest }),
    get: async id => ({ id, status: 'completed', drama_id: 7 }),
  }
  const rows = await loadToolImages(api, 7, 4)
  assert.equal(rows.length, 30)
  assert.equal(rows.at(-1).id, 4)
  assert.equal(rows.at(-1).status, 'completed')
  assert.deepEqual(await loadToolImages(api, 8, 4), latest)
  assert.equal(latest.at(-1).id, 11)
})

test('a new browser tab does not adopt another tab active task', () => {
  const active = { id: 3, history_kind: 'omni', status: 'processing' }
  const completed = { id: 2, history_kind: 'omni', status: 'completed' }

  assert.equal(chooseToolMediaFeatured([active, completed], { keyOf, activeStatuses }), completed)
  assert.equal(chooseToolMediaFeatured([active], { keyOf, activeStatuses }), null)
})

test('the current tab keeps the task that it submitted', () => {
  const submitted = { id: 4, history_kind: 'omni', status: 'processing' }
  const selected = chooseToolMediaFeatured([], {
    current: submitted,
    currentSubmissionKey: keyOf(submitted),
    keyOf,
    activeStatuses,
  })

  assert.equal(selected, submitted)
})

test('an explicit history selection stays selected during polling', () => {
  const selected = { id: 5, history_kind: 'omni', status: 'processing' }
  const completed = { id: 4, history_kind: 'omni', status: 'completed' }

  assert.equal(chooseToolMediaFeatured([selected, completed], {
    current: selected,
    keyOf,
    activeStatuses,
  }), selected)
})
