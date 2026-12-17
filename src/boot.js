/**
 * 可变源码的入口：适配层每次加载/热替换都从这里 require 出新的一份模块图。
 */
const path = require("path");
const { Cell } = require("./host/cell.js");
const { JobService } = require("./host/jobs.js");

function createJobs({ dataDir }) {
  return new JobService({ dir: path.join(dataDir, "jobs") });
}

function createCell(options) {
  return new Cell(options);
}

module.exports = { createCell, createJobs };
