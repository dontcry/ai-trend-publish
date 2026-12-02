// Bridge 单元测试：零外部依赖，node --test 直接运行。
// 覆盖 rJcMoo / roDD58 / roBaLg / rSQcQp 及 MCP 实测契约。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  Bridge, McpClient, parseMcpResponse, makeFlowId, parseFlowId, nextRevision,
  buildContext, buildItems, normalizeYamlValue, idempotencyFingerprint,
  computePublishAt, isExpired, validateItems, canonicalPlatform,
  sampleItemsForAllPlatforms, PLATFORMS, admitAccount, assertCertified,
  assertMappingAligned, resolveAccountSource, SchemaError, AuthError,
  MappingError, McpError, ValidationError, BridgeError,
} from "./bridge.mjs";

const CERTIFIED_ACCOUNT = {
  accountId: "acct_wxGzh_1",
  platform: "wxGzh",
  authStatus: "certified",
  brandJson: { persona: "brand-voice" },
  persona: "brand-voice",
};

function makeMcp({ receiptResult = null, createResult = { ok: true } } = {}) {
  const calls = [];
  return {
    calls,
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === "getChannelPublishRecordByFlowId") return receiptResult;
      if (name === "createChannelPublishFlow") return { ...createResult, flowId: args.flowId };
      return { ok: true, ...args };
    },
  };
}

function makeBridge(options = {}) {
  const warns = [];
  const mcp = makeMcp(options.mcp ?? {});
  const bridge = new Bridge({
    mcp,
    mapping: new Map([[CERTIFIED_ACCOUNT.accountId, CERTIFIED_ACCOUNT]]),
    onWarn: (w) => warns.push(w),
    now: () => new Date("2026-12-02T11:45:00Z"),
    ...options.bridge,
  });
  return { bridge, mcp, warns };
}

// ---------- flowId 幂等与修订重发（rJcMoo） ----------
test("flowId 格式为 tp:{runId}:{accountId}:v{N}", () => {
  assert.equal(makeFlowId({ runId: "run_1", accountId: "acct_1" }), "tp:run_1:acct_1:v1");
  assert.equal(makeFlowId({ runId: "run_1", accountId: "acct_1", revision: 3 }), "tp:run_1:acct_1:v3");
});

test("makeFlowId 拒绝非法参数", () => {
  assert.throws(() => makeFlowId({ accountId: "a" }), ValidationError);
  assert.throws(() => makeFlowId({ runId: "r", revision: 0 }), ValidationError);
});

test("parseFlowId 往返一致", () => {
  assert.deepEqual(parseFlowId("tp:run_1:acct_1:v2"), { runId: "run_1", accountId: "acct_1", revision: 2 });
  assert.equal(parseFlowId("bad"), null);
});

test("nextRevision 递增 revision 生成新 flowId", () => {
  assert.equal(nextRevision("tp:run_1:acct_1:v2"), "tp:run_1:acct_1:v3");
  assert.throws(() => nextRevision("bad"), ValidationError);
});

test("buildContext 携带 taskId 与母版关联", () => {
  const ctx = buildContext({ taskId: "task_9", materialGroupId: "mg_1", materialId: "m_1" });
  assert.deepEqual(ctx, { taskId: "task_9", materialGroupId: "mg_1", materialId: "m_1" });
});

test("buildItems 恒返回单元素数组", () => {
  const items = buildItems({ platform: "wxGzh", accountId: "acct_1" });
  assert.equal(items.length, 1);
  assert.equal(items[0].platform, "wxGzh");
});

// ---------- YAML 归一与动态 publishAt（roDD58） ----------
test("normalizeYamlValue 把 Date 转 ISO 字符串", () => {
  const d = new Date("2026-12-02T12:00:00Z");
  assert.equal(normalizeYamlValue(d), "2026-12-02T12:00:00.000Z");
});

test("normalizeYamlValue 递归处理对象与数组", () => {
  const input = { at: new Date("2026-12-02T12:00:00Z"), list: [new Date("2026-01-01T00:00:00Z")] };
  const out = normalizeYamlValue(input);
  assert.equal(typeof out.at, "string");
  assert.equal(out.list[0], "2026-01-01T00:00:00.000Z");
});

test("幂等指纹对 Date/string 归一后一致", () => {
  const a = idempotencyFingerprint({ publishAt: new Date("2026-12-02T12:00:00Z") });
  const b = idempotencyFingerprint({ publishAt: "2026-12-02T12:00:00.000Z" });
  assert.equal(a, b);
});

test("computePublishAt 默认审核通过时刻 + 30 分钟", () => {
  const { publishAt, overdue } = computePublishAt({
    approvedAt: "2026-12-02T11:30:00Z",
    now: new Date("2026-12-02T11:40:00Z"),
  });
  assert.equal(publishAt, "2026-12-02T12:00:00.000Z");
  assert.equal(overdue, false);
});

test("computePublishAt 自定义缓冲且可判定过期", () => {
  const { publishAt, overdue } = computePublishAt({
    approvedAt: "2026-12-02T11:00:00Z",
    bufferMinutes: 5,
    now: new Date("2026-12-02T12:00:00Z"),
  });
  assert.equal(publishAt, "2026-12-02T11:05:00.000Z");
  assert.equal(overdue, true);
});

test("isExpired 判定过期与未过期", () => {
  assert.equal(isExpired("2026-12-02T11:00:00Z", new Date("2026-12-02T12:00:00Z")), true);
  assert.equal(isExpired("2026-12-03T11:00:00Z", new Date("2026-12-02T12:00:00Z")), false);
});

// ---------- 平台 schema 校验与告警（roBaLg） ----------
test("平台别名 wechat→wxGzh、rednote→xhs 被修正", () => {
  assert.equal(canonicalPlatform("wechat"), "wxGzh");
  assert.equal(canonicalPlatform("rednote"), "xhs");
  const warns = [];
  const items = validateItems([{ platform: "wechat", accountId: "a" }], { warn: (w) => warns.push(w) });
  assert.equal(items[0].platform, "wxGzh");
  assert.ok(warns.some((w) => w.code === "PLATFORM_ALIAS_FIXED"));
});

test("14 平台各构造一条合法样例通过校验", () => {
  const items = sampleItemsForAllPlatforms();
  assert.equal(items.length, 14);
  for (const item of items) {
    assert.doesNotThrow(() => validateItems([item]));
  }
  assert.equal(PLATFORMS.length, 14);
});

test("非法平台枚举被拦截并抛 SchemaError", () => {
  assert.throws(() => validateItems([{ platform: "weibo", accountId: "a" }]), SchemaError);
});

test("bilibili 缺 tid 被拦截", () => {
  assert.throws(() => validateItems([{ platform: "bilibili", accountId: "a", option: {} }]), SchemaError);
  assert.doesNotThrow(() => validateItems([{ platform: "bilibili", accountId: "a", option: { tid: 1 } }]));
});

test("pinterest / xhs 缺 option 被拦截", () => {
  assert.throws(() => validateItems([{ platform: "pinterest", accountId: "a" }]), SchemaError);
  assert.throws(() => validateItems([{ platform: "xhs", accountId: "a" }]), SchemaError);
});

test("多个 items 告警并折叠为 1 项", () => {
  const warns = [];
  const items = validateItems([
    { platform: "wxGzh", accountId: "a" },
    { platform: "douyin", accountId: "b" },
  ], { warn: (w) => warns.push(w) });
  assert.equal(items.length, 1);
  assert.ok(warns.some((w) => w.code === "ITEMS_MULTI_COLLAPSED"));
});

// ---------- 账号认证状态硬校验 / 48001 准入（rSQcQp） ----------
test("未认证订阅号被拒绝并告警", () => {
  const warns = [];
  assert.throws(() => assertCertified({
    accountId: "a", platform: "wxGzh", authStatus: "unverified",
  }, { warn: (w) => warns.push(w) }), AuthError);
  assert.ok(warns.some((w) => w.code === "UNCERTIFIED_ACCOUNT_REJECTED"));
});

test("brandJson/persona 缺失阻断发布", () => {
  const warns = [];
  assert.throws(() => assertMappingAligned({
    accountId: "a", authStatus: "certified", brandJson: {}, persona: "x",
  }, { warn: (w) => warns.push(w) }), MappingError);
  assert.ok(warns.some((w) => w.code === "MAPPING_MISALIGNED"));
});

test("brandJson/persona 不匹配阻断发布", () => {
  assert.throws(() => assertMappingAligned({
    accountId: "a", brandJson: { persona: "A" }, persona: "B",
  }), MappingError);
});

test("账号映射自动拉取与手动回退", () => {
  const warns = [];
  const auto = resolveAccountSource({ remoteAccounts: [CERTIFIED_ACCOUNT], warn: (w) => warns.push(w) });
  assert.equal(auto.mode, "auto");
  assert.equal(auto.mapping.get(CERTIFIED_ACCOUNT.accountId), CERTIFIED_ACCOUNT);
  const fallback = resolveAccountSource({ remoteAccounts: [], warn: (w) => warns.push(w) });
  assert.equal(fallback.mode, "manual");
  assert.ok(warns.some((w) => w.code === "ACCOUNTS_FALLBACK"));
});

test("admitAccount 对认证且对齐账号放行", () => {
  assert.doesNotThrow(() => admitAccount(CERTIFIED_ACCOUNT));
});

// ---------- MCP 实测契约 ----------
test("McpClient 带 Bearer 与 Accept 头，指向 /api/unified/mcp", async () => {
  const seen = [];
  const client = new McpClient({
    baseUrl: "http://aitoearn-server:3002",
    token: "internal-token",
    fetchImpl: async (url, opts) => {
      seen.push({ url, opts });
      return {
        status: 200,
        ok: true,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }),
      };
    },
  });
  await client.listTools();
  assert.equal(seen[0].url, "http://aitoearn-server:3002/api/unified/mcp");
  assert.equal(seen[0].opts.headers.Authorization, "Bearer internal-token");
  assert.equal(seen[0].opts.headers.Accept, "application/json, text/event-stream");
});

test("McpClient 无 token 时快速失败", () => {
  assert.throws(() => new McpClient({}), McpError);
});

test("MCP 401 / 406 映射为明确错误", async () => {
  for (const status of [401, 406]) {
    const client = new McpClient({
      token: "t",
      fetchImpl: async () => ({ status, ok: false, text: async () => "" }),
    });
    await assert.rejects(() => client.listTools(), (e) => e instanceof McpError && e.message.includes(String(status)));
  }
});

test("parseMcpResponse 兼容 JSON 与 SSE", () => {
  const json = '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}';
  assert.deepEqual(parseMcpResponse(json).result, { ok: true });
  const sse = `event: message\ndata: ${json}\n\n`;
  assert.deepEqual(parseMcpResponse(sse).result, { ok: true });
});

// ---------- Bridge 端到端编排 ----------
test("Bridge publish 成功排期，flowId 与 context 正确", async () => {
  const { bridge, mcp } = makeBridge();
  const result = await bridge.publish({
    runId: "run_1", accountId: CERTIFIED_ACCOUNT.accountId, platform: "wxGzh",
    content: { title: "T", body: "B", media: [], cover: "" },
    approvedAt: "2026-12-02T11:30:00Z", taskId: "task_9",
  });
  assert.equal(result.status, "scheduled");
  assert.equal(result.flowId, "tp:run_1:acct_wxGzh_1:v1");
  assert.equal(result.context.taskId, "task_9");
  const created = mcp.calls.find((c) => c.name === "createChannelPublishFlow");
  assert.equal(created.args.items.length, 1);
  assert.equal(created.args.publishAt, "2026-12-02T12:00:00.000Z");
});

test("幂等：重复提交被本地跳过，不发第二篇", async () => {
  const { bridge, mcp, warns } = makeBridge();
  const input = {
    runId: "run_2", accountId: CERTIFIED_ACCOUNT.accountId, platform: "wxGzh",
    content: { title: "T", body: "B", media: [], cover: "" },
    approvedAt: "2026-12-02T11:30:00Z",
  };
  await bridge.publish(input);
  const second = await bridge.publish(input);
  assert.equal(second.status, "skipped");
  assert.equal(second.reason, "duplicate_local");
  assert.equal(mcp.calls.filter((c) => c.name === "createChannelPublishFlow").length, 1);
  assert.ok(warns.some((w) => w.code === "IDEMPOTENT_SKIP_LOCAL"));
});

test("幂等：上游回执命中时跳过", async () => {
  const { bridge, mcp } = makeBridge({ mcp: { receiptResult: { record: { flowId: "x", status: "published" } } } });
  const result = await bridge.publish({
    runId: "run_3", accountId: CERTIFIED_ACCOUNT.accountId, platform: "wxGzh",
    content: { title: "T", body: "B", media: [], cover: "" },
    approvedAt: "2026-12-02T11:30:00Z",
  });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "duplicate_remote");
  assert.equal(mcp.calls.some((c) => c.name === "createChannelPublishFlow"), false);
});

test("修订重发生成新 flowId 并发出新版", async () => {
  const { bridge, mcp } = makeBridge();
  const base = {
    accountId: CERTIFIED_ACCOUNT.accountId, platform: "wxGzh",
    content: { title: "新版", body: "B2", media: [], cover: "" },
    approvedAt: "2026-12-02T11:30:00Z",
  };
  await bridge.publish({ ...base, runId: "run_4" });
  const revised = await bridge.revise(base, "tp:run_4:acct_wxGzh_1:v1");
  assert.equal(revised.status, "scheduled");
  assert.equal(revised.flowId, "tp:run_4:acct_wxGzh_1:v2");
  assert.equal(mcp.calls.filter((c) => c.name === "createChannelPublishFlow").length, 2);
});

test("publishAt 过期走 publishChannelTaskNow 补发", async () => {
  const { bridge, mcp, warns } = makeBridge();
  const result = await bridge.publish({
    runId: "run_5", accountId: CERTIFIED_ACCOUNT.accountId, platform: "wxGzh",
    content: { title: "T", body: "B", media: [], cover: "" },
    publishAt: "2026-12-01T00:00:00Z",
  });
  assert.equal(result.status, "published_now");
  assert.ok(mcp.calls.some((c) => c.name === "publishChannelTaskNow"));
  assert.ok(warns.some((w) => w.code === "PUBLISH_AT_OVERDUE"));
});

test("账号认证失败时发布被阻断且不调用 create", async () => {
  const { bridge, mcp, warns } = makeBridge();
  await assert.rejects(() => bridge.publish({
    runId: "run_6", accountId: "acct_unknown", platform: "wxGzh",
    content: { title: "T", body: "B", media: [], cover: "" },
    account: { authStatus: "unverified" },
    approvedAt: "2026-12-02T11:30:00Z",
  }), AuthError);
  assert.equal(mcp.calls.some((c) => c.name === "createChannelPublishFlow"), false);
  assert.ok(warns.some((w) => w.code === "UNCERTIFIED_ACCOUNT_REJECTED"));
});

test("错误对象规范化为稳定结构，不泄露堆栈", () => {
  const err = new SchemaError("非法平台", { platform: "weibo" });
  const json = err.toJSON();
  assert.deepEqual(json, { code: "SCHEMA_ERROR", message: "非法平台", details: { platform: "weibo" } });
  assert.equal(JSON.stringify(json).includes("stack"), false);
});

test("Bridge 缺少 McpClient 时快速失败", () => {
  assert.throws(() => new Bridge({}), BridgeError);
});
