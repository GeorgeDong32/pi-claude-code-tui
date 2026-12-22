import ael
import ael.ref

ael.Operation(ref.component("toolchain"), "run_check") {
    title = "pnpm run check"
    statement = "先跑注释 lint 与源码 lint，再用 `process.execPath` 运行 TypeScript 的 JS 入口做 typecheck；Windows 上没有可执行的 `.bin/tsc`，所以不直接执行它。"
    description = "`scripts/check.mjs`：两个 lint 脚本把 `relative()` 的结果归一为 `/`，路径规则在 Windows 上同样成立；`lint-source.mjs` 还承担 oracle 文件的 `oracle-property-only` 规则。"
    effects = ["blocking"]
    post = ["三者都通过时 exit 0"]
}

ael.Operation(ref.component("toolchain"), "run_bench") {
    title = "bench-runtime / bench-statusline"
    statement = "import 生产模块度量渲染热路径的常驻结构（`node --expose-gc`）与 statusline 布局，只在改了热路径或常驻结构时手动运行。"
    description = "`scripts/bench-runtime.mjs` 跑 ccCall / ccResult / renderStatusRow / 启动头布局；`scripts/bench-statusline.mjs` 跑 renderDefaultStatusline。"
    effects = ["blocking", "allocates"]
}
