#!/usr/bin/env node
/**
 * 离线边界检查（与 apply 里的检查同一份实现）：
 *   node tools/check-boundary.js
 * 退出码 0 = 边界成立，1 = 有违规（逐条打印）。
 */
const path = require("path");
const { checkBoundary } = require("../src/host/boundary.js");

const result = checkBoundary(path.resolve(__dirname, ".."));
if (result.ok) {
  console.log("boundary ok：stage / shell 互不依赖，样式只消费 tokens.css");
} else {
  console.error(result.errors.join("\n"));
  process.exit(1);
}
