'use strict';

const path = require('node:path');

// Some Windows builds of the Compact reader decode argv as UTF-8 even
// when the CRT supplied a narrow path in the system code page. Keep the
// engine's working directory and remove the common prefix from that one
// argument. The caller has already verified the original PLE file.
function compactPleArgument(cwd, file) {
  if (!path.isAbsolute(cwd) || !path.isAbsolute(file)) {
    throw new TypeError('请使用引擎工作目录与 PLE 文件的绝对路径');
  }
  const target = path.resolve(file);
  const ascii = /^[\x20-\x7e]+$/;
  const arg = ascii.test(target) ? target : path.relative(cwd, target);
  if (!ascii.test(arg) || path.resolve(cwd, arg) !== target) {
    throw new Error('无法生成 Compact PLE 的 ASCII 路径，请检查引擎和模型目录的共同路径');
  }
  return arg;
}

module.exports = { compactPleArgument };
