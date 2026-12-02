# TrendPublish × AiToEarn Bridge

承接评审落地事项 rJcMoo / roDD58 / roBaLg / rSQcQp / rlESUQ / rHAfk1。
零外部依赖，Node.js 22+ 直接运行；源码与测试位于本目录。

## 拍板决策（已固化在代码中）

- 每账号一次调用，`items` 保留数组但恒填 1 项（兼容未来切回全矩阵）。
- `flowId = tp:{runId}:{accountId}:v{N}`，revision 递增支持修订重发，绕过幂等。
- `context.taskId` 承载母版关联（materialGroupId / materialId）。
- 幂等：提交前查 `getChannelPublishRecordByFlowId`，命中跳过；进程内 `_seen` 作二次防线。
- `publishAt` 动态计算 = 审核通过时刻 + 缓冲（默认 30 分钟）；过期走 `publishChannelTaskNow` 补发。
- YAML 返回值归一：`Date` → ISO 字符串后再做幂等对比，避免误判变更导致重复发布。
- 平台枚举按实测 14 const；`wechat→wxGzh`、`rednote→xhs`；bilibili/pinterest/xhs 必填 option，bilibili 必填 tid。
- 账号准入：未认证订阅号一律拒绝并告警（48001）；brandJson/persona 缺失或不匹配阻断发布。
- 告警不静默：所有跳过/降级/校验失败均通过 `onWarn` 上报，未注入时写 stderr。

## MCP 实测契约

- 入口：`POST /api/unified/mcp`（旧路径 `/api/ai/agent/mcp` 实测 404）。
- 头：`Authorization: Bearer <INTERNAL_TOKEN>` + `Accept: application/json, text/event-stream`（缺 Accept 返回 406）。
- 无 token 返回 401；JWT_SECRET 不能当 token 用。
- 响应兼容 JSON 与 SSE（Streamable HTTP）。

## 文件结构

```
bridge/
  bridge.mjs          主编排 Bridge 类 + 统一导出
  bridge.test.mjs     35 个单元测试（node:test）
  acceptance.mjs      4 个验收用例 + 联调探测（--live）
  acceptance-results.json  最近一次验收结果
  lib/
    errors.mjs        类型化错误 + 告警通道 createWarner
    flow-id.mjs       flowId 生成/解析/递增、context、items
    publish-at.mjs    YAML 归一、幂等指纹、动态 publishAt
    schema.mjs        14 平台 const、别名修正、option 校验
    accounts.mjs      认证状态硬校验、映射对齐、账号源降级
    mcp-client.mjs    McpClient（实测契约）
```

## 运行

```bash
node --test bridge/bridge.test.mjs     # 35/35 单测
node bridge/acceptance.mjs             # 4 验收用例（mock，13/13）
node bridge/acceptance.mjs --live      # 真实联调探测（需 MCP_URL / MCP_TOKEN）
```

## 调用示例

```js
import { Bridge, McpClient } from "./bridge/bridge.mjs";

const mcp = new McpClient({
  baseUrl: "http://aitoearn-server:3002",
  token: process.env.MCP_INTERNAL_TOKEN,
});
const bridge = new Bridge({
  mcp,
  mapping: new Map([[accountId, account]]), // 含 authStatus / brandJson / persona
  onWarn: (w) => logger.warn(w),
  publishBufferMinutes: 30,
});
bridge.initAccounts({ remoteAccounts });   // 自动拉取失败则回退手动配置 + 重启硬校验

const result = await bridge.publish({
  runId, accountId, platform: "wxGzh", revision: 1,
  content: { title, body, media, cover },
  approvedAt, taskId, materialGroupId, materialId,
});
// 修订重发：await bridge.revise(input, result.flowId)
```

## 遗留（需真实环境）

- 真实端到端发布需真实账号、MCP INTERNAL_TOKEN 与 AiToEarn 服务；mock 验收只证明逻辑与契约。
- 账号列举工具需端到端确认；不可用则手动改配置 + 重启 Bridge 硬校验，不阻塞上线。
- TrendPublish dry-run 仍缺 `providers.fetch.firecrawl.apiKey`。
- 图床需 RustFS bucket 公开读，Bridge 上传后取公网 URL 填 media/cover。
