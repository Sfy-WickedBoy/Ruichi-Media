const response = require('../response');
const toolRuns = require('../services/toolRunService');
const aiConfigs = require('../services/aiConfigService');
const billing = require('../services/billingService');
const turbo22 = require('../services/volcengineTurbo22');
const linkCredit = require('../services/linkCredit');
const { storyBudget } = require('../services/storyGenerationService');
const runners = { script_analysis: toolRuns.executeAnalysis, script_analysis_stream: toolRuns.executeAnalysis,
  script_writing: toolRuns.executeStory, reverse_prompt: toolRuns.executeReverse };

function authorizeTool(db, user, { model: selected, type, tenantId, input, key, dramaId, referenceId }) {
  const scope = tenantId ? { tenant_id: tenantId } : {};
  const config = aiConfigs.listConfigs(db, 'text', scope)
    .find(c => c.is_active && (!linkCredit.isProvider(c) || linkCredit.hasKey(c))
      && (selected ? c.model.includes(selected) && !turbo22.needsApiKey(c, selected) : c.model.length));
  if (!config) throw new Error('未配置此文本模型或当前项目组无权使用');
  const model = selected || (config.model.includes(config.default_model) ? config.default_model : config.model[0]);
  if (turbo22.needsApiKey(config, model)) throw new Error('请先为当前项目组配置火山方舟 API Key');
  const billingKey = config.billing_key || model;
  const meters = billing.activeMeters(db, user, 'text', billingKey, config.provider);
  let maxOutput = 8192;
  if ((turbo22.isDirect(config, model) || linkCredit.isProvider(config)) && type !== 'reverse_prompt') {
    const configured = aiConfigs.configuredMaxTokens(config);
    maxOutput = type === 'script_writing'
      ? Math.max(storyBudget(input).minTokensNeeded, configured || 0)
      : configured || maxOutput;
    if (!Number.isSafeInteger(maxOutput)) throw new Error('请检查集数或模型的最大输出长度');
  }
  const reserve = require('../services/billingUsageService').textReservation(JSON.stringify(input), maxOutput);
  const usage = {};
  if (meters.includes('request')) usage.request = 1;
  if (meters.includes('input_token')) usage.input_token = reserve.input_token;
  if (meters.includes('output_token')) usage.output_token = reserve.output_token;
  if (!Object.keys(usage).length) throw new Error('该文本模型未配置可用计费项');
  const authorization = billing.createAuthorization(db, user, {
    idempotency_key: key, service_type: 'text', model: billingKey, provider_model: model,
    provider: config.provider, config_id: config.id, usage, reference_type: 'tool_run', reference_id: referenceId,
    drama_id: dramaId, source_kind: 'tool_run',
  });
  return { model, authorization };
}

function visibleRun(run, actor) {
  if (!run || Number(run.owner_user_id) === Number(actor.id)) return run;
  return Object.fromEntries(['id', 'drama_id', 'owner_user_id', 'tool_type', 'title', 'model', 'status', 'output', 'streamed_text', 'created_at', 'updated_at'].map(field => [field, run[field]]));
}
function routes(db, log) {
  const sendError=(res,err)=>response.badRequest(res,err.message);
  // Block concurrent continuations without disabling explicit recovery of
  // records left in a non-terminal state by an earlier process.
  const running = new Set();
  function dispatch(fn, id) {
    running.add(id);
    setImmediate(async () => {
      try { await fn(db, log, id); }
      catch (error) { log.error('tool run failed', { id, error: error.message }); }
      finally { running.delete(id); }
    });
  }
  return {
    templates:(req,res)=>{try{response.success(res,toolRuns.templates(db,req.query.tool_type));}catch(e){sendError(res,e)}},
    createTemplate:(req,res)=>{try{response.created(res,toolRuns.createTemplate(db,req.body||{}));}catch(e){sendError(res,e)}},
    updateTemplate:(req,res)=>{try{response.success(res,toolRuns.updateTemplate(db,req.params.id,req.body||{}));}catch(e){sendError(res,e)}},
    list:(req,res)=>{try{response.success(res,toolRuns.list(db,{...req.query,owner_user_id:req.auth.id}).map(run=>visibleRun(run,req.auth)));}catch(e){sendError(res,e)}},
    get:(req,res)=>{const item=toolRuns.get(db,req.params.id,true);return item?response.success(res,visibleRun(item,req.auth)):response.notFound(res,'工具运行不存在')},
    remove:(req,res)=>{try{toolRuns.softDelete(db,req.params.id);response.success(res,{ok:true})}catch(e){sendError(res,e)}},
    restore:(req,res)=>{try{response.success(res,toolRuns.restore(db,req.params.id))}catch(e){sendError(res,e)}},
    execute:(req,res)=>{
      try {
        const body=req.body||{};
        const dramaId=Number(body.drama_id);
        if(!Number.isInteger(dramaId)||dramaId<=0)return response.badRequest(res,'请选择计费归属项目后再运行工具');
        if(!require('../services/projectAccessService').access(db,dramaId,req.auth.id)?.can_edit)return response.notFound(res,'项目不存在');
        const idempotencyKey=String(body.idempotency_key||'').trim();
        if(!idempotencyKey) return response.badRequest(res,'工具运行请求缺少幂等键，请刷新后重试');
        const fn = Object.hasOwn(runners, req.params.type) && runners[req.params.type];
        if(!fn) return response.badRequest(res,'此工具请使用既有图片或视频生成接口');
        const assetIds=(body.assets||[]).map(item=>Number(item.asset_id||item.id)).filter(Boolean);
        if (req.params.type === 'reverse_prompt' && !assetIds.length) return response.badRequest(res, '请选择要反推的素材');
        if(assetIds.length){
          const owned=db.prepare(`SELECT COUNT(*) total FROM assets a LEFT JOIN dramas d ON d.id=a.drama_id WHERE a.id IN (${assetIds.map(()=>'?').join(',')}) AND a.deleted_at IS NULL AND ((a.drama_id IS NULL AND a.owner_user_id=?) OR a.drama_id=?)`).get(...assetIds,req.auth.id,dramaId);
          if(Number(owned.total)!==assetIds.length)return response.notFound(res,'素材不存在或无权访问');
        }
        const tenant=require('../services/tenantService').tenantForUser(db,req.auth.id);
        const input = body.input || body;
        const { run, reused } = db.transaction(() => {
          const { model, authorization } = authorizeTool(db, req.auth, { model: body.model, type: req.params.type, tenantId: tenant?.id, input,
            key: idempotencyKey, dramaId, referenceId: dramaId });
          if (authorization.reused) {
            const existing = db.prepare(`SELECT id FROM tool_runs WHERE billing_authorization_id=? AND owner_user_id=?
              AND drama_id=? AND tool_type=? AND model=? AND deleted_at IS NULL`)
              .get(authorization.authorization_id, req.auth.id, dramaId, req.params.type, model);
            if (!existing) throw new Error('此请求 ID 已使用，请勿重复提交');
            return { run: toolRuns.get(db, existing.id), reused: true };
          }
          return { run: toolRuns.create(db, { tool_type: req.params.type, title: body.title, model,
            language: body.language, input, assets: body.assets || [], owner_user_id: req.auth.id,
            tenant_id: tenant?.id || null, drama_id: dramaId, billing_authorization_id: authorization.authorization_id }) };
        })();
        if (!reused) dispatch(fn, run.id);
        response.created(res,run);
      }catch(e){sendError(res,e)}
    },
    retry(req, res) {
      try {
        const run = toolRuns.get(db, req.params.id, true);
        if (!run || (req.auth.role !== 'admin' && run.owner_user_id !== req.auth.id)) return response.notFound(res, '工具运行不存在');
        if (!Number(run.drama_id)) return response.badRequest(res, '历史工具记录未绑定项目，不能续写计费');
        const tenant = require('../services/tenantService').tenantForUser(db, req.auth.id);
        if ((turbo22.isVersion(run.model) || linkCredit.displayName(run.model)) && Number(run.tenant_id) !== Number(tenant?.id || 0)) {
          return response.badRequest(res, '项目组已变更，请在当前项目组重新选择模型');
        }
        if (running.has(run.id)) return response.badRequest(res, '工具正在运行，请勿重复续写');
        if (run.continuation_count >= 2) return response.badRequest(res, '最多允许两次显式续写');
        const fn = Object.hasOwn(runners, run.tool_type) && runners[run.tool_type];
        if (!fn) return response.badRequest(res, '此工具不支持续写');
        const retried = db.transaction(() => {
          const { authorization } = authorizeTool(db, req.auth, { model: run.model, type: run.tool_type, tenantId: run.tenant_id,
            input: run.input || {}, dramaId: run.drama_id, referenceId: run.id,
            key: `tool-retry:${req.auth.id}:${run.id}:${run.continuation_count + 1}:${require('crypto').randomUUID()}` });
          return toolRuns.retryWithAuthorization(db, run.id, authorization.authorization_id);
        })();
        dispatch(fn, retried.id);
        response.success(res, retried);
      } catch (e) { sendError(res, e); }
    },
    importDrama:(req,res)=>{try{response.created(res,toolRuns.importDrama(db,log,req.params.id,req.body||{}));}catch(e){sendError(res,e)}},
    stream:(req,res)=>{const id=Number(req.params.id);res.setHeader('Content-Type','text/event-stream');res.setHeader('Cache-Control','no-cache');let previous='';const timer=setInterval(()=>{if(req.projectAccess&&!require('../services/projectAccessService').access(db,req.projectAccess.drama_id,req.auth.id)){clearInterval(timer);return res.end()}const run=toolRuns.get(db,id,true);if(!run){res.write('event: error\ndata: {"message":"not found"}\n\n');clearInterval(timer);return res.end()}const text=run.streamed_text||'';if(text.length>previous.length){res.write(`event: delta\ndata: ${JSON.stringify({offset:previous.length,delta:text.slice(previous.length)})}\n\n`);previous=text}res.write(`event: status\ndata: ${JSON.stringify({status:run.status})}\n\n`);if(['completed','failed'].includes(run.status)){clearInterval(timer);res.end()}},500);req.on('close',()=>clearInterval(timer));},
  };
}
module.exports=routes;
