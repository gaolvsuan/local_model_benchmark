# Windows 下的 Compact PLE 路径

如果工作台能找到 Compact 权重，但引擎日志出现 `PLE open: DirectFile: cannot open … (error 3)`，先核对 `--ple-gguf` 指向的文件及其大小。旧版 Windows 读取器可能将系统代码页传入的路径按 UTF-8 解码，导致含中文的路径无法打开。

## 工作台接入

在 `05_Benchmark` 目录运行 `node scripts/integrate.cjs`，然后重新启动工作台。已有集成也可以重复执行。脚本会检查同级工作台的 `src/compact.cjs`，旧工作台没有这个模块时直接跳过。运行 `node scripts/integrate.cjs --remove` 会一并撤销这项修改。仅移走评测目录时，已接入的工作台仍可自行生成相对路径。

保留工作台原有的主权重、PLE 文件、分词器检查及引擎工作目录。生成启动参数时，将 PLE 的绝对路径传给 [compactPleArgument](../src/compact-path.cjs)。下面的示例从同级工作台的 `src/compact.cjs` 调用这个函数。

```js
const { compactPleArgument } = require('../../05_Benchmark/src/compact-path.cjs');
const cwd = path.dirname(exe);
const pleArg = compactPleArgument(cwd, ple);
const args = ['--model', main, '--ple-gguf', pleArg, '--max-ctx', String(ctx), '--kv', 'int8'];
```

启动子进程时以参数数组传入 `args`，并将 `cwd` 传为工作目录。纯 ASCII 的 PLE 绝对路径保持不变。引擎目录与 PLE 路径共享中文前缀时，函数会计算相对路径，并确认它能还原到原文件。工作台的模型清单、计分记录和磁盘文件均保持原样。

如果相对路径仍含非 ASCII 字符，函数会报错。此时应核对引擎与模型目录布局，以及引擎是否支持 Unicode 文件路径。独立服务只连接已启动的模型，需在对应的启动器里处理这项兼容性问题。

## 离线验证

运行 `node --test tests/v6-compact.cjs`，测试会在临时中文目录中创建一个小文件，并从子进程按相对路径读取。此项验证不调用推理引擎，也不需要下载模型。真实模型的启动状态以引擎健康检查为准。
