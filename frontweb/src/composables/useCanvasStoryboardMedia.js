import { ref } from 'vue'
import { imagesAPI } from '@/api/images'
import { videosAPI } from '@/api/videos'
import { omniVideoAPI } from '@/api/omniVideo'
import { storyboardOmniAssetIds } from '@/utils/storyboardMedia'

/**
 * 加载当前剧集分镜的 images / videos 列表（与 FilmCreate.loadStoryboardMedia 对齐）
 */
export function useCanvasStoryboardMedia() {
  const imagesBySbId = ref({})
  const videosBySbId = ref({})
  const universalAssets = ref([])
  const mediaLoading = ref(false)

  async function loadUniversalAssets(storyboards, options) {
    const ids = [...new Set(storyboards.flatMap(sb => storyboardOmniAssetIds(sb)))]
    const items = []
    for (let offset = 0; offset < ids.length && !options.signal.aborted; offset += 4) {
      const batch = ids.slice(offset, offset + 4)
      const results = await Promise.allSettled(batch.map(id => omniVideoAPI.getAsset(id, options)))
      for (const result of results) {
        if (result.status === 'fulfilled' && Number.isInteger(Number(result.value?.id))) items.push(result.value)
      }
    }
    return items
  }

  let current
  function cancel() {
    current?.abort()
    current = undefined
    mediaLoading.value = false
  }

  async function loadForStoryboards(storyboards) {
    cancel()
    const boards = [...new Map((storyboards || []).filter(sb => sb?.id).map(sb => [Number(sb.id), sb])).values()]
    if (!boards.length) {
      imagesBySbId.value = {}
      videosBySbId.value = {}
      universalAssets.value = []
      return
    }
    const controller = new AbortController()
    current = controller
    const options = { signal: controller.signal, timeout: 15000, errorHandledLocally: true }
    mediaLoading.value = true
    // Limit fan-out on long episodes. Independent failures must not discard
    // a playable video just because the corresponding image list timed out.
    let index = 0
    async function loadNext() {
      while (current === controller && index < boards.length) {
        const id = boards[index++].id
        const [images, videos] = await Promise.allSettled([
          imagesAPI.list({ storyboard_id: id, page: 1, page_size: 100 }, options),
          videosAPI.list({ storyboard_id: id, page: 1, page_size: 50 }, options),
        ])
        if (current !== controller) return
        if (images.status === 'fulfilled') imagesBySbId.value[id] = images.value?.items || []
        if (videos.status === 'fulfilled') videosBySbId.value[id] = videos.value?.items || []
      }
    }
    try {
      const workers = Array.from({ length: Math.min(4, boards.length) }, loadNext)
      const assets = boards.some(sb => sb.creation_mode === 'universal')
        ? loadUniversalAssets(boards, options) : Promise.resolve([])
      const [items] = await Promise.all([assets, ...workers])
      if (current === controller) universalAssets.value = items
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
    cancel,
    loadForStoryboards,
    loadForDrama,
  }
}
