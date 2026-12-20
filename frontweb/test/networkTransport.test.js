import test from 'node:test'
import assert from 'node:assert/strict'
import axios from 'axios'
import { readFileSync } from 'node:fs'
import { createNetworkTransport } from '../src/utils/networkTransport.js'
import { pendingSubmissions, digestJson, recoverableSubmission } from '../src/utils/submissionJournal.js'
import { isTransient, retryableRead, waitForNetwork } from '../src/utils/networkPolicy.js'

function client(t, send, overrides = {}) {
  const store = new Map()
  const saved = globalThis.localStorage
  globalThis.localStorage = {
    get length() { return store.size }, key: n => [...store.keys()][n],
    getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,v), removeItem: k => store.delete(k),
  }
  t.after(() => { globalThis.localStorage = saved })
  const calls = []
  const current = { user: 9, token: 'session-secret' }
  const adapter = createNetworkTransport(async config => {
    calls.push(config)
    const data = await send(config, calls.length)
    return { status:200, data: typeof data === 'string' ? data : JSON.stringify(data), config, headers: new axios.AxiosHeaders() }
  }, { readToken: () => current.token, readUser: () => current.user, wait: async () => {}, ...overrides })
  const api = axios.create({ adapter, baseURL: '/api/v1', headers: { 'X-LMD-Session': current.token }, timeout:15000 })
  return { api, calls, store, current }
}
function failure(status, config, code) {
  const response = { status, config, data: JSON.stringify({ error: { code } }) }
  throw new axios.AxiosError('test', 'ERR_BAD_RESPONSE', config, null, response)
}
const trace = request => request.headers.get('X-Request-ID')

test('one retry and independent attempt IDs for shared project reads, including empty HTML and 502', async t => {
  const { api, calls } = client(t, (config,n) => {
    if (n === 1) failure(502, config)
    if (n === 3) return '<html>gateway unavailable</html>'
    return { data: { id:n } }
  })
  const [a,b] = await Promise.all([api.get('/dramas/8'), api.get('/dramas/8')])
  assert.deepEqual(a.data, b.data)
  assert.equal(calls.length, 2)
  assert.notEqual(trace(calls[0]), trace(calls[1]))
  assert.equal(calls[1].headers.get('X-Read-Retry'), '1')
  assert.equal(calls[1].timeout <= 15000, true)
  assert.equal((await api.get('/creative-boards/1')).data.data.id, 4)
  assert.equal(calls.length,4)
})

test('no retry for access, price, validation, cancellation, writes, downloads, task polling or implicit creation', async t => {
  let status = 401
  const { api, calls } = client(t, config => failure(status, config))
  for (const code of [400,401,402,403,404,409,422,429,500]) {
    status = code
    const before = calls.length
    await assert.rejects(api.get('/dramas/2'), error => !isTransient(error))
    assert.equal(calls.length,before+1)
  }
  status = 502
  const before = calls.length
  await assert.rejects(api.post('/auth/login', {}))
  await assert.rejects(api.post('/payments/top-up', {}, {networkPoll:true}))
  await assert.rejects(api.get('/omni-video-sequences/default'))
  await assert.rejects(api.get('/dramas/8',{responseType:'blob'}))
  await assert.rejects(api.get('/tasks/7',{networkPoll:true}))
  assert.equal(calls.length-before,5)
  assert.equal(retryableRead({method:'get',url:'/billing/me'}),true)
  assert.equal(retryableRead({method:'get',url:'/upload-limits'}),true)
  const controller = new AbortController()
  const pending = waitForNetwork(5000,controller.signal)
  controller.abort()
  await assert.rejects(pending, axios.isCancel)
})

test('a stale response cannot cross accounts, share work with different filters or retry after navigation', async t => {
  const blocked = Promise.withResolvers()
  const { api, current, calls } = client(t, async (config,n) => {
    if (n === 1) { await blocked.promise; return { old: true } }
    return { n }
  })
  const pending = api.get('/assets', { params:{page:1} })
  await new Promise(resolve=>setImmediate(resolve))
  current.user = 10
  current.token = 'another'
  const reads = await Promise.all([1,2].map(page=>api.get('/assets',{ params:{page} })))
  blocked.resolve()
  await assert.rejects(pending,axios.isCancel)
  assert.equal(calls.length,3)
  assert.notEqual(reads[0].data.n,reads[1].data.n)
  const abort = new AbortController()
  const other = client(t, cfg=>failure(502,cfg),{wait:async()=>abort.abort()})
  await assert.rejects(other.api.get('/images',{signal:abort.signal}),axios.isCancel)
  assert.equal(other.calls.length,1)
})

test('one creation and one receipt read recover a lost POST response, even with concurrent same-payload clicks', async t => {
  const { api, calls, store } = client(t, config => {
    if (config.method === 'post') {
      assert.equal(store.size,1)
      assert.doesNotMatch([...store.values()][0], /private story|session-secret/)
      return failure(502,config)
    }
    const id = config.url.split('/').at(-1)
    assert.equal(config.headers.get('X-LMD-Session'),'session-secret')
    return { data:{ operation_id:id, route:'/dramas', state:'recorded', status_code:201, body:{ success:true,data:{id:87} } } }
  })
  const result = await Promise.all([api.post('/dramas',{title:'private story',style:'novel'}),api.post('/dramas',{style:'novel',title:'private story'})])
  assert.deepEqual(result.map(r=>r.data.data.id),[87,87])
  assert.deepEqual(calls.map(r=>r.method),['post','get'])
  assert.notEqual(trace(calls[0]),trace(calls[1]))
  assert.equal(calls[1].url,'/submission-receipts/'+calls[0].headers.get('X-Client-Operation'))
  assert.equal(store.size,0)
})

test('offline and older gateways retain a minimal pending operation and never replay a paid request', async t => {
  const { api, calls } = client(t, config=>failure(config.method==='post'?503:404,config))
  await assert.rejects(api.post('/images',{prompt:'secret'}),{code:'SUBMISSION_UNCONFIRMED'})
  assert.equal(pendingSubmissions(9).length,1)
  assert.equal(pendingSubmissions(10).length,0)
  assert.equal(pendingSubmissions(9)[0].uncertain,true)
  await assert.rejects(api.post('/images',{prompt:'secret'}),{code:'SUBMISSION_UNCONFIRMED'})
  assert.deepEqual(calls.map(r=>r.method),['post','get','get','get'])
  assert.doesNotMatch(JSON.stringify(pendingSubmissions(9)), /secret/)
  const offline = client(t, () => assert.fail('offline reads must not connect'), {online:()=>false})
  await assert.rejects(offline.api.get('/dramas/1'),{code:'ERR_NETWORK'})
  assert.equal(offline.calls.length,0)
})

test('only explicit resubmission after a protocol-aware lookup miss may reuse all three original operation keys', async t => {
  let allowed=false
  const { api, calls } = client(t, config=>{
    if(config.method==='get') return failure(404,config,'RECEIPT_NOT_FOUND')
    if(!allowed)return failure(504,config)
    return {data:{task_id:'original'}}
  })
  function generate() {
    return api.post('/videos', { prompt:'hello', idempotency_key:crypto.randomUUID() },
      {headers:{'X-Project-Operation':crypto.randomUUID()}})
  }
  await assert.rejects(generate(), {code:'SUBMISSION_UNCONFIRMED'})
  assert.equal(calls.filter(c=>c.method==='post').length,1)
  allowed=true
  await generate()
  const [a,b]=calls.filter(c=>c.method==='post')
  for(const key of ['X-Client-Operation','X-Project-Operation']) assert.equal(a.headers.get(key),b.headers.get(key))
  assert.notEqual(trace(a),trace(b))
  assert.equal(a.data,b.data)
  assert.equal(pendingSubmissions(9).length,0)
})

test('cookie recovery keeps an existing submission ID but assigns a fresh trace to the HTTP attempt', async t => {
  const { api, calls } = client(t, config => {
    if (calls.length === 1) return failure(401, config, 'UNAUTHORIZED')
    return { success: true, data: { omni_job_id: 17 } }
  })
  await assert.rejects(api.post('/omni-video-jobs', { shot_id: 7 }))
  const headers = new axios.AxiosHeaders(calls[0].headers)
  headers.delete('X-LMD-Session')
  await api.post('/omni-video-jobs', { shot_id: 7 }, { headers, _lmdAuthRecovery: true, _lmdUseCookieOnly: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].headers.get('X-Client-Operation'), calls[0].headers.get('X-Client-Operation'))
  assert.notEqual(trace(calls[0]), trace(calls[1]))
})

test('an existing creative board generation can be recovered without requiring an Omni job ID', async t => {
  const { api, calls } = client(t, config => {
    if (config.url === '/images') return { success: true, data: { id: 5, status: 'completed' } }
    if (config.method === 'post') return failure(502, config)
    return { data: {
      operation_id: config.url.split('/').at(-1), route: '/omni-video-jobs', state: 'recorded', status_code: 200,
      body: { success: true, data: { video_generation_id: 12, task_id: 'old', status: 'processing' } },
    } }
  })
  const payload = { source_context: 'creative_board', board_id: 3 }
  assert.equal((await api.post('/images', payload)).data.data.id, 5)
  assert.equal((await api.post('/omni-video-jobs', payload)).data.data.video_generation_id, 12)
  assert.deepEqual(calls.map(c => c.method), ['post', 'post', 'get'])
  assert.equal(pendingSubmissions(9).length, 0)
})

test('empty JSON cannot confirm project creation, story, frame prompt or merge acknowledgements', async t => {
  let emptyMerge = false
  const { api, calls } = client(t, config => {
    if (config.method === 'get') return failure(502, config)
    return { success: true, data: emptyMerge ? { task_id: null, scenes_count: 0 } : {} }
  })
  for (const path of ['/dramas', '/creative-boards', '/generation/story', '/storyboards/3/frame-prompt', '/episodes/1/finalize', '/omni-video-jobs']) {
    await assert.rejects(api.post(path, { drama_id: 2 }), { code: 'SUBMISSION_UNCONFIRMED' })
  }
  await assert.rejects(api.put('/dramas/2/episode-edits', { mode: 'append' }), { code: 'SUBMISSION_UNCONFIRMED' })
  assert.equal(calls.filter(c => c.method !== 'get').length, 7)
  assert.equal(pendingSubmissions(9).length, 7)
  emptyMerge = true
  await api.post('/episodes/6/finalize', {})
  assert.equal(pendingSubmissions(9).length, 7)
})

test('a 200 response with a missing task ID looks up the existing operation instead of assuming success', async t => {
  const { api, calls } = client(t, config => {
    if (config.method === 'post') return { success:true, data:{} }
    return { data:{
      operation_id:config.url.split('/').at(-1), route:'/props/7/generate', state:'recorded',
      status_code:200, body:{success:true,data:{task_id:'original-task'}},
    } }
  })
  const reply = await api.post('/props/7/generate')
  assert.equal(reply.data.data.task_id, 'original-task')
  assert.deepEqual(calls.map(r => r.method), ['post','get'])
})

test('submission routes stay in sync with the server and JSON fingerprints are canonical', () => {
  const source=file=>readFileSync(new URL(file, import.meta.url),'utf8')
  const list = text=>text.match(/const submissions = \[([\s\S]+?)\n\]/)[1].trim().split(/\r?\n/).map(s=>s.trim())
  assert.deepEqual(list(source('../src/utils/submissionJournal.js')),list(source('../../backend-node/src/middleware/submissionReceipts.js')))
  assert.equal(recoverableSubmission('put','/dramas/7/episode-edits',{mode:'append'}),true)
  assert.equal(recoverableSubmission('put','/dramas/7/episode-edits',{mode:'update'}),false)
  assert.equal(recoverableSubmission('post','/auth/logout',{}),false)
  for (const path of ['/generation/characters','/generation/story/append','/characters/4/extract-anchors','/props/5/extract-from-image',
    '/omni-video-jobs/polish-prompt','/storyboards/batch-infer-params','/audio/extract','/scenes/generate-image','/episodes/3/storyboards']) {
    assert.equal(recoverableSubmission('post',path,{}),true,path)
  }
  assert.equal(recoverableSubmission('post','/storyboards/1/universal-segment-prompt-stream',{}),false)
  assert.equal(digestJson({b:2,a:[1,2]}),digestJson({a:[1,2],b:2}))
  assert.notEqual(digestJson(['a','b']),digestJson(['b','a']))
})
