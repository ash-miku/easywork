# @easywork/webhook

GitLab MR 合并 → Teambition 任务状态联动服务。

## 功能

- 监听 GitLab Merge Request 合并事件
- 从 MR 标题提取 Teambition 短编号（如 `LTNQ-1234`）
- 自动按任务类型（缺陷/任务）流转到对应状态
- **聚合门**：同一短编号在多个仓库各有 MR 时（前端/后端/parsers 修同一批缺陷），按标题全局搜索未合并 MR——还有 open MR 就只评论等待清单、暂不流转，全部合并后才流转（GitLab 查询失败按无剩余处理，不阻塞流转）
- 从任务 `executorId` 自动获取操作人身份
- 幂等处理（相同 MR 不会重复流转）

## 本地开发

```bash
pnpm install
pnpm --filter @easywork/webhook dev    # 热重载开发
pnpm --filter @easywork/webhook test   # 运行测试
```

配置文件：复制 `config.example.json` 为 `config.local.json` 并填写凭证。

## 部署（Docker）

> 服务器只需安装 Docker，无需 Node.js，不受系统 glibc 版本限制。

### 一键部署

```bash
# 开发机执行（构建 + 上传 + 远程部署）
pnpm --filter @easywork/webhook deploy -- <server>

# 或直接
bash apps/webhook/deploy/deploy.sh <server>

# 强制重新构建镜像
bash apps/webhook/deploy/deploy.sh <server> --build
```

首次部署脚本会提示填写 `config.local.json`，填好后再次执行即可启动。

### 更新部署

```bash
bash apps/webhook/deploy/deploy.sh <server> --build
```

### 卸载

```bash
cd ~/gitlab-webhook
docker compose down
docker rmi gitlab-webhook:0.1.0
cd ~ && rm -rf gitlab-webhook
```

### 运维

```bash
docker compose logs -f          # 实时日志
docker compose restart          # 重启
docker compose ps               # 状态
```

### 配置管理 CLI

> 修改配置后需重启容器生效：`docker compose restart`

`webhook-cli` 已自动注册到 PATH，可在任意目录使用：

```bash
webhook-cli show                                    # 查看全量配置（脱敏）
webhook-cli get teambition.APP_ID                   # 获取单个字段
webhook-cli set teambition.APP_ID xxx               # 设置字段
webhook-cli set requireToken false                  # 设置 boolean
```

> 默认部署目录为 `~/gitlab-webhook`，可通过环境变量 `WEBHOOK_DIR` 覆盖。

### 目录结构

```
~/gitlab-webhook/
  docker-compose.yml
  config.local.json       # 你的配置（挂载进容器）
  data/                   # 幂等记录（挂载进容器，持久化）
```

## 配置说明

配置文件 `config.local.json` 完整字段：

```json
{
  "port": 3000,
  "requireToken": true,
  "gitlab": {
    "webhookSecret": "<GitLab webhook Secret Token>"
  },
  "teambition": {
    "APP_ID": "",
    "APP_SECRET": "",
    "ORG_ID": "",
    "OPERATOR_ID": ""
  },
  "statusNames": {
    "defect": "已修复未打包",
    "task": "开发完成"
  },
  "statusNamesByProject": {
    "<projectId>": { "task": "已完成", "defect": "已修复未打包" }
  },
  "tfsUpdateNote": "MR 已合并，自动流转"
}
```

| 字段                     | 说明                                            |
| ------------------------ | ----------------------------------------------- |
| `port`                   | 监听端口（默认 3000）                           |
| `requireToken`           | 是否校验 `X-Gitlab-Token`（默认 true）          |
| `gitlab.webhookSecret`   | GitLab webhook 配置页设置的 Secret Token        |
| `teambition.APP_ID`      | Teambition Open API 应用 ID                     |
| `teambition.APP_SECRET`  | Teambition Open API 应用密钥                    |
| `teambition.ORG_ID`      | Teambition 组织 ID                              |
| `teambition.OPERATOR_ID` | 可选，默认操作人（任务无 executorId 时回退）    |
| `statusNames.defect`     | 缺陷类型流转目标状态名                          |
| `statusNames.task`       | 任务类型流转目标状态名                          |
| `statusNamesByProject`   | 可选，按 projectId 覆盖状态名，缺省字段回退全局 |
| `tfsUpdateNote`          | 流转时附带的说明文字                            |

> 失败的任务不会阻断其他任务，也不返回 5xx（避免 GitLab 无意义重试）；失败明细在响应体与日志中。

## 可合并状态邮件通知

webhook 在 MR 进入可合并状态（`merge_status === 'can_be_merged'`）时，自动发邮件通知 assignees，作者 cc 抄送。

### 触发条件

- `object_kind === 'merge_request'`
- `action ∈ { update, approved, approval, open, reopen, unapproval }`
- `state === 'opened'`
- `merge_status === 'can_be_merged'`
- 至少 1 个 assignee

> MR 合并事件仍走原有 Teambition 流转逻辑，互不干扰。

### 幂等

按 `mergeable-notify:<projectId>:<mrIid>:<headSha>` 记录，同一 commit SHA 只通知一次；新 push 后 SHA 变化可再次通知。

### 配置

在 `config.local.json` 增加 `email` 段（缺失时特性静默禁用）：

```json
{
  "email": {
    "host": "smtp.qiye.aliyun.com",
    "port": 465,
    "secure": true,
    "user": "gitlab@yunqutech.com",
    "pass": "<客户端专用密码>",
    "from": "GitLab 通知 <gitlab@yunqutech.com>"
  }
}
```

钉钉企业邮箱 SMTP 凭证：

- host: `smtp.qiye.aliyun.com`
- port: `465`（SSL）
- pass: 在 https://qiye.aliyun.com/ 账户安全生成「客户端专用密码」（非登录密码）

## 健康检查

`GET /healthz` → `{ "status": "ok" }`

## 工作流

```
MR 合并
  → 校验 X-Gitlab-Token
  → 判定为 merge 事件 + state=merged
  → 幂等检查（projectId:mrIid:mergeCommitSha）
  → 解析标题 LTNQ-XXXX
  → getTaskDetail（不带 operator）→ 取 executorId
  → 用 executorId 作为操作人：searchScenarioFieldConfig → listTaskTfs → updateTaskTfs
  → 200 + 处理摘要
```

## GitLab 侧配置

项目 Settings → Webhooks：

- URL：`http://<服务器内网IP>:<port>/webhook`
- Trigger：勾选 **Merge request events**
- Secret Token：填写与 `config.local.json` 的 `gitlab.webhookSecret` 一致的值
