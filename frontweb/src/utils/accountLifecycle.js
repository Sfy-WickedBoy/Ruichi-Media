export function accountState(row) {
  if (row.archived_at) return 'archived'
  return row.status ?? (row.is_active ? 'active' : 'disabled')
}

export function listedAccounts(rows, query = '', status = '') {
  const search = query.trim().toLowerCase()
  return rows.filter(row => !row.archived_at && (!status || accountState(row) === status) &&
    [row.username, row.display_name, row.name, row.organization_name].some(value =>
      value != null && value.toLowerCase().includes(search)))
}

export function recycleEntries(users, organizations, query = '') {
  const match = query.trim().toLowerCase()
  return [
    ...users.filter(row => row.archived_at).map(row => ({ ...row, kind: 'user', key: 'user-' + row.id })),
    ...organizations.filter(row => row.archived_at).map(row => ({ ...row, kind: 'organization', key: 'organization-' + row.id })),
  ].filter(row => [row.username, row.display_name, row.name].some(value => value?.toLowerCase().includes(match)))
    .sort((a, b) => b.archived_at.localeCompare(a.archived_at))
}

export function actionDetails(kind, action) {
  if (kind === 'organization') {
    return action === 'archive'
      ? ['归档客户', '停止使用共享额度，保留成员关系、项目和账单。成员仍可登录，如需收回登录权限，请另行停用个人账号。']
      : ['恢复客户', '恢复到客户账户列表，共享额度仍停用。确认成员名单后，可在「编辑」中重新启用。']
  }
  return {
    disable: ['停用账号', '立即禁止登录并使现有会话失效。项目、素材和账单保留。'],
    enable: ['启用账号', '允许使用原有凭据重新登录，恢复原有权限和额度访问。请确认使用人身份。'],
    archive: ['删除账号', '账号将移入回收站并禁止登录。保留用户名、项目、素材和账单，可从回收站恢复。'],
    restore: ['恢复账号', '账号将回到「用户与余额」，仍保持停用。确认使用人身份后再启用。'],
  }[action]
}
