// 每次进入工具重新读取目录，避免沿用已经下架的模型。
import { ref, onScopeDispose } from 'vue'
import { aiAPI } from '@/api/ai'
import { collectDisplayNames, modelProviders } from '@/utils/modelDisplayNames'

function configModels(configs) {
  return [...new Set((configs || []).filter((item) => item.is_active !== false).flatMap((item) => Array.isArray(item.model) ? item.model : item.model ? [item.model] : []).filter(Boolean))]
}

export function useModelOptions(serviceType, displayNames = null, providers = null) {
  return useSelectableModels(serviceType, configs => {
    if (displayNames) displayNames.value = collectDisplayNames(configs)
    if (providers) providers.value = modelProviders(configs)
    return configModels(configs)
  })
}

export function useSelectableModels(serviceType, select) {
  const models = ref([])
  let disposed = false
  let failed = false
  async function load() {
    try {
      const configs = await aiAPI.list(serviceType, { selectable: true })
      if (disposed) return
      models.value = select(configs)
      failed = false
    } catch { failed = true }
  }
  const recover = () => { if (failed && !disposed) void load() }
  window.addEventListener('lmd:network-restored', recover)
  onScopeDispose(() => {
    disposed = true
    window.removeEventListener('lmd:network-restored', recover)
  })
  void load()
  return models
}
