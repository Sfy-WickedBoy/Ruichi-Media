// Only compare aliases here. Quotes, capability checks and requests need the original ID.
function modelLabel(model) {
  const id = model.trim()
    .replace(/\s*(?:[·•|/–—-]|\(|（)\s*star[-_ ]?proxy[)）]?$/i, '')
    .replace(/[-_ ]\d{6}$/, '')
  const match = /^(?:(?:doubao|dreamina)[-_ ])?(seedream|seedance)[-_ ](\d+)[-_.](\d+)(.*)$/i.exec(id)
  if (!match) return id

  const [, family, major, minor, variant] = match
  const name = family.toLowerCase() === 'seedance' ? 'Seedance' : 'Seedream'
  const suffix = variant.toLowerCase().replace(/[-_. ](\w)/g, (_, letter) => ' ' + letter.toUpperCase())
  return `${name} ${major}.${minor}${suffix}`
}

function isStarProxy(item) {
  return /^(richbest|star[-_ ]?proxy)$/i.test(item.provider || '')
}

const modelKey = id => modelLabel(id).toLowerCase()

// Only highlight a saved alias if it is still available. Never rewrite the shot on load.
export function selectedMediaOption(choices, capability) {
  if (!capability) return ''
  const key = modelKey(capability.model)
  return choices.find(item => modelKey(item.model) === key)?.model || ''
}

export function preferredMediaModels(items) {
  const choices = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.model || item.is_active === false) continue
    const key = modelKey(item.model)
    const current = choices.get(key)
    if (current && (isStarProxy(current) || !isStarProxy(item))) {
      if (item.is_default) current.is_default = true
      continue
    }
    choices.set(key, {
      ...item,
      display_name: modelLabel(item.display_name || item.model),
      is_default: !!(current?.is_default || item.is_default),
    })
  }
  return [...choices.values()]
}

export function imageToolModels(configs) {
  // Without an explicit default, the server uses the first active binding.
  const active = configs.filter(config => config.is_active !== false && config.model?.length)
  const fallback = active.find(config => config.is_default) || active[0]
  return preferredMediaModels(active.flatMap(config => {
    const models = Array.isArray(config.model) ? config.model : [config.model]
    return models.map(model => ({
      model,
      provider: config.provider,
      display_name: config.display_names?.[model],
      is_default: config === fallback && model === (config.default_model || models[0]),
    }))
  }))
}
