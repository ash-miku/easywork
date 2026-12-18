# remote HTTP 传输（实验性，未启用）

> 内部资料：本节不进 npm 包 README。团队默认本地 stdio；以下为按需启用 remote 模式的完整说明。

把 MCP server 部署在共享服务器、宿主以一条 URL 接入（Streamable HTTP，含 MCP 规范 OAuth 2.1 授权：钉钉扫码为主身份源，ewp_ 人员 token 后备）。

## 启用前提

各平台 OAuth 后台为服务器追加回调地址（本地 stdio 已注册的 `127.0.0.1` 回调不动，两模式并存）：

- 钉钉：`http://<host>:3001/oauth/dingtalk/callback`
- Teambition / Figma / GitLab：`http://<host>:3002/callback`（GitLab 为精确匹配，loginId 需迁 query 后注册固定 URL——已知待修）

## 启动（管理员）

```bash
cd apps/teambition-oauth-server && bash deploy/deploy.sh <server> --build   # 构建并部署双镜像
docker compose --profile experimental up -d easywork-mcp                     # 容器默认不启动
```

env：`EASYWORK_TRANSPORT=http`、`EASYWORK_PORT=3002`、`EASYWORK_PUBLIC_URL`、`EASYWORK_BROKER_URL`（须与 broker `OAUTH_PUBLIC_URL` 一致）、`EASYWORK_AUTH_MODE=oauth`（可选 `personal`/`static`/无鉴权）。浏览器类宿主需将其 Origin 加入 `EASYWORK_ALLOWED_ORIGINS`。

broker 侧：`OAUTH_PUBLIC_URL` 写入 `.env`；`DINGTALK_CORP_ID`（可选）限定企业钉钉账号。

## 宿主接入

```bash
codex mcp add easywork --url http://<host>:3002/mcp
# claude mcp add --transport http easywork http://<host>:3002/mcp
```

授权页：钉钉扫码（推荐）或粘贴 ewp_ 人员 token。宿主 OAuth 不兼容时退 `?token=`（personal 档）或本地安装。

## 人员 token 管理（broker 机器本地执行）

```bash
docker exec teambition-oauth-server node dist/tokenCli.js issue <user>   # 明文仅一次可见
docker exec teambition-oauth-server node dist/tokenCli.js revoke <user>  # 删记录+拉黑（≤60s）
docker exec teambition-oauth-server node dist/tokenCli.js deny <user>    # 纯拉黑（钉钉身份）
docker exec teambition-oauth-server node dist/tokenCli.js allow <user>
```

## 语义备忘

- 上游平台凭据按用户隔离存内存、磁盘零凭据；server 重启需重新 login/authorize。
- 协议层 SDK 协商（MCP 2.0 + 历史版本自动降级）；Origin 校验防 DNS rebinding（无效 403）。
- 部署后自检：`tsx scripts/oauth-e2e.ts <broker> <mcp> <ewp_token>`（apps/teambition-oauth-server 下，20 项断言）。
