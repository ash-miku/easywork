# teambition-oauth-server

Teambition + GitLab OAuth token 兑换/刷新服务（无状态）。持有 APP_SECRET 等机密，plugin（yunqudev）通过本服务完成 OAuth 免登，无需接触机密。

## 端点

| 方法 | 路径                       | 入参                          | 出参                                              |
| ---- | -------------------------- | ----------------------------- | ------------------------------------------------- |
| GET  | /auth/teambition/authorize | `?redirect_uri=`              | `{authorizeUrl}`（拼好的 SSO URL）                |
| POST | /auth/exchange             | `{code}`                      | `{userId, orgId}`                                 |
| GET  | /auth/appToken             | -                             | `{appToken, expire}`                              |
| GET  | /auth/gitlab/authorize     | `?redirect_uri=`              | `{authorizeUrl}`                                  |
| POST | /auth/gitlab/exchange      | `{code, redirectUri}`         | `{accessToken, refreshToken, expiresIn, apiBase}` |
| POST | /auth/gitlab/refresh       | `{refreshToken, redirectUri}` | `{accessToken, expiresIn}`                        |
| GET  | /auth/figma/authorize      | `?redirect_uri=`              | `{authorizeUrl}`                                  |
| POST | /auth/figma/exchange       | `{code, redirectUri}`         | `{accessToken, refreshToken, expiresIn}`          |
| POST | /auth/figma/refresh        | `{refreshToken, redirectUri}` | `{accessToken, expiresIn}`                        |
| GET  | /auth/dingtalk/authorize   | `?redirect_uri=`              | `{authorizeUrl}`                                  |
| POST | /auth/dingtalk/exchange    | `{authCode, redirectUri}`     | `{accessToken, refreshToken, expiresIn}`          |
| POST | /auth/dingtalk/refresh     | `{refreshToken, redirectUri}` | `{accessToken, expiresIn}`                        |
| GET  | /auth/dingtalk/corpToken   | -                             | `{accessToken, expireIn}`                         |
| GET  | /healthz                   | -                             | `{status:"ok"}`                                   |

authorize 端点由客户端 login 时调用（无需本地 appId 配置），appId/appKey 只在服务端 env 持有。

## 部署

```sh
# 构建
pnpm --filter @easywork/teambition-oauth-server build

# Docker
export TB_APP_ID=xxx
export TB_APP_SECRET=xxx
export GITLAB_APP_ID=xxx
export GITLAB_APP_SECRET=xxx
export GITLAB_API_BASE=http://<gitlab-host>
export FIGMA_APP_ID=xxx
export FIGMA_APP_SECRET=xxx
export DINGTALK_APP_KEY=xxx
export DINGTALK_APP_SECRET=xxx
export OAUTH_PUBLIC_URL=http://<broker对外地址>   # 可选，下发给客户端的 broker 地址
export TB_ORG_ID=xxx                        # 可选，随 /auth/exchange 下发的组织 ID
docker compose up -d
```

环境变量：

- **Teambition**：`TB_APP_ID`（必填）、`TB_APP_SECRET`（必填）、`TB_API_BASE`（默认 `https://open.teambition.com/api`）、`TB_ORG_ID`（可选，随 exchange 下发）
- **GitLab**：`GITLAB_APP_ID`、`GITLAB_APP_SECRET`、`GITLAB_API_BASE`（三者都要填才启用 GitLab OAuth，apiBase 随 exchange 下发）
- **Figma**：`FIGMA_APP_ID`、`FIGMA_APP_SECRET`（两者都要填才启用 Figma OAuth）
- **钉钉**：`DINGTALK_APP_KEY`、`DINGTALK_APP_SECRET`（两者都要填才启用钉钉 OAuth）
- **服务**：`PORT`（默认 3001）、`OAUTH_PUBLIC_URL`（可选，`/auth/*` 下发时的 broker 对外地址）

## 开发

- `pnpm test` — 跑 `test/*.test.ts`。
- `pnpm typecheck` — tsc 类型检查。
- `pnpm build` — esbuild 打包到 `dist/`。
