// 账号映射认证状态硬校验 / 48001 准入落地（承接 rOXz3v / rrkeDv / rSQcQp）。
// 拍板结论：只接认证号，从源头规避 48001 无群发权限；未认证订阅号一律不接入、不静默。
import { AuthError, MappingError, createWarner } from "./errors.mjs";

const CERTIFIED_STATUSES = new Set(["certified", "verified", "auth", "认证", "已认证"]);

// 微信认证状态硬校验。未认证订阅号拒绝并告警。
export function assertCertified(account, { warn } = {}) {
  const emit = createWarner(warn);
  if (!account || typeof account !== "object") {
    throw new AuthError("账号信息缺失，无法校验认证状态", { account });
  }
  const status = account.authStatus ?? account.certificationStatus ?? account.verifyStatus;
  const certified = CERTIFIED_STATUSES.has(String(status).toLowerCase());

  if (!certified) {
    const detail = {
      accountId: account.accountId,
      platform: account.platform,
      status,
      reason: "48001 无群发权限：未认证订阅号不接入 L4 自动化",
    };
    emit("UNCERTIFIED_ACCOUNT_REJECTED", "未认证订阅号被拒绝接入", detail);
    throw new AuthError("未认证订阅号禁止接入发布矩阵（48001）", detail);
  }
  return account;
}

// brandJson / persona 对齐校验：缺失或不匹配阻断发布并告警。
export function assertMappingAligned(account, { warn } = {}) {
  const emit = createWarner(warn);
  const brandJson = account.brandJson;
  const persona = account.persona;
  const missing = [];
  if (!brandJson || typeof brandJson !== "object" || Object.keys(brandJson).length === 0) {
    missing.push("brandJson");
  }
  if (!persona || (typeof persona !== "object" && typeof persona !== "string")) missing.push("persona");

  // 对齐：brandJson 中的 persona 引用需与账号 persona 一致（若双方都给出）。
  const brandPersona = brandJson && (brandJson.persona ?? brandJson.personaId);
  let mismatch = false;
  if (brandPersona !== undefined && persona !== undefined && brandPersona !== persona) {
    mismatch = true;
  }

  if (missing.length || mismatch) {
    const detail = {
      accountId: account.accountId,
      missing,
      mismatch,
      brandPersona,
      persona,
    };
    emit("MAPPING_MISALIGNED", "账号映射 brandJson/persona 缺失或不匹配，发布阻断", detail);
    throw new MappingError("账号映射未对齐，发布已阻断", detail);
  }
  return account;
}

// 从 AiToEarn 账号列表生成映射表（自动拉取）。
export function buildAccountMapping(accounts = []) {
  const mapping = new Map();
  for (const account of accounts) {
    if (!account || !account.accountId) continue;
    if (mapping.has(account.accountId)) {
      throw new MappingError("账号列表存在重复 accountId", { accountId: account.accountId });
    }
    mapping.set(account.accountId, account);
  }
  return mapping;
}

// 准入：认证状态 + 映射对齐，两项任一失败即阻断。
export function admitAccount(account, { warn } = {}) {
  assertCertified(account, { warn });
  assertMappingAligned(account, { warn });
  return account;
}

// 自动拉取失败时的降级结论：手动改配置 + 重启 Bridge 硬校验，不阻塞上线。
export function resolveAccountSource({ remoteAccounts, warn } = {}) {
  const emit = createWarner(warn);
  if (Array.isArray(remoteAccounts) && remoteAccounts.length > 0) {
    emit("ACCOUNTS_AUTO", "已从 AiToEarn 自动拉取账号列表并生成映射", {
      count: remoteAccounts.length,
    });
    return { mode: "auto", mapping: buildAccountMapping(remoteAccounts) };
  }
  emit("ACCOUNTS_FALLBACK", "账号列表自动拉取不可用，回退手动配置 + 重启 Bridge 硬校验", {
    reason: "remoteAccounts 为空或非数组",
  });
  return { mode: "manual", mapping: new Map() };
}
