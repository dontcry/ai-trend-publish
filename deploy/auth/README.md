# 鉴权打通复现部署（rwnwbZ）

贡献：`8ff19d1 feat(auth): AiToEarn API Key 外部鉴权 + dashboard 免登录 + 只读 key`
状态：源码 1-3 项（define-config.ts / server.ts / trendpublish.config.ts）已在 fork；本目录补齐第 4 项部署编排的可复现交付。

## 已提交的源码改动（核对清单）

1. `src/utils/config/define-config.ts`：`ServerConfig` 与 `ResolvedTrendPublishConfig.server` 增加 `externalAuth{url,timeoutMs}`，解析函数保留字段（默认 timeoutMs=3000）。
2. `src/server.ts`：`verifyRequestAuth` 本地 key 不匹配时把 token 转 `x-api-key` 打探针，**看 body.code===0 放行**（AiToEarn HTTP 恒 200，不能看状态码）；本地兜底保留。
3. `trendpublish.config.docker.example.ts`：`externalAuth.url = http://aitoearn-nginx/api/user/mine`（docker 内网服务名，避免宿主机 IP 不通）。
4. 部署编排：见本目录 `docker-compose.auth.yml`（不污染主 compose，避免无 AiToEarn 环境启动失败）。

## 复现步骤

```bash
git clone https://github.com/dontcry/ai-trend-publish.git
cd ai-trend-publish

# 1. 准备配置（外部鉴权探针已内置默认值）
cp trendpublish.config.docker.example.ts config/trendpublish.config.ts
# 按需设置 SERVER_API_KEY / SERVER_READONLY_KEY / AI_API_KEY 等

# 2. 确保 AiToEarn 的 docker 网络存在且与 trendpublish 共用
docker network inspect aitoearn-network >/dev/null 2>&1 || \
  echo "请先按 AiToEarn 部署文档创建 aitoearn-network"

# 3. 用 override 启动（挂载 fork 中已改好的源码）
docker compose -f docker-compose.yml -f deploy/auth/docker-compose.auth.yml up -d

# 4. 四档验证
LOCAL_KEY=<本地key> AITOEARN_KEY=<AiToEarn签发的key> \
  BASE_URL=http://localhost:8000 bash deploy/auth/verify-auth.sh
```

## 验收标准

- clone fork 后按上文可复现鉴权打通。
- 本地 key 200 / AiToEarn key 200 / bogus 401 / 无 key 401。
- dashboard 免登录（sessionStorage 注入只读 key）：`hasLoginBox:false`、`hasConsole:true`。
- 只读 key 读 200 / 写 403（`-32003`）。

## 残留风险

- 只读 key 是降权而非消除泄露；彻底隐藏需改 HttpOnly Cookie 或一次性 token 换 session。
- 真实端到端联调仍需真实账号与凭据；TrendPublish dry-run 缺 `providers.fetch.firecrawl.apiKey`。
