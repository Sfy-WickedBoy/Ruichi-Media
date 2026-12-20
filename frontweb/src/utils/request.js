import axios from 'axios'
import { createClientRequestId } from './requestId'
import { readAuthUser, readSessionToken, writeAuthUser } from './authUser'
import { ElMessage } from 'element-plus'
import { loginRouteForCurrentLocation } from './routeRecovery'
import { projectSnapshot, rememberProjectResponse, rememberProjectAcknowledgement } from './projectSnapshots'

const request = axios.create({
  baseURL: '/api/v1',
  timeout: 600000,
  headers: { 'Content-Type': 'application/json' }
})

let observedSessionToken = readSessionToken()
let cookieProbe
let preferCookieSession = false

request.interceptors.request.use((config) => {
  const token = readSessionToken()
  if (config._lmdAuthRecovery && config._lmdSessionToken !== token) {
    throw new Error('请求使用了旧登录状态，请重试')
  }
  config._lmdSessionToken = token
  if (token !== observedSessionToken) {
    observedSessionToken = token
    cookieProbe = undefined
    preferCookieSession = false
  }
  // Must not occupy Authorization: behind Basic-Auth preview proxies nginx
  // validates that header itself and any Bearer value breaks the challenge.
  // The backend accepts X-LMD-Session identically.
  if (token && !preferCookieSession && !config._lmdUseCookieOnly) {
    config.headers['X-LMD-Session'] = token
  } else {
    delete config.headers['X-LMD-Session']
    config._lmdUseCookieOnly = true
  }
  return config
})

const ERROR_MESSAGES = {
  401: '登录已过期，请重新登录', 402: '余额不足，请前往账户中心查看余额或调整任务规格', 403: '没有权限执行此操作', 404: '请求的资源不存在',
  413: '上传文件过大，请压缩后重试', 429: '请求过于频繁，请稍后再试',
  500: '服务器内部错误，请稍后重试', 502: '服务暂时不可用，请稍后重试', 503: '服务正在维护，请稍后重试',
}

function probeCookieSession() {
  if (cookieProbe) return cookieProbe
  const pending = checkCookie().finally(() => {
    if (cookieProbe === pending) cookieProbe = undefined
  })
  cookieProbe = pending
  return pending
}

async function checkCookie() {
  try {
    // A valid HttpOnly cookie can be checked independently of the media
    // cookie refresh. Never replay a request as a different signed-in user.
    const response = await axios.get('/api/v1/auth/me', {
      timeout: 6000,
      headers: { 'X-Request-ID': createClientRequestId() },
      withCredentials: true,
      validateStatus: () => true,
    })
    if (response.status === 200) {
      const id = response.data?.data?.id
      if (!Number.isSafeInteger(id) || id <= 0) return null
      const cachedId = readAuthUser()?.id
      return cachedId == null || Number(cachedId) === id
    }
    if (response.status === 401 || response.status === 403) return false
    return null
  } catch (_) {
    return null
  }
}

function clearCurrentSession() {
  localStorage.removeItem('lmd_auth_token')
  localStorage.removeItem('lmd_auth_user')
  observedSessionToken = ''
  preferCookieSession = false
  if (window.location.pathname !== '/login') window.location.replace(loginRouteForCurrentLocation(window.location))
}

request.interceptors.response.use(
  (response) => {
    // blob 类型直接返回原始数据，不做 JSON 解包
    if (response.config?.responseType === 'blob') {
      return response.data
    }
    const res = response.data
    if (res.success !== false) {
      const projectRead = /^\/dramas\/(\d+)\/?$/.exec(response.config?.url || '')
      const currentRevision = projectRead && projectSnapshot('dramas', Number(projectRead[1]))?.revision
      if (Number.isSafeInteger(res.data?.revision) && Number.isSafeInteger(currentRevision) && res.data.revision < currentRevision) {
        if (!response.config._staleProjectRetry) return request({ ...response.config, _staleProjectRetry: true })
        return Promise.reject(Object.assign(new Error('项目读取结果已过期，请重试'), { code: 'STALE_PROJECT_READ' }))
      }
      if (!response.config?.skipProjectSnapshot) rememberProjectResponse(response.config?.url, res.data !== undefined ? res.data : res)
      rememberProjectAcknowledgement(res.project_edit)
      return res.data !== undefined ? res.data : res
    }
    return Promise.reject(new Error(res.error?.message || '请求失败'))
  },
  async (error) => {
    // 提取后端实际错误信息（优先 API 返回的 message，而非 axios 通用 "status code 500"）
    const status = error.response?.status
    if (axios.isCancel(error)) return Promise.reject(error)
    const failedToken = error.config?._lmdSessionToken
    const currentToken = readSessionToken()
    if ((status === 401 || status === 403) && failedToken !== undefined && failedToken !== currentToken) {
      error.message = '请求使用了旧登录状态，请重试'
      return Promise.reject(error)
    }
    if (status === 401 && currentToken && !error.config?.url?.includes('/auth/login')) {
      // API requests prefer X-LMD-Session, while media elements use the
      // HttpOnly cookie. If only the header is stale, keep the valid browser
      // session and retry this request once with the cookie.
      if (failedToken && !error.config._lmdUseCookieOnly && !error.config._lmdAuthRecovery) {
        const cookieSession = preferCookieSession || await probeCookieSession()
        // A different tab can log out or sign in during the confirmation request.
        if (readSessionToken() !== failedToken || error.config.signal?.aborted) return Promise.reject(error)
        if (cookieSession === true) {
          preferCookieSession = true
          if (error.config.url === '/auth/session-cookie') return { message: 'SESSION_COOKIE_REFRESHED' }
          const retryConfig = {
            ...error.config,
            headers: { ...error.config.headers },
            _lmdUseCookieOnly: true,
            _lmdAuthRecovery: true,
          }
          delete retryConfig.headers['X-LMD-Session']
          return request(retryConfig)
        }
        // Do not destroy a possibly valid session when the confirmation
        // request failed because of a network or server problem.
        if (cookieSession === null) return Promise.reject(error)
      }

      if (currentToken === failedToken) clearCurrentSession()
      return Promise.reject(error)
    }
    if (status === 403 && error.response?.data?.error?.code === 'PASSWORD_CHANGE_REQUIRED') {
      writeAuthUser({ ...readAuthUser(), must_change_password: true })
      if (window.location.pathname !== '/change-password') window.location.replace('/change-password')
      return Promise.reject(error)
    }
    if (status === 403 && window.location.pathname.startsWith('/admin')) {
      // Server-side access is authoritative. Clear only the cached display
      // identity so a demoted account cannot keep seeing administrator UI.
      localStorage.removeItem('lmd_auth_user')
      window.location.replace('/')
    }
    // 413 通常由 nginx 反代层返回（HTML 响应体，非 JSON），需单独给出可读提示
    const backendMsg = error.response?.data?.error?.message
    const msg = ['ECONNABORTED','ETIMEDOUT'].includes(error.code) ? '请求超时，请检查网络后重试'
      : error.code === 'ERR_NETWORK' ? '网络连接中断，请检查连接'
        : status >= 500 ? (ERROR_MESSAGES[status] || ERROR_MESSAGES[500]) : (backendMsg || ERROR_MESSAGES[status] || error.message || '网络错误')
    if (!error.config?.errorHandledLocally && !error.silentNetworkError && error.code !== 'SUBMISSION_UNCONFIRMED') ElMessage.error(msg)
    // 将真实错误信息写回 message，使组件 catch 块可直接用 e.message 获取可读内容
    error.message = msg
    return Promise.reject(error)
  }
)

export default request
