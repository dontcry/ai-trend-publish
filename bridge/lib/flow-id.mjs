// flowId 版本化与修订重发（承接 rVWBti / rJcMoo 拍板结论）。
// 决策：每账号一次调用、items 恒为 1 项；flowId = tp:{runId}:{accountId}:v{N}。
// context 用 taskId 承载母版关联（materialGroupId / materialId）。
import { ValidationError } from "./errors.mjs";

const FLOW_ID_RE = /^tp:([^:]+):([^:]+):v(\d+)$/;

export function makeFlowId({ runId, accountId, revision = 1 }) {
  if (!runId || typeof runId !== "string") {
    throw new ValidationError("runId 必填且必须为非空字符串", { field: "runId" });
  }
  if (!accountId || typeof accountId !== "string") {
    throw new ValidationError("accountId 必填且必须为非空字符串", { field: "accountId" });
  }
  if (!Number.isInteger(revision) || revision < 1) {
    throw new ValidationError("revision 必须为正整数", { field: "revision", value: revision });
  }
  return `tp:${runId}:${accountId}:v${revision}`;
}

export function parseFlowId(flowId) {
  if (typeof flowId !== "string") return null;
  const match = FLOW_ID_RE.exec(flowId);
  if (!match) return null;
  return { runId: match[1], accountId: match[2], revision: Number(match[3]) };
}

// 修订重发：revision 递增生成新 flowId，绕过幂等，让新版正常发出。
export function nextRevision(flowId) {
  const parsed = parseFlowId(flowId);
  if (!parsed) {
    throw new ValidationError("flowId 格式非法，无法递增 revision", { flowId });
  }
  return makeFlowId({ ...parsed, revision: parsed.revision + 1 });
}

// context 携带 taskId 做母版关联；platform 由 items[0] 承载。
export function buildContext({ taskId, materialGroupId, materialId, accountId } = {}) {
  const context = {};
  if (taskId !== undefined) context.taskId = taskId;
  if (materialGroupId !== undefined) context.materialGroupId = materialGroupId;
  if (materialId !== undefined) context.materialId = materialId;
  if (accountId !== undefined) context.accountId = accountId; // 兼容用 context 承载 accountId 的部署
  return context;
}

// items 保留数组但恒填 1 项，兼容未来切回全矩阵。
export function buildItems({ platform, accountId, option } = {}) {
  if (!platform) throw new ValidationError("items[0].platform 必填", { field: "platform" });
  if (!accountId) throw new ValidationError("items[0].accountId 必填", { field: "accountId" });
  const item = { platform, accountId };
  if (option !== undefined) item.option = option;
  return [item];
}
