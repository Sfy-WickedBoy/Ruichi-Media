import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { monitorTask, taskResult } from '../src/utils/taskMonitor.js'
import { installMediaRecovery } from '../src/utils/mediaRecovery.js'
import { useScriptDrafts } from '../src/composables/useScriptDrafts.js'
import { uploadVideoParts, useResumableUpload } from '../src/utils/resumableUpload.js'
import { createHash } from 'node:crypto'

const networkError = () => Object.assign(new Error('gateway'), {response:{status:502}})
const noWait = async () => {}
function storage(t) {
  const original = globalThis.localStorage
  const values = new Map([['lmd_auth_token','fake-session'],['lmd_auth_user','{"id":2}']])
  globalThis.localStorage = { getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k) }
  t.after(()=>{globalThis.localStorage = original})
  return values
}

test('polling backs off on 502, waits offline and reads only the original task after reconnection', async () => {
  let calls = 0
  const delays = []
  const status = []
  const answer = await monitorTask('original', async id => {
    assert.equal(id,'original')
    calls++
    if (calls<=2) throw networkError()
    if (calls===3) return {status:'processing',updated_at:'2001-01-01T00:00:00Z'}
    return {status:'completed', result:42}
  }, { wait:async ms=>delays.push(ms), isOffline:()=>delays.length===3, onConnection:ok=>status.push(ok) })
  assert.deepEqual(answer,{status:'completed',result:42})
  assert.deepEqual(status,[false,false,false,true,true])
  assert.equal(delays[0],2000)
  assert.ok(delays[2]>delays[1])
  assert.equal(delays[3],15000)
  assert.equal(delays[4],2000)
  assert.equal(calls,4)
})

test('query timeout, server failure, cancellation, loss of permission and account changes are distinct', async () => {
  const opts = { wait:noWait, maxAttempts:2 }
  const timed = await monitorTask('a', async ()=>({status:'processing'}),opts)
  assert.equal(timed.status,'timeout')
  assert.match(timed.error,/勿重复生成/)
  assert.equal(taskResult({status:'failed',error:'用户已取消'}).status,'cancelled')
  assert.equal(taskResult({status:'failed',error:'拒绝'}).status,'failed')
  assert.equal(taskResult({status:'unexpected'}),null)
  assert.equal(taskResult({status:'completed',result:'{"local_path":"images/qa.png"}'}).result.local_path,'images/qa.png')
  assert.equal(taskResult({status:'completed',result:'[剧本]正文'}).result,'[剧本]正文')
  let calls=0
  const denied = await monitorTask('a',async()=>{calls++;throw Object.assign(new Error('权限已变更'),{response:{status:403}})},opts)
  assert.equal(denied.status,'unavailable')
  assert.equal(calls,1)
  let token='first'
  const stale = await monitorTask('a',async()=>{token='second';return {status:'completed'}},{ ...opts, getSession:()=>token })
  assert.equal(stale.status,'stopped')
  const complete = await monitorTask('a', async ()=>({status:'completed'}), { ...opts, onTick:async()=>{throw networkError()} })
  assert.equal(complete.status,'completed')
})

test('draft isolation, refresh, version conflicts and edits during an earlier save', t => {
  const values = storage(t)
  const drama={id:12,description:'故事'}
  const episode={id:3,episode_number:1,title:'旧标题',script_content:'旧正文'}
  const setup = (project=drama, ep=episode, edit=true)=>{
    const fields={description:ref(project?.description||''),title:ref(ep?.title||''),script_content:ref(ep?.script_content||'')}
    const journal=useScriptDrafts(fields,()=>edit)
    journal.open(project,ep)
    return {fields,journal}
  }
  const first=setup().journal
  first.record('description','本机梗概')
  first.record('title','本机标题')
  first.record('script_content','版本一')
  const captured=first.drafts.value
  first.record('script_content','版本二')
  first.acknowledge(captured.filter(d=>d.field==='script_content'))
  const newer=setup(drama,{...episode,script_content:'版本一'})
  assert.equal(newer.fields.script_content.value,'版本二')
  assert.equal(newer.journal.conflicts.value,false)
  assert.equal(setup(drama,{...episode,id:4}).journal.drafts.value.length,1)
  assert.equal(setup({...drama,id:13}).journal.drafts.value.length,0)
  assert.equal(setup(drama,episode,false).journal.drafts.value.length,0)
  const changed=setup(drama,{...episode,script_content:'其他人提交'})
  assert.equal(changed.journal.conflicts.value,true)
  assert.equal(changed.fields.script_content.value,'其他人提交')
  const conflict = changed.journal.drafts.value.find(d=>d.field==='script_content')
  assert.equal(conflict.value,'版本二')
  changed.journal.choose(conflict,true)
  assert.equal(changed.fields.script_content.value,'版本二')
  assert.equal(changed.journal.conflicts.value,false)
  const shared=setup({...drama,permissions:{collaboration_enabled:true}})
  const held=shared.journal.drafts.value.find(d=>d.field==='description')
  shared.journal.choose(held,true)
  assert.equal(shared.fields.description.value,'故事')
  values.set('lmd_auth_user','{"id":4}')
  assert.equal(setup().journal.drafts.value.length,0)
  first.record('title','another')
  assert.ok(![...values.values()].join('').includes('another'))
})

test('first-episode drafts follow the created project if its append acknowledgement is lost', t=>{
  storage(t)
  const fields = {title:ref(''),description:ref(''),script_content:ref('')}
  const draft=useScriptDrafts(fields,()=>true)
  draft.open(null,null)
  draft.record('script_content','带着走的剧本')
  draft.moveToProject({id:4})
  const next=useScriptDrafts(fields,()=>true)
  next.open(null,null)
  assert.equal(next.drafts.value.length,0)
  next.open({id:4},null)
  assert.equal(next.drafts.value[0].value,'带着走的剧本')
  next.open({id:4},{id:45,episode_number:1,script_content:'带着走的剧本'})
  assert.equal(next.drafts.value.length,0)
})

test('upload resume key binds file digest, user and target, and missing replies do not restart earlier parts', async t=>{
  storage(t)
  const bytes=Buffer.alloc(1024,33)
  const file=new File([bytes],'原视频.mp4')
  assert.equal(useResumableUpload({name:'video.mp4',size:8*1024**2}),true)
  assert.equal(useResumableUpload(file),false)
  assert.equal(useResumableUpload({name:'video.png',size:50*1024**2}),false)
  const sessions=[],indices=[]
  const digest=b=>createHash('sha256').update(b).digest('hex')
  let connectionDown=true,complete=0
  const info={id:'fixture-immutable',total_bytes:file.size,part_size:512,received_bytes:0}
  const client = {
    async post(path,body) {
      if(path.endsWith('/complete')){
        complete++
        if(complete===1) throw networkError()
        return {asset:{id:9}}
      }
      assert.equal(body.sha256,digest(bytes))
      sessions.push(body.client_id)
      return {...info}
    },
    async put(path,data,config) {
      const index=Number(path.split('/').at(-1))
      indices.push(index)
      assert.equal(digest(Buffer.from(data)),config.headers['X-Chunk-SHA256'])
      if(index===1&&connectionDown)throw networkError()
      info.received_bytes=(index+1)*info.part_size
      return {...info}
    },
  }
  await assert.rejects(uploadVideoParts(client,file,{wait:noWait}), /同一视频/)
  connectionDown=false
  const result=await uploadVideoParts(client,file,{wait:noWait})
  assert.equal(result.asset.id,9)
  assert.equal(sessions[0],sessions[1])
  assert.equal(indices.filter(i=>i===0).length,1)
  assert.equal(complete,2)
  info.received_bytes=0
  await uploadVideoParts(client,file,{wait:noWait,drama_id:3})
  assert.notEqual(sessions[0],sessions[2])
})

test('staying offline beyond five waits consumes no protected media probes before reconnect', async () => {
  const handlers = {}
  const doc = { baseURI:'https://test.invalid/', location:{ origin:'https://test.invalid' },
    addEventListener(event, fn) { handlers[event] = fn }, removeEventListener(event) { delete handlers[event] } }
  let waits = 0, probes = 0, loads = 0
  const stop = installMediaRecovery(doc, () => 'session', {
    wait: async () => { waits++ },
    isOffline: () => waits < 8,
    probe: async () => { probes++; assert.equal(waits, 8); return { ok:true } },
  })
  const target = { tagName:'IMG', isConnected:true, get src() { return '/static/still.png' }, set src(value) { loads++ } }
  handlers.error({ target, stopImmediatePropagation() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([waits, probes, loads], [8, 1, 1])
  stop()
})

test('media recovery uses same-origin authenticated media only, restores a seek and ignores a switched session',async()=>{
  const handlers={}
  const doc={baseURI:'https://test.invalid/',location:{origin:'https://test.invalid'},
    addEventListener:(event,fn)=>{handlers[event]=fn},removeEventListener:event=>{delete handlers[event]}}
  let count=0,loads=0,plays=0,token='old',blocked=0
  const stop = installMediaRecovery(doc,()=>token,{wait:noWait,probe:async (src,opts)=>{
    assert.equal(opts.method,'HEAD')
    count++
    return {ok:true,status:200}
  }})
  const video = {tagName:'VIDEO',src:'https://test.invalid/static/clip.mp4',isConnected:true,currentTime:7,paused:false,duration:12,
    addEventListener(event,fn){this[event]=fn},load(){loads++;this.currentTime=0;this.loadedmetadata()},async play(){plays++}}
  const fail=target=>handlers.error({target,stopImmediatePropagation(){blocked++}})
  fail({...video,src:'https://provider.invalid/file.mp4'})
  fail({...video,src:'https://test.invalid/assets/icon.svg'})
  fail(video)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual([blocked,count,loads,plays,video.currentTime],[1,1,1,1,7])
  fail(video)
  assert.equal(blocked,1)
  fail({...video,src:'https://test.invalid/static/other.mp4'})
  token='other'
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(loads,1)
  stop()
  assert.deepEqual(handlers,{})
})
