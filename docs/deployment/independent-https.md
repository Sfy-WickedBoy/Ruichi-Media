# 短剧平台独立 HTTPS 入口

本部署使用两个已有入口。原 HTTP 站点保留 80 端口。共享 HTTPS 网关按域名选择独立的 `drama.richbest.cn` 证书和站点配置，再通过已有的 `host.docker.internal:10588` 访问短剧后端。网关的默认站点、星辰平台、微信支付回调及其他域名的配置保持原样。无需发布新端口、加入额外 Docker 网络或迁移 DNS。

## 启用前

1. 确认域名的公网解析、端口和 HTTP 站点归属。检查目标网关已映射宿主机别名、只读挂载 `/etc/letsencrypt`、支持 HTTP/2 和 `auth_request`。核对 `/ready`、现有站点、活动任务和容器健康，留存回退点。核对 Certbot 已有适用账户。
2. 仅为新开通双入口的实例在生产环境文件中显式添加 `MINIDRAMA_HTTPS_ORIGIN=https://drama.richbest.cn`，使用规范的源地址，末尾不带斜线。原 HTTP 音频来源配置保持不变。走项目正式发布流程，使后端、HTTP 验证路径与运维文件一起生效。该步骤需要新提交的完整 CI 和生产验收。已有 HTTPS 站点请先评估旧会话再决定是否启用新 Cookie。
3. 检查 HTTP 入口实际加载了与该版本一致的托管模板。证书签发仅使用本站的 HTTP-01 目录，令牌文件位于 HTTP 网关内，校验后删除。没有生产数据或签名链接写入此目录。密钥由服务器上的 Certbot 管理，禁止复制到仓库或验收日志。

## 首次签发与检查

以下步骤需要授权的服务器管理员执行。先确认网关上没有同名站点或他人管理的配置。检查 HTTP 健康后再进行模拟签发和正式签发，已有证书跳过这两步。

```sh
cd /usr/local/lib/richidrama-deploy
./install-prod-ingress --check
./ensure-prod-https --stage
./ensure-prod-https --issue
./ensure-prod-https --apply
./ensure-prod-https --check
./ensure-prod-https --test-renewal
```

应用时只管理 `/etc/nginx/conf.d/minidrama-tls.conf`。写入前比对标识，变更前备份已有托管配置。配置测试通过后平滑重载，再验证受信任的证书、域名、证书指纹、实际应用提交和就绪状态。失败时恢复原文件。手动验证两个站点的公网入口、匿名权限、WebSocket 和媒体读取，不在生产环境发起付费生成。

确认运行正常后，将已验收版本的 `deploy/minidrama-https.conf` 安装到现有服务的 `/etc/systemd/system/minidrama-ingress-ensure.service.d/https.conf`，执行 `systemctl daemon-reload`，再运行现有 `minidrama-ingress-ensure.service` 并检查结果。沿用原有检查周期。服务会核对站点配置和证书，网关重建时重新安装本站配置。仅当证书剩余有效期不足 30 天时检查该证书的续期，每 12 小时最多尝试一次，续期由 Certbot 判断。用 `--test-renewal` 单独验证模拟续期。检查服务日志时应留意续期错误及实际有效期。

## 兼容性和回退

- HTTP 保留原 `lmd_session`，独立 HTTPS 使用 `__Host-lmd_session`，仅允许本站 HTTPS 请求使用相应 Cookie，媒体、登出、找回密码和协作连接遵守相同规则。未启用该选项的部署沿用旧行为。音频入口继续要求原主机、控制台权限与同源校验。认证信息不会跨协议自动复制。
- 用户应先在原页面保存编辑、确认回执和上传，切换至 HTTPS 后重新登录。浏览器按协议隔离本机存储，未保存草稿、未核对提醒和未完成上传不能直接跨协议恢复。本次不启用强制跳转和 HSTS。
- 回退时先撤下本站的服务扩展并重新载入 systemd，再核对镜像、配置和备份。仅处理有相应托管标识的短剧 HTTPS 文件，检查 `nginx -t` 和所有既有站点后平滑重载。对仍有 HTTPS 用户的环境，优先保留可信证书和入口并回到上一份已知良好的站点配置。不得删除共享证书目录、覆盖其他站点或回滚业务数据库。
