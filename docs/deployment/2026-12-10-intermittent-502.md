# 线上访问偶发 502

**状态：已复现，根因待确认**<br>
**记录日期：2026-12-10（北京时间）**<br>
**站点：`http://drama.richbest.cn`**

## 用户看到的现象

- 打开项目详情或停留在页面时，会弹出「服务暂时不可用，请稍后重试」。截图中 `/api/v1/billing/me` 多次返回 HTTP `502`，前端统一错误处理会为这类响应显示该文案。
- 创作页的部分 JS、CSS 和图片也出现过 `502`。Logo 失败请求显示浏览器连接到了本机代理 `127.0.0.1:65532`。
- 部分素材图片返回 `404`。这些记录需要用完整 URL 核对素材路径和文件存储。角色提取任务报「未提取到有效角色」则是另一条任务内错误，现有证据未将它与这起访问故障关联。

## 线上复现

使用无 Cookie 的只读 GET，在 Windows 上分别绕过代理和显式走 `127.0.0.1:65532`。首轮在两条路径均取得首页、`/health`、`/ready` 的 HTTP `200`。下表是随后每条路径各四次的复测结果。

| 请求 | 走本机代理 | 直连 |
| --- | --- | --- |
| `/film/158?episode=452` | 3 次 `200`，1 次约 5.00 秒后返回 `502` | 4 次 `200` |
| `/api/v1/billing/me` | 3 次 `401`，1 次约 5.00 秒后返回 `502` | 4 次 `401` |
| `/brand/richi-logo-color.png` | 4 次 `200` | 3 次 `200`，1 次约 8 秒连接超时 |
| `/assets/FilmCreate-9OdrxYfd.css` | 4 次 `200` | 4 次 `200` |

计费接口的 `401` 符合未登录预期。项目页面的 `200` 说明服务返回了 HTML，登录后的项目数据读取和计费接口业务响应未验证。之后专门采集错误响应时，代理路径上的请求恢复到预期状态，未取得现场 `502` 的响应头和正文。

## 浏览器现场证据

- 在 Network 的 Fetch/XHR 列表使用 `status-code:502`，捕获了多条失败请求，其中同名的 `me` 和 `overview` 多次出现。列表包含保留的历史请求，截图无法将这些失败与某次弹窗逐一对应。
- 选中的 `GET /api/v1/billing/me` 返回 `502 Bad Gateway`。浏览器显示的连接对端是 `127.0.0.1:65532`，响应头仅有 `Content-Length: 0`，没有 `Server`、`Via` 或 `X-Request-ID`，也没有响应正文可供定位。
- 浏览器 **Timing** 中，失败的 `me` 请求等待响应 **5.00 秒**，总耗时同样为 **5.00 秒**。排队、阻塞、发送和下载各项均低于 1 毫秒。这与代理路径上命令行复现的约 5 秒一致，优先查代理及其上游的超时日志。浏览器计时无法区分这 5 秒发生在哪一层。
- 浏览器 **Initiator** 调用栈显示 `setInterval → AccountBalanceBadge → account.me → GET /api/v1/billing/me`。源码中的余额组件每 30 秒刷新一次。该后台请求遇到 `502` 后会由全局请求拦截器弹出错误提示，解释了用户停留在页面时仍会看到弹窗。调用栈确认了请求发起方，`502` 的返回层仍需通过日志确定。 [余额刷新逻辑](../../frontweb/src/components/AccountBalanceBadge.vue#L30) · [全局错误提示](../../frontweb/src/utils/request.js#L134)
- 这确认了客户端在代理路径上收到空响应的 `502`。故障时段仍需用代理日志和线上 Nginx 访问日志交叉核对，才能判断代理自行返回了错误，还是转发了上游故障。
- 在项目 158 的素材页（URL 参数 `episode=452`）还捕获了 `POST /api/v1/generation/characters` 返回同样的空响应 `502`，连接对端也是 `127.0.0.1:65532`。这是提交角色提取任务的请求。服务端先创建任务，再在后台执行，因此浏览器收到 `502` 时，任务可能已经创建。重试前宜按发生时间核对该项目的 `character_generation` 任务和相关计费记录。如果项目启用了协作，可按截图中的 `X-Project-Operation` 在 `project_operations` 核对原操作记录及返回的任务 ID。 [提交接口](../../backend-node/src/routes/index.js#L341) · [后台任务创建](../../backend-node/src/services/characterGenerationService.js#L202) · [协作操作记录](../../backend-node/src/middleware/projectOperations.js#L8)

## 当前判断

代理和直连均可访问站点。代理路径复现了两次约 5 秒后返回的 `502`，直连也出现过连接超时。证据支持偶发访问故障，尚未确定 `502` 由本机代理、线上网关或其他中间节点返回，也尚未确定是否涉及应用代码。

按仓库配置，请求由 Nginx 转发到 `minidrama-app:5679`。页面 HTML 和静态资源由 Express 提供。切换为直连可以用来对照排查，直连本身也有超时记录。 [Nginx 配置](../../deploy/nginx-drama-richbest.conf) · [Express 静态资源路由](../../backend-node/src/app.js#L218) · [前端错误提示](../../frontweb/src/utils/request.js#L134)

## 待修复：媒体会话初始化阻塞工具箱首屏

- [ ] 有登录令牌时，前端入口先安装路由，再等待 `POST /api/v1/auth/session-cookie` 结束，随后才调用 `app.mount()`。路由模块可以提前开始加载，但初始 HTML 的 `#app` 为空，等待期间只显示背景。会话请求沿用 Axios 的 600 秒默认超时。余额和音频能力配置在组件挂载后请求，各自影响对应区域。 [入口 HTML](../../frontweb/index.html#L23) · [挂载逻辑](../../frontweb/src/main.js#L51) · [请求超时](../../frontweb/src/utils/request.js#L8) · [工具箱](../../frontweb/src/views/AITools.vue#L50)
- 入口模拟中，无令牌时约 1 ms 调用挂载。媒体会话请求模拟为约 5 秒后返回 502 时，5,007 ms 才调用挂载。这些数据只覆盖入口执行与等待。同期线上无登录态抽测中，`/ai-tools` HTML 返回 200（132 ms），`/health` 返回 200（31 ms），余额接口返回预期的 401（41 ms）。截图保留了历史请求并筛选了 502，现场首屏时间、请求归属和返回 502 的节点仍待核实。
- 修复方向：先显示页面壳和工具目录，将媒体 Cookie 就绪等待限制在依赖它的受保护图片和视频。给会话初始化设置独立的超时和失败恢复，并为路由资源加载提供可见的等待和失败状态。
- 验收：本地模拟会话成功、延迟、502、挂起和 401，记录导航开始、路由模块就绪、目录首次可见以及媒体会话结束的时间。验证延迟、502 和挂起期间目录仍可见且可操作，过期会话能正确转入登录，Cookie 就绪后受保护媒体可正常加载。另测路由模块加载失败与重试。按项目规则执行前端测试、production build 和三档桌面视口实测。

## 我的画布与全能创作请求对照

- 「画布」导航读取 `GET /api/v1/creative-boards`，点击已有画布读取 `GET /api/v1/creative-boards/:id`，新建纯画布提交 `POST /api/v1/creative-boards`。截图选中的是 `POST /api/v1/omni-video-sequences`，当前源码中该请求来自「全能创作」和「新建全能项目」共用的入口。截图开启了 Keep log，需要用单次点击后的 Initiator 核对实际触发方。 [导航](../../frontweb/src/components/ui/AppHeader.vue#L12) · [画布列表](../../frontweb/src/views/CreativeBoardList.vue#L52) · [创建入口](../../frontweb/src/utils/workspaceEntry.js#L26)
- 截图中的 502 对端为本机代理 `127.0.0.1:65532`，响应正文为空。直连只读抽测中，画布页面返回 200（1.14 秒），未登录的画布和序列列表接口均返回预期的 401（分别为 1.05 秒和 0.05 秒）。未重放线上创建请求。该创建接口写入 SQLite 序列和首个镜头，未依赖 AI 供应商；收到 502 时仍需先查是否已创建，再考虑重试。 [创建路由](../../backend-node/src/routes/omniVideo.js#L79) · [序列写入](../../backend-node/src/services/omniSequenceService.js#L87)

### 后续截图与画布加载顺序

- 后续截图的 502 列表显示两条 `me` 和一条 `active`。选中的 `GET /api/v1/billing/me` 再次经本机代理返回空的 502。图片未展开 `active` 的完整地址。因仍筛选 502，无法判断画布详情是否发出或成功。余额组件挂载时读取余额，之后每 30 秒刷新。根组件在路由变更时请求公告。两条路径独立于画布详情加载。 [余额组件](../../frontweb/src/components/AccountBalanceBadge.vue#L49) · [公告加载](../../frontweb/src/App.vue#L22)
- [ ] 待修复。纯画布详情目前先等待 `GET /api/v1/video-model-capabilities`，成功后才读取画布。如果能力接口慢，画布读取也会推迟；如果能力接口失败，画布详情请求不会发出。优先读取并展示已有画布，独立加载能力和交付记录，并为画布详情失败提供明确状态与重试入口。验收时分别模拟能力接口、余额和公告延迟或失败，验证已有画布仍能打开，并检查能力就绪前相关生成操作的状态。 [详情初始化](../../frontweb/src/views/CreativeBoard.vue#L565)

## 待查证据

1. 下次弹窗时，在浏览器 Network 中勾选 **Preserve log**，筛选 `status-code:502`。记录同一次失败的北京时间（精确到秒）、完整 URL、请求耗时、**Response Headers**（重点看 `Server`、`Via`、`X-Request-ID`）和 **Response**。如浏览器未收到 HTTP 状态，补记 Console 中的 `net::ERR_...`。采集时折叠请求头，避免保存 Cookie 或 Authorization。
2. 用同一时间和 URL 对照本机代理日志、线上 Nginx 访问日志和错误日志。若 Nginx 有对应 `502`，核对 upstream 地址及连接错误，再查应用容器日志。如果站点的访问日志已启用且完整，仍查不到对应请求，优先查代理到站点的连接路径。
