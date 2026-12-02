// MCP 对接验收用例执行器（承接 rHAfk1 / rlESUQ）。
//   node bridge/acceptance.mjs            # 逻辑层验收（mock MCP，零外部依赖）
//   node bridge/acceptance.mjs --live     # 真实联调探测（需 MCP_URL / MCP_TOKEN）
// 真实端到端发布仍需真实账号与凭据；本脚本区分「逻辑验收」与「环境探测」，不混淆结论。
import { writeFileSync } from "node:fs";
import {
  Bridge, McpClient, makeFlowId, admitAccount, AuthError,
} from "./bridge.mjs";

const CERTIFIED = {
  accountId: "acct_wxGzh_1",
  platform: "wxGzh",
  authStatus: "certified",
  brandJson: { persona: "brand-voice" },
  persona: "brand-voice",
};

function makeMcp({ receiptResult = null } = {}) {
  const calls = [];
  return {
    calls,
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === "getChannelPublishRecordByFlowId") return receiptResult;
      return { ok: true, flowId: args.flowId };
    },
  };
}

function newBridge(mcp, warns) {
  return new Bridge({
    mcp,
    mapping: new Map([[CERTIFIED.accountId, CERTIFIED]]),
    onWarn: (w) => warns.push(w),
    now: () => new Date("2026-12-02T11:45:00Z"),
  });
}

const baseInput = {
  runId: "accept_run",
  accountId: CERTIFIED.accountId,
  platform: "wxGzh",
  content: {
    title: "验收标题",
    body: "正文内容",
    media: [{ url: "https://cdn.example.com/1.png", type: "image/png" }],
    cover: "https://cdn.example.com/cover.png",
  },
  approvedAt: "2026-12-02T11:30:00Z",
  taskId: "accept_task",
};

function check(name, condition, detail = {}) {
  return { name, pass: Boolean(condition), detail };
}

// 用例 1：单篇手工打通
async function caseSinglePost() {
  const mcp = makeMcp();
  const warns = [];
  const bridge = newBridge(mcp, warns);
  const result = await bridge.publish(baseInput);
  const created = mcp.calls.find((c) => c.name === "createChannelPublishFlow");
  const receiptCall = mcp.calls.find((c) => c.name === "getChannelPublishRecordByFlowId");
  return {
    id: "1",
    title: "单篇手工打通",
    checks: [
      check("createChannelPublishFlow 已调用", Boolean(created), { flowId: result.flowId }),
      check("content 含 title/body/media/cover", Boolean(created?.args.content?.title && created?.args.content?.body && Array.isArray(created?.args.content?.media) && created?.args.content?.cover)),
      check("items 恒为 1 项且 platform/accountId 合法", created?.args.items?.length === 1 && created.args.items[0].platform === "wxGzh" && Boolean(created.args.items[0].accountId)),
      check("回执查询已发起", Boolean(receiptCall)),
    ],
  };
}

// 用例 2：修订重发
async function caseRevise() {
  const mcp = makeMcp();
  const warns = [];
  const bridge = newBridge(mcp, warns);
  await bridge.publish({ ...baseInput, runId: "revise_run" });
  const revised = await bridge.revise(
    { ...baseInput, runId: "revise_run", content: { ...baseInput.content, title: "修订标题" } },
    "tp:revise_run:acct_wxGzh_1:v1",
  );
  const creates = mcp.calls.filter((c) => c.name === "createChannelPublishFlow");
  return {
    id: "2",
    title: "修订重发",
    checks: [
      check("新 flowId 为 v2", revised.flowId === "tp:revise_run:acct_wxGzh_1:v2", { flowId: revised.flowId }),
      check("新版已发出（第二次 create）", creates.length === 2, { createCount: creates.length }),
      check("新标题进入母版", creates[1]?.args.content?.title === "修订标题"),
    ],
  };
}

// 用例 3：幂等校验
async function caseIdempotency() {
  const mcp = makeMcp({ receiptResult: { record: { flowId: "x", status: "published" } } });
  const warns = [];
  const bridge = newBridge(mcp, warns);
  await bridge.publish({ ...baseInput, runId: "idem_run" });
  const second = await bridge.publish({ ...baseInput, runId: "idem_run" });
  const creates = mcp.calls.filter((c) => c.name === "createChannelPublishFlow");
  return {
    id: "3",
    title: "幂等校验",
    checks: [
      check("重复提交被跳过", second.status === "skipped", { status: second.status, reason: second.reason }),
      check("未产生第二次发布", creates.length === 0, { createCount: creates.length }),
      check("跳过有告警记录，不静默", warns.some((w) => w.code === "IDEMPOTENT_SKIP_LOCAL" || w.code === "IDEMPOTENT_SKIP_REMOTE")),
    ],
  };
}

// 用例 4：48001 未认证订阅号降级路径
async function case48001() {
  const mcp = makeMcp();
  const warns = [];
  const bridge = newBridge(mcp, warns);
  let rejected = false;
  try {
    await bridge.publish({
      ...baseInput,
      runId: "48001_run",
      accountId: "acct_unverified",
      account: { authStatus: "unverified", platform: "wxGzh" },
    });
  } catch (error) {
    rejected = error instanceof AuthError;
  }
  return {
    id: "4",
    title: "48001 未认证订阅号降级",
    checks: [
      check("未认证号被拒绝接入 L4 自动化", rejected),
      check("未调用 createChannelPublishFlow", mcp.calls.every((c) => c.name !== "createChannelPublishFlow")),
      check("降级告警已记录（人工旁路）", warns.some((w) => w.code === "UNCERTIFIED_ACCOUNT_REJECTED")),
    ],
  };
}

// 联调探测（rlESUQ）：listChannelPlatforms 已实测存在；账号列举工具需端到端确认。
async function probeLive() {
  const url = process.env.MCP_URL;
  const token = process.env.MCP_TOKEN;
  if (!url || !token) {
    return { mode: "live", available: false, reason: "缺少 MCP_URL / MCP_TOKEN，未执行真实探测" };
  }
  try {
    const client = new McpClient({ baseUrl: url, token });
    const tools = await client.listTools();
    const names = tools.map((t) => t.name ?? String(t));
    const accountTool = names.find((n) => /account/i.test(n) && /list/i.test(n)) ?? null;
    return {
      mode: "live",
      available: Boolean(accountTool),
      toolCount: names.length,
      listChannelPlatforms: names.includes("listChannelPlatforms"),
      accountListTool: accountTool,
      conclusion: accountTool
        ? "账号列举工具可用 → Bridge 自动拉取方案成立"
        : "未发现账号列举工具 → 回退手动改配置 + 重启 Bridge 硬校验，不阻塞上线",
    };
  } catch (error) {
    return { mode: "live", available: false, reason: `探测失败：${error.message}` };
  }
}

const live = process.argv.includes("--live");
const results = [];

if (!live) {
  for (const fn of [caseSinglePost, caseRevise, caseIdempotency, case48001]) {
    results.push(await fn());
  }
}

const summary = {
  mode: live ? "live-probe" : "mock-logic",
  executedAt: new Date().toISOString(),
  results,
  probe: live ? await probeLive() : {
    mode: "documented",
    listChannelPlatforms: true,
    accountListTool: "待端到端确认（执行 --live 或人工验证）",
    conclusion: "可用→自动拉取；不可用→手动改配置 + 重启硬校验，不阻塞上线",
  },
  note: "mock-logic 仅验证 Bridge 逻辑与告警契约；真实端到端发布需真实账号、凭据与 AiToEarn 服务。",
};

for (const item of results) {
  const failed = item.checks.filter((c) => !c.pass);
  console.log(`${failed.length ? "FAIL" : "PASS"} 用例${item.id} ${item.title}（${item.checks.length - failed.length}/${item.checks.length}）`);
  for (const c of failed) console.log(`   - ${c.name}: ${JSON.stringify(c.detail)}`);
}
console.log(`模式: ${summary.mode} | 总计: ${results.reduce((n, r) => n + r.checks.length, 0)} 项`);
console.log(`联调结论: ${summary.probe.conclusion ?? summary.probe.reason ?? "见 details"}`);

writeFileSync(
  new URL("./acceptance-results.json", import.meta.url),
  JSON.stringify(summary, null, 2),
);

if (results.some((r) => r.checks.some((c) => !c.pass))) process.exitCode = 1;
