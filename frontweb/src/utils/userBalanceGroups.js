export function userBalanceGroups(users, tenants, keyword = '') {
  const query = keyword.trim().toLowerCase()
  const all = { id: 'all', name: '全部配置组', members: [] }
  const ungrouped = { id: 'ungrouped', name: '未分组', members: [] }
  const groups = new Map(tenants.map(({ id, name }) => [String(id), { id: String(id), name, members: [] }]))

  for (const user of users) {
    let group = ungrouped
    if (user.tenant_id != null) {
      const id = String(user.tenant_id)
      // 用户列表会单独轮询，新建或更名的配置组可能先出现在成员记录中。
      if (!groups.has(id)) groups.set(id, { id, name: `配置组 #${id}`, members: [] })
      group = groups.get(id)
      if (user.tenant_name) group.name = user.tenant_name
    }
    if (query && ![user.username, user.display_name].some(name => name?.toLowerCase().includes(query))) continue
    all.members.push(user)
    group.members.push(user)
  }
  return [all, ...groups.values(), ungrouped]
}

export function comparePersonalBalance(a, b) {
  return Number(a.balance ?? 0) - Number(b.balance ?? 0)
}
