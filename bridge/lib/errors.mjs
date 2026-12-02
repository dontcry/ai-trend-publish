// 类型化错误体系。对外只暴露规范化结构，不返回堆栈或内部细节。
export class BridgeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export class ValidationError extends BridgeError {
  constructor(message, details = {}) {
    super("VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}

export class SchemaError extends BridgeError {
  constructor(message, details = {}) {
    super("SCHEMA_ERROR", message, details);
    this.name = "SchemaError";
  }
}

export class AuthError extends BridgeError {
  constructor(message, details = {}) {
    super("AUTH_ERROR", message, details);
    this.name = "AuthError";
  }
}

export class MappingError extends BridgeError {
  constructor(message, details = {}) {
    super("MAPPING_ERROR", message, details);
    this.name = "MappingError";
  }
}

export class McpError extends BridgeError {
  constructor(message, details = {}) {
    super("MCP_ERROR", message, details);
    this.name = "McpError";
  }
}

// 告警通道：接口迭代或校验失败时必须显式上报，绝不静默吞掉。
export function createWarner(onWarn) {
  return function warn(code, message, details = {}) {
    const record = { code, message, details, at: new Date().toISOString() };
    if (typeof onWarn === "function") {
      onWarn(record);
    } else {
      // 无注入告警通道时写 stderr，保证不静默。
      console.error("[bridge:warn]", JSON.stringify(record));
    }
    return record;
  };
}
