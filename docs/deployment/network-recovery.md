# 代理与弱网下的请求恢复

适用场景见 [2026-12-10 的故障记录](2026-12-10-intermittent-502.md)。代理路径曾返回空的 502，直连也有超时。仅凭 HTTP 状态无法判断丢包率或定位故障节点。应分别检查浏览器到入口、入口到应用、应用到供应商这三段。

## 出现故障时怎么处理

| 用户看到的现象 | 系统行为和用户操作 |
| --- | --- |
| 打开的编辑器显示断网或连接不稳定 | 保留当前页面。浏览器恢复联网后会验证原会话并尝试同步。也可以点击“重新查询”。身份、权限、余额和参数错误仍由服务端明确处理。 |
| 生成后没有收到任务号 | 先看“查看操作记录”。回执可在刷新后重新查找。已知任务号时点“查询原任务”，只查询已有任务。确认前请勿再次生成。 |
| 任务显示待对账 | 由运营核对原任务、供应商请求号和账本。不要反复点生成或手工释放占款。“已核对，移除提示”仅清除本机提醒，不取消任务、不改变账务。 |
| 打开了未保存的剧本 | 本机草稿按账号、项目、剧集和字段隔离。服务器版本改变后先比较，手动选择并保存。协作正文和梗概沿用协作同步，本机只提供副本供复制。 |
| 分镜历史无法读取 | 保留最近一次可用结果，暂停依赖该历史的生成。点击“刷新分镜历史”或“查询本镜记录”。恢复不会自动重新开始付费流程。 |
| 大视频上传中断 | 等待联网。若刷新过页面或重试用尽，请在原浏览器、原账号和相同上传位置，重新选择相同文件，名称和分类保持一致。 |
| 连首页都打不开 | 此时页面内的恢复逻辑尚未运行。先做只读连通性比较。若代理规则允许且直连更稳定，可只给 `drama.richbest.cn` 配置域名直连，其他软件沿用原策略。应用不会修改系统代理。 |

草稿正文保存在本浏览器的站点存储中。共享设备请在核对保存后清除不需要的草稿。浏览器禁用存储、空间不足或无痕窗口关闭后无法保证跨刷新恢复。HTTP 和 HTTPS 的站点存储相互独立。切换域名、协议、浏览器或设备前，先保存草稿、核对回执并完成上传。操作日志只存操作号、请求摘要和少量元数据，文件内容不会写进浏览器存储。

## 变更范围与兼容性

- 前端在 `networkTransport.js` 和 `networkPolicy.js` 集中处理确认只读的请求。同会话等价请求可合并。单轮读取总预算最多 15 秒，首次遇到断连、超时、不完整 JSON 或 408/502/503/504 时最多补读一次。轮询单独退避。取消、退登和切换账号时丢弃旧结果。网络断开不会主动清空登录态。
- 工作台、详情、剧本、资源、分镜、成片、画布和创意画板分别处理数据恢复。余额、公告、模型能力独立读取。协作 WebSocket 有退避和权限撤销处理。用户编辑的集标题、梗概、正文才进入本机草稿，梗概可携带 `expected_description` 检查旧值。旧调用方省略时维持原接口语义。
- 同一次提交使用稳定的 `X-Client-Operation`。每次 HTTP 尝试都有独立的 `X-Request-ID`。协作操作号和原有 `idempotency_key` 继续使用。新增回执适用于显式携带操作号的受支持 JSON 接口，覆盖项目、画布、分集追加、剧本生成、提取、提示词、资源图、分镜、图片、视频、Omni、合成和部分工具。完整清单由 `submissionJournal.js` 与 `submissionReceipts.js` 的一致性测试约束。鉴权、支付、流式接口及通用 multipart 上传不走此回执中间件。
- 生成提交没有自动重放。怀疑回包丢失时先查 `GET /api/v1/submission-receipts/:id`。仅用户明确再次提交相同内容，且支持该协议的服务明确返回 `RECEIPT_NOT_FOUND`，客户端才会复用原号提交。旧服务普通 404、超时和回执不匹配均保持待确认。新操作号、不同浏览器或主动删除提醒后再次发起的独立操作不保证合并。
- 回执按租户、用户和操作号隔离，绑定方法、地址及规范化请求内容。同号异参返回 409。读取时重验当前项目编辑权限。`recorded` 表示记录了接口响应，是否已经生成成功要看任务状态。`pending` 和 `unconfirmed` 需要继续核对。5xx、无法确认的中间状态和超过 512 KiB 的响应不缓存为可重放结果。服务端回执可能含业务返回内容，数据库和备份按原业务权限保护。
- 新协议的角色图和场景图在短事务中落任务、队列、回执后返回。后台校验账号、租户、项目、资源内容和任务状态，沿用模型权限、价格、预授权、供应商调用与结算。每个受保护的文本或图像预授权只允许一次外发登记。启动时仅恢复尚未领取且仍有效的队列项。已外发却无法确认结果的阶段转待对账，保留原预授权。视频继续使用原有供应商任务号和恢复机制。
- `GET /api/v1/tasks?resource_ids=...` 每批最多 64 个资源标识，按原任务访问范围返回图片和帧提示词的活动任务摘要。道具和分镜数字 ID 可能相同，客户端同时匹配任务类型。普通 `resource_id` 查询保持兼容。首集尚未创建时可以按项目恢复剧本任务。
- 素材库及视频超分入口对支持格式且至少 8 MiB 的视频使用 `/api/v1/media/upload-sessions`。每片 2 MiB，逐片和整文件校验 SHA-256。会话绑定账号、租户、项目、用途、文件摘要和元数据。分片写入并刷盘后才确认偏移，完成登记只执行一次。旧上传路径保留。未完成分片留在私有 `.upload-parts`，不通过静态路由暴露。仅在最终文件可读、长度正确且登记已提交后清理精确匹配的分片文件。
- 新生成图片必须落到可读本地文件，受保护媒体延续原鉴权。浏览器只探测同源受保护媒体，视频恢复后由播放器使用 Range 续读。没有增加公共 API 或私有素材缓存。只沿用已有版本指纹资源的长期缓存。
- 迁移 `98_network_recovery.sql` 仅增表和索引，不回填旧记录。既有用户、旧项目、历史任务、导入文件、已完成媒体、旧账本和旧协议客户端不参与新队列或新外发记录的补建、重放、重算及清理。旧记录仍通过原有列表、详情、历史及恢复逻辑读取。

## 发布顺序与回退

生产环境将 HTTP 和 HTTPS 分配给不同网关时，遵循[独立 HTTPS 入口](independent-https.md)的步骤。下方双监听示例仅适用于同一个网关同时接管两个端口的环境。

1. 确认目标提交、构建产物、入口来源、数据库和存储卷，按现有流程备份。保证数据库与文件位于持久卷，确认磁盘可容纳未完成分片和完成登记时的临时副本。使用项目既有的单活 SQLite 服务部署模式，切换时避免旧进程与新进程同时接管任务。
2. 先升级后端并确认启动迁移完成。检查 `/health`、`/ready`、旧项目/媒体的只读访问和回执接口，再发布对应前端。混用旧后端会缺少回执和续传能力。安装前端依赖使用锁文件，包含使 HTTP 站点也能分块计算摘要的 `@noble/hashes`。
3. 入口模板 `deploy/nginx-drama-richbest.conf` 使用 `http` 上下文中的 `map` 和 `log_format`。核对运行中实际被 include 的文件，检查分片位置 3 MiB 上限、原上传位置、WebSocket、媒体 HEAD 与 Range。入口不自动切换上游重试写入。线上发布需完成目标分支推送、该提交的 CI 和部署工作流，再确认运行版本与健康。单独访问一个健康地址不能代替发布验证。
4. 默认仍使用现有 HTTP。启用 HTTPS 需要有效证书、入口容器内可读取的证书和私钥路径、443 监听与外部路由。可用以下命令在本地生成候选配置，命令仅输出文本。先并行验证 HTTP 和 HTTPS，再评估 `--redirect`。重定向模式保留 HTTP 的 `/health` 和 `/ready`，其余使用 308。还需验证登录 Cookie、协作 wss、历史媒体与客户端旧链接。

```sh
node deploy/render-https-ingress.cjs /etc/nginx/tls/fullchain.pem /etc/nginx/tls/privkey.pem
```

5. 如使用 `deploy/install-prod-ingress`，手动安装与周期收敛服务的 `INGRESS_SOURCE_CONF` 必须一致，防止自愈作业恢复成默认模板。先检查 `--check`、`--dry-run` 与目标环境 `nginx -t`。DNS、证书、CDN 和生产配置需独立授权。任何外部缓存都应绕过 `/api/`、`/static/` 和带身份的响应。
6. 如需回退，先保留独立回执和账单证据，暂停新版新增提交并确认新队列与上传状态。可先回退前端和入口，保留兼容后端查询能力。待新任务处理完成并核实待对账记录后再评估后端回退。保留新增表、历史记录和未完成分片，不批量删除、释放、重提或覆盖数据。

## 值班排查与观测

按同一时段、版本、接口组和请求号对照浏览器、入口和应用。浏览器上报问题只需时间、页面、操作和请求编号，避免提交 Cookie、令牌、剧本、完整请求或签名 URL。

| 证据 | 下一步 |
| --- | --- |
| 浏览器 502，完整入口日志中无对应请求 | 核对日志覆盖、外层网关、DNS、代理节点和线路。比较同一设备同一时段的只读请求。 |
| 入口 502，`upstream_status` 或 `connect_s` 异常 | 核查入口到应用的连接、容器重启、应用日志与资源压力。结合 `header_s`、`upstream_s`、`duration_s` 区分连接、首包与总耗时。 |
| 应用有 `HTTP connection interrupted`，或应用已完成而浏览器未收到 | 沿 `request_id` 核对回程。按 `operation_id` 查询回执、任务和分阶段账务，禁止把写完响应视为用户已经收到。 |
| 任务已受理后出现上游错误 | 通过任务、供应商请求号、预授权和对账记录核实，和用户访问入口的 502 分开统计。 |

统计首次读取的 502 比例和 `read_retry=1` 的结果。样本按时段和接口组统计，入口前丢失的请求无法只靠入口日志计数。以下 SQLite 查询只读，供已获授权的运维在受控环境查看。未完成上传数、待确认回执和对账数需要结合创建时间、正常处理时长、磁盘空间和业务高峰判断。

```sql
SELECT route, count(*) AS unresolved, min(created_at) AS oldest_utc
FROM submission_receipts
WHERE response_json IS NULL
GROUP BY route;

SELECT count(*) AS awaiting_worker, min(created_at) AS oldest_utc
FROM resource_image_queue WHERE claimed_at IS NULL;

SELECT purpose, count(*) AS unfinished, sum(received_bytes) AS confirmed_bytes
FROM media_upload_sessions WHERE result_id IS NULL GROUP BY purpose;

SELECT d.outcome, count(*) AS awaiting_reconciliation
FROM submission_dispatches d
JOIN billing_reconciliation_cases c ON c.authorization_id = d.authorization_id
WHERE c.status = 'pending' GROUP BY d.outcome;

SELECT count(*) AS repeated_settlements FROM (
  SELECT d.authorization_id FROM submission_dispatches d
  JOIN billing_transactions t ON t.authorization_id = d.authorization_id
  WHERE t.type = 'settlement'
  GROUP BY d.authorization_id HAVING count(*) > 1
);
```

## 回归检查

使用独立测试数据库、临时存储和回环模拟供应商。通过项目登录态、HTTP 路由和业务操作号进行集成验证。重点测试位于 `backend-node/test/submission*.test.js`、`resumableUploads.integration.test.js`、`networkTrace.test.js`，以及 `frontweb/test/network*.test.js`、`generationRecovery.test.js` 和 `canvasMediaLoading.test.js`。

测试应注入首次 502、空或截断回包、网关丢弃成功回执、查询中断 30 秒、离线切换、并发重复点击、切换账号、撤销权限、上传中断和进程退出。重启后分别验证未领取、输入已变化、外发未确认和已完成的任务。核对原任务号、外发次数、对账与结算记录，确认旧项目仍可读、已完成媒体仍能登录播放。前端另跑全量测试与生产构建，在 1280×720、1440×900、1920×1080 和窄屏上实际滚动并操作到末项。
