// YAML 返回值类型归一 + 动态 publishAt（承接 rvGqYq / roDD58）。
// toYamlTextResult 可能把 publishAt 解析成 Date 对象，幂等对比前统一转字符串，避免误判变更导致重复发布。
import { ValidationError } from "./errors.mjs";

export function normalizeYamlValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeYamlValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = normalizeYamlValue(item);
    }
    return out;
  }
  return value;
}

// 幂等对比用的规范化指纹：同一逻辑内容无论 Date/string 都得到一致结果。
export function idempotencyFingerprint(payload) {
  const normalized = normalizeYamlValue(payload);
  return JSON.stringify(normalized);
}

// 动态计算 publishAt = 审核通过时刻 + 缓冲（默认 30 分钟），不写死。
export function computePublishAt({
  approvedAt,
  bufferMinutes = 30,
  now = new Date(),
} = {}) {
  if (!approvedAt) {
    throw new ValidationError("approvedAt 必填（审核通过时刻）", { field: "approvedAt" });
  }
  if (!Number.isFinite(bufferMinutes) || bufferMinutes < 0) {
    throw new ValidationError("bufferMinutes 必须为非负有限数", { field: "bufferMinutes", value: bufferMinutes });
  }
  const approved = approvedAt instanceof Date ? approvedAt : new Date(approvedAt);
  if (Number.isNaN(approved.getTime())) {
    throw new ValidationError("approvedAt 不是合法时间", { field: "approvedAt", value: String(approvedAt) });
  }
  const scheduled = new Date(approved.getTime() + bufferMinutes * 60 * 1000);
  return {
    publishAt: scheduled.toISOString(),
    overdue: scheduled.getTime() <= new Date(now).getTime(),
  };
}

// 已过期走 publishChannelTaskNow 补发。
export function isExpired(publishAt, now = new Date()) {
  if (!publishAt) return false;
  const target = publishAt instanceof Date ? publishAt : new Date(String(publishAt));
  if (Number.isNaN(target.getTime())) return false;
  return target.getTime() <= new Date(now).getTime();
}
