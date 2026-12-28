import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePersonalBalance, userBalanceGroups } from '../src/utils/userBalanceGroups.js'

const tenants = [
  { id: 1, name: '内部漫剧' },
  { id: 2, name: '制作组', status: 'disabled' },
  { id: 3, name: '新建组' },
]
const users = [
  { id: 1, username: 'editor-A', display_name: '小周', tenant_id: 1, balance: '10.02' },
  { id: 2, username: 'member', display_name: '小周', tenant_id: 2, organization_id: 9, balance: 0 },
  { id: 3, username: 'guest', display_name: null, tenant_id: null, balance: -1 },
  { id: 4, username: 'editor-B', display_name: '阿明', tenant_id: '1', balance: '2.001' },
]

test('按配置组 ID 归类，保留停用组、空组、共享额度成员和未分组用户', () => {
  const groups = userBalanceGroups(users, tenants)
  assert.deepEqual(groups.map(g => [g.name, g.members.map(u => u.id)]), [
    ['全部配置组', [1, 2, 3, 4]], ['内部漫剧', [1, 4]], ['制作组', [2]], ['新建组', []], ['未分组', [3]],
  ])
  assert.equal(groups[2].members[0], users[1])
})

test('搜索忽略大小写和首尾空格，按组显示匹配的账号或显示名', () => {
  const matches = keyword => userBalanceGroups(users, tenants, keyword).map(g => g.members.map(u => u.id))
  assert.deepEqual(matches('  EDITOR-b '), [[4], [4], [], [], []])
  assert.deepEqual(matches('周'), [[1, 2], [1], [2], [], []])
  assert.deepEqual(matches('未知'), [[], [], [], [], []])
})

test('配置组下拉选项在搜索后仍保留原值和空组，人数与当前结果一致', () => {
  const groupIds = ['all', '1', '2', '3', 'ungrouped']
  for (const query of ['', 'member', 'guest', '无匹配']) {
    const groups = userBalanceGroups(users, tenants, query)
    assert.deepEqual(groups.map(group => group.id), groupIds)
    assert.equal(groups[0].members.length, groups.slice(1).reduce((n, group) => n + group.members.length, 0))
    assert.equal(groups.find(group => group.id === '1').members.length, query ? 0 : 2)
  }
})

test('个人余额按数字升降序排列，不影响原始用户顺序和其他组', () => {
  const [all, team] = userBalanceGroups(users, tenants)
  assert.deepEqual(team.members.sort(comparePersonalBalance).map(u => u.id), [4, 1])
  assert.deepEqual(all.members.sort((a, b) => comparePersonalBalance(b, a)).map(u => u.id), [1, 4, 2, 3])
  assert.deepEqual(users.map(u => u.id), [1, 2, 3, 4])
})

test('单独刷新用户后，按最新成员关系、组名和余额重新显示，组名相同也不合并', () => {
  const updated = [
    { ...users[0], tenant_id: 4, tenant_name: '内部漫剧', balance: 0.0001 },
    { ...users[3], tenant_name: '内部漫剧' },
    { ...users[2], tenant_id: 2, tenant_name: '新组名' },
  ]
  const groups = userBalanceGroups(updated, tenants)
  assert.deepEqual(groups.find(g => g.id === '1').members, [updated[1]])
  assert.deepEqual(groups.find(g => g.id === '4').members, [updated[0]])
  assert.equal(groups.find(g => g.id === '2').name, '新组名')
  assert.equal(groups.find(g => g.id === 'ungrouped').members.length, 0)
  assert.equal(tenants[1].name, '制作组')
})
