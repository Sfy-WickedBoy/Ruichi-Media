import { ref } from 'vue'
import { imagesAPI } from '@/api/images'
import { videosAPI } from '@/api/videos'
import { omniVideoAPI } from '@/api/omniVideo'
import { storyboardOmniAssetIds } from '@/utils/storyboardMedia'
import { isTransient } from '@/utils/networkPolicy'

/**
 * 加载当前剧集分镜的 images / videos 列表（与 FilmCreate.loadStoryboardMedia 对齐）
 */
export function useCanvasStoryboardMedia() {
  const imagesBySbId = ref({})
  const videosBySbId = ref({})
  const universalAssets = ref([])
  const mediaLoading = ref(false)
  const mediaIncomplete = ref(false)

  async function loadUniversalAssets(storyboards, options) {
    const ids = [...new Set(storyboards.flatMap(sb => storyboardOmniAssetIds(sb)))]
    const items = []
    const previous = new Map(universalAssets.value.map(item => [Number(item.id), item]))
    let incomplete = false
    for (let offset = 0; offset < ids.length && !options.signal.aborted; offset += 4) {
      const batch = ids.slice(offset, offset + 4)
      const results = await Promise.allSettled(batch.map(id => omniVideoAPI.getAsset(id, options)))
      for (const [index, result] of results.entries()) {
        const id = Number(batch[index])
        if (result.status === 'fulfilled' && Number(result.value?.id) === id) items.push(result.value)
        else if (result.status === 'fulfilled' || isTransient(result.reason)) {
          incomplete = true
          if (previous.has(id)) items.push(previous.get(id))
        }
      }
    }
    return { items, incomplete }
  }

  let current
  function cancel() {
    current?.abort()
    current = undefined
    mediaLoading.value = false
  }

  async function loadForStoryboards(storyboards, { includeImages = true, includeAssets = true } = {}) {
    cancel()
    const boards = [...new Map((storyboards || []).filter(sb => sb?.id).map(sb => [Number(sb.id), sb])).values()]
    if (!boards.length) {
      imagesBySbId.value = {}
      videosBySbId.value = {}
      universalAssets.value = []
      mediaIncomplete.value = false
      return true
    }
    const controller = new AbortController()
    current = controller
    const options = { signal: controller.signal, timeout: 15000, errorHandledLocally: true }
    mediaLoading.value = true
    // Limit fan-out on long episodes. Independent failures must not discard
    // a playable video just because the corresponding image list timed out.
    let index = 0
    let incomplete = false
    async function loadNext() {
      while (current === controller && index < boards.length) {
        const id = boards[index++].id
        const [images, videos] = await Promise.allSettled([
          includeImages ? imagesAPI.list({ storyboard_id: id, page: 1, page_size: 100 }, options) : null,
          videosAPI.list({ storyboard_id: id, page: 1, page_size: 50 }, options),
        ])
        if (current !== controller) return
        if (includeImages) {
          if (images.status === 'fulfilled' && Array.isArray(images.value?.items)) imagesBySbId.value[id] = images.value.items
          else incomplete = true
        }
        if (videos.status === 'fulfilled' && Array.isArray(videos.value?.items)) videosBySbId.value[id] = videos.value.items
        else incomplete = true
      }
    }
    try {
      const workers = Array.from({ length: Math.min(4, boards.length) }, loadNext)
      const assets = includeAssets && boards.some(sb => sb.creation_mode === 'universal')
        ? loadUniversalAssets(boards, options) : { items: [], incomplete: false }
      const [references] = await Promise.all([assets, ...workers])
      if (current !== controller) return false
      if (includeAssets) universalAssets.value = references.items
      mediaIncomplete.value = incomplete || references.incomplete
      return !mediaIncomplete.value
    } finally {
      if (current === controller) {
        current = undefined
        mediaLoading.value = false
      }
    }
  }

  function loadForDrama(drama, episodeId = null) {
    const episodes = (drama?.episodes || []).filter(ep => !episodeId || Number(ep.id) === episodeId)
    return loadForStoryboards(episodes.flatMap(ep => ep.storyboards || []))
  }

  return {
    imagesBySbId,
    videosBySbId,
    universalAssets,
    mediaLoading,
    mediaIncomplete,
    cancel,
    loadForStoryboards,
    loadForDrama,
  }
}
