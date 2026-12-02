// 平台 option schema 校验与失败告警（承接 rBxY1I / roBaLg）。
// 依据 listChannelPlatforms 实测：14 个平台 const；每项必填 platform + accountId；
// bilibili / pinterest / xhs 额外必填 option（bilibili 必填 tid 分区 ID）。
import { SchemaError, createWarner } from "./errors.mjs";

export const PLATFORMS = Object.freeze([
  "bilibili", "youtube", "wxGzh", "facebook", "instagram", "threads",
  "pinterest", "tiktok", "douyin", "twitter", "KWAI", "linkedin", "xhs", "wxSph",
]);

// 方案示例里的 wechat / rednote 不是合法枚举 → 公众号用 wxGzh，小红书用 xhs。
export const PLATFORM_ALIASES = Object.freeze({
  wechat: "wxGzh",
  rednote: "xhs",
  xiaohongshu: "xhs",
  weixin: "wxGzh",
  bilibili_: "bilibili",
});

// 这三个平台额外必填 option；bilibili 还必填 tid 分区 ID。
const OPTION_REQUIRED = Object.freeze({
  bilibili: ["tid"],
  pinterest: [],
  xhs: [],
});

export function canonicalPlatform(platform) {
  if (typeof platform !== "string") return platform;
  const trimmed = platform.trim();
  return PLATFORM_ALIASES[trimmed] ?? trimmed;
}

// 单个 items[] 项校验。修正别名后校验，失败抛 SchemaError（由调用方告警，不静默）。
export function validateItem(rawItem, { index = 0, warn } = {}) {
  const emit = createWarner(warn);
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    throw new SchemaError(`items[${index}] 必须是对象`, { index, value: rawItem });
  }

  const originalPlatform = rawItem.platform;
  const platform = canonicalPlatform(originalPlatform);

  if (originalPlatform !== platform) {
    emit("PLATFORM_ALIAS_FIXED", `平台枚举 ${originalPlatform} 已修正为 ${platform}`, {
      index, originalPlatform, platform,
    });
  }

  if (!PLATFORMS.includes(platform)) {
    throw new SchemaError(`非法平台枚举: ${originalPlatform}`, {
      index, platform: originalPlatform, allowed: PLATFORMS,
    });
  }
  if (!rawItem.accountId || typeof rawItem.accountId !== "string") {
    throw new SchemaError(`items[${index}].accountId 必填且为非空字符串`, {
      index, field: "accountId", value: rawItem.accountId,
    });
  }

  const item = { ...rawItem, platform };
  if (Object.prototype.hasOwnProperty.call(OPTION_REQUIRED, platform)) {
    const option = rawItem.option;
    if (!option || typeof option !== "object" || Array.isArray(option)) {
      throw new SchemaError(`${platform} 必须提供 option 对象`, { index, platform, field: "option" });
    }
    for (const key of OPTION_REQUIRED[platform]) {
      if (option[key] === undefined || option[key] === null || option[key] === "") {
        throw new SchemaError(`${platform}.option.${key} 必填`, { index, platform, field: `option.${key}` });
      }
    }
  }
  return item;
}

// 整批 items 校验：恒返回规范化后的单元素数组（每账号一次调用）。
export function validateItems(items, { warn } = {}) {
  const emit = createWarner(warn);
  if (!Array.isArray(items) || items.length < 1) {
    throw new SchemaError("items[] 必填且 minItems=1", { field: "items", value: items });
  }
  if (items.length !== 1) {
    emit("ITEMS_MULTI_COLLAPSED", "检测到多个 items，按每账号一次调用策略只取第 1 项", {
      received: items.length,
    });
  }
  return [validateItem(items[0], { index: 0, warn })];
}

// 接口迭代导致校验失败时告警不静默：由 Bridge 在捕获 SchemaError 时调用。
export function warnSchemaFailure(warn, error, rawPayload) {
  const emit = createWarner(warn);
  emit("SCHEMA_VALIDATION_FAILED", "平台参数校验失败（疑似上游接口迭代）", {
    code: error.code,
    message: error.message,
    details: error.details,
    rawPayloadKeys: rawPayload && typeof rawPayload === "object" ? Object.keys(rawPayload) : [],
  });
}

// 14 平台各构造一条合法样例，供验收用例使用。
export function sampleItemsForAllPlatforms() {
  return PLATFORMS.map((platform) => {
    const item = { platform, accountId: `acct_${platform}` };
    if (Object.prototype.hasOwnProperty.call(OPTION_REQUIRED, platform)) {
      item.option = platform === "bilibili" ? { tid: 1 } : {};
    }
    return item;
  });
}
