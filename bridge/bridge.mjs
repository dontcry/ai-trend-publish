// TrendPublish × AiToEarn Bridge 主编排（零外部依赖）。
// 承接 rJcMoo / roDD58 / roBaLg / rSQcQp：flowId 幂等与修订重发、YAML 归一与动态 publishAt、
// 平台 schema 校验、账号认证状态硬校验（48001 准入）。
import { createWarner, SchemaError, BridgeError } from "./lib/errors.mjs";
import { makeFlowId, parseFlowId, nextRevision, buildContext, buildItems } from "./lib/flow-id.mjs";
import { normalizeYamlValue, idempotencyFingerprint, computePublishAt, isExpired } from "./lib/publish-at.mjs";
import { validateItems, warnSchemaFailure } from "./lib/schema.mjs";
import { admitAccount, resolveAccountSource } from "./lib/accounts.mjs";

export const MCP_TOOLS = Object.freeze({
  create: "createChannelPublishFlow",
  receipt: "getChannelPublishRecordByFlowId",
  publishNow: "publishChannelTaskNow",
  reschedule: "updateChannelPublishAt",
  cancel: "cancelChannelPublishTask",
  platforms: "listChannelPlatforms",
});

// 回执命中判定：getChannelPublishRecordByFlowId 有实质 payload 即视为已发布。
function receiptFound(result) {
  if (!result || typeof result !== "object") return false;
  if (result.found === false) return false;
  const candidates = [result.record, result.data, result.publishRecord, result.records];
  for (const value of candidates) {
    if (Array.isArray(value) ? value.length > 0 : value && typeof value === "object" && Object.keys(value).length > 0) {
      return true;
    }
  }
  return Boolean(result.flowId || result.id);
}

export class Bridge {
  constructor({
    mcp,
    mapping = new Map(),
    onWarn,
    publishBufferMinutes = 30,
    now = () => new Date(),
  } = {}) {
    if (!mcp || typeof mcp.callTool !== "function") {
      throw new BridgeError("Bridge 需要注入 McpClient（含 callTool）", { field: "mcp" });
    }
    this.mcp = mcp;
    this.mapping = mapping instanceof Map ? mapping : new Map(Object.entries(mapping ?? {}));
    this._onWarn = onWarn; // 裸告警回调，子模块内部各自 createWarner，避免重复包装
    this.warn = createWarner(onWarn);
    this.publishBufferMinutes = publishBufferMinutes;
    this.now = now;
    this._seen = new Set(); // 进程内幂等缓存（回执未及时可见时的二次防线）
  }

  // 从 AiToEarn 拉取账号列表生成映射；不可用时回退手动配置 + 重启硬校验。
  initAccounts({ remoteAccounts } = {}) {
    const source = resolveAccountSource({ remoteAccounts, warn: this._onWarn });
    this.mapping = source.mapping;
    this.accountSourceMode = source.mode;
    return source;
  }

  // 构造items：每账号一次调用，items 恒为 1 项。
  _validateInput(input) {
    const rawItems = input.items ?? buildItems({
      platform: input.platform,
      accountId: input.accountId,
      option: input.option,
    });
    let items;
    try {
      items = validateItems(rawItems, { warn: this._onWarn });
    } catch (error) {
      if (error instanceof SchemaError) warnSchemaFailure(this._onWarn, error, input);
      throw error;
    }
    return items;
  }

  async publish(input = {}) {
    const {
      runId,
      accountId,
      revision = 1,
      content,
      taskId,
      materialGroupId,
      materialId,
      approvedAt,
      publishAt: explicitPublishAt,
    } = input;

    // 1) 平台 schema 校验（别名修正 + 告警）
    const items = this._validateInput(input);
    const item = items[0];
    const resolvedAccountId = accountId ?? item.accountId;

    // 2) 账号认证状态硬校验 / 48001 准入（映射缺失则拒绝，不静默）
    const account = this.mapping.get(resolvedAccountId) ?? {
      accountId: resolvedAccountId,
      platform: item.platform,
      ...(input.account ?? {}),
    };
    admitAccount(account, { warn: this._onWarn });

    // 3) flowId 版本化
    const flowId = makeFlowId({ runId, accountId: resolvedAccountId, revision });

    // 4) 幂等：先查本地已见，再查上游回执；命中则跳过，不产生第二篇。
    if (this._seen.has(flowId)) {
      this.warn("IDEMPOTENT_SKIP_LOCAL", "flowId 已在本地处理，跳过重复提交", { flowId });
      return { status: "skipped", flowId, reason: "duplicate_local" };
    }
    const receipt = await this.mcp.callTool(MCP_TOOLS.receipt, { flowId });
    if (receiptFound(receipt)) {
      this._seen.add(flowId);
      this.warn("IDEMPOTENT_SKIP_REMOTE", "上游回执命中，跳过重复提交", { flowId });
      return { status: "skipped", flowId, reason: "duplicate_remote", receipt };
    }

    // 5) 动态 publishAt：审核通过时刻 + 缓冲；不写死。YAML 类型归一后对比。
    const normalizedContent = normalizeYamlValue(content ?? {});
    const fingerprint = idempotencyFingerprint(normalizedContent);
    const schedule = explicitPublishAt
      ? { publishAt: normalizeYamlValue(explicitPublishAt), overdue: isExpired(explicitPublishAt, this.now()) }
      : computePublishAt({ approvedAt, bufferMinutes: this.publishBufferMinutes, now: this.now() });

    const context = buildContext({ taskId, materialGroupId, materialId, accountId: resolvedAccountId });
    const payload = {
      flowId,
      content: normalizedContent,
      publishAt: schedule.publishAt,
      items,
      context,
    };

    // 6) 提交发布流
    const created = await this.mcp.callTool(MCP_TOOLS.create, payload);
    this._seen.add(flowId);

    // 7) 已过期走 publishChannelTaskNow 补发
    let forcePublished = false;
    if (schedule.overdue) {
      this.warn("PUBLISH_AT_OVERDUE", "publishAt 已过期，改走 publishChannelTaskNow 补发", {
        flowId, publishAt: schedule.publishAt,
      });
      await this.mcp.callTool(MCP_TOOLS.publishNow, { flowId, context });
      forcePublished = true;
    }

    return {
      status: forcePublished ? "published_now" : "scheduled",
      flowId,
      publishAt: schedule.publishAt,
      fingerprint,
      context,
      created,
    };
  }

  // 修订重发：revision 递增生成新 flowId，绕过幂等，新版正常发出。
  async revise(input = {}, previousFlowId) {
    const parsed = parseFlowId(previousFlowId);
    if (!parsed) {
      throw new BridgeError("revise 需要合法的 previousFlowId", { previousFlowId });
    }
    return this.publish({
      ...input,
      runId: input.runId ?? parsed.runId,
      accountId: input.accountId ?? parsed.accountId,
      revision: parsed.revision + 1,
    });
  }
}

export function createBridge(options) {
  return new Bridge(options);
}

export { parseFlowId, nextRevision, makeFlowId, buildItems, buildContext };
export { normalizeYamlValue, idempotencyFingerprint, computePublishAt, isExpired };
export { validateItems, canonicalPlatform, sampleItemsForAllPlatforms, PLATFORMS } from "./lib/schema.mjs";
export { admitAccount, assertCertified, assertMappingAligned, buildAccountMapping, resolveAccountSource } from "./lib/accounts.mjs";
export { McpClient, parseMcpResponse } from "./lib/mcp-client.mjs";
export { BridgeError, ValidationError, SchemaError, AuthError, MappingError, McpError } from "./lib/errors.mjs";
