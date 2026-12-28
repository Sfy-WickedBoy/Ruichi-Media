import test from 'node:test'
import assert from 'node:assert/strict'
import { accountState, actionDetails, listedAccounts, recycleEntries } from '../src/utils/accountLifecycle.js'

test('account search distinguishes suspended accounts from archived entries and preserves the history source', () => {
  const active = { id: 1, is_active: true, username: 'Editor', display_name: '后期', organization_name: '短剧甲' }
  const inactive = { id: 2, is_active: false, username: 'Other' }
  const deleted = { ...active, id: 3, is_active: false, archived_at: '2026-01-02T12:00:00Z' }
  const users = [active, inactive, deleted]
  assert.deepEqual(listedAccounts(users, ' editor '), [active])
  assert.deepEqual(listedAccounts(users, '后期'), [active])
  assert.deepEqual(listedAccounts(users, '短剧'), [active])
  assert.deepEqual(listedAccounts(users, '', 'disabled'), [inactive])
  assert.deepEqual(listedAccounts(users), [active, inactive])
  assert.equal(accountState(deleted), 'archived')
  assert.equal(users.length, 3)
})

test('recycle bin separates account types with equal ids and sorts by latest archive', () => {
  const person = { id: 5, username: 'staff', archived_at: '2026-01-02T12:00:00Z' }
  const customer = { id: 5, status: 'disabled', name: '工作室', archived_at: '2026-01-02T13:00:00Z' }
  assert.deepEqual(recycleEntries([person], [customer]).map(row => row.key), ['organization-5', 'user-5'])
  assert.equal(recycleEntries([person], [customer], '工作').length, 1)
  assert.equal(listedAccounts([customer]).length, 0)
  assert.equal(accountState({ status: 'active' }), 'active')
  assert.match(actionDetails('organization', 'archive')[1], /成员仍可登录/)
  for (const kind of ['user', 'organization']) assert.match(actionDetails(kind, 'restore')[1], /停用/)
})
