export async function loadAllProjects(list, { onPage } = {}) {
  const projects = new Map()
  let page = 1
  let fetched = 0
  let snapshot
  do {
    const result = await list({ page, page_size: 50 })
    const batch = result?.items || []
    fetched += batch.length
    for (const project of batch) projects.set(project.id, project)
    snapshot = { items: [...projects.values()], pagination: { total: result?.pagination?.total ?? fetched } }
    onPage?.(snapshot)
    if (!batch.length) break
    page++
  } while (fetched < Number(snapshot.pagination.total))
  return snapshot
}
