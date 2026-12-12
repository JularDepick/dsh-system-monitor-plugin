/*
 * tsdown 构建配置
 *
 * 两份配置:服务端 bundle(ESM + 类型)与客户端 bundle
 * (CJS 包装为 window.__ModuleLoader__.load,产物 dist/client.js)。
 * 构建产物输出到 dist/;pack tarball 由 postpack 归位到 release/。
 * 客户端构建链约定遵循 docs/dsh-web-tab-experience.md。
 * 作者:JularDepick
 */

import { defineConfig } from 'tsdown'

/**
 * 客户端产物的外部化清单(运行时由宿主模块系统提供,一律不进 bundle)。
 * 只列产物真正 value-import 的包:当前只有 react, react/jsx-runtime
 * 与 @deepseek-ai/dsh-client-ui-primitives 三个 require,多列未引用的包
 * 不会改变产物,却会让清单与规范(只列真实 value-import)不一致。
 * 三个 require 的解析方式在两代宿主里都成立,故同一份客户端产物可用:
 *   0.2.2 及更早:宿主前端冻结一份十一项静态模块表(react 系列与 primitives 都在表内);
 *   0.3.0-rc.1 起:静态表收窄为 cordis, zod, @deepseek-ai/dsh-client-store 三项,
 *     react 系列由 immediately 行 @deepseek-ai/dsh-client-ui-react 以 provides 提供,
 *     primitives 本身是一条包行(行名即包名),故裸包名 require 仍解析到它的客户端面;
 *     primitives 属于基线之外的行,已按清单字段 dsh.client.external 声明,宿主据此排定到达顺序
 */
const PLATFORM_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  '@deepseek-ai/dsh-client-ui-primitives',
]

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm'],
    target: 'node20',
    dts: true,
    clean: true,
  },
  {
    entry: ['src/client/index.tsx'],
    format: ['cjs'],
    platform: 'browser',
    target: 'es2022',
    dts: false,
    outputOptions: { entryFileNames: 'client.js' },
    deps: { neverBundle: PLATFORM_EXTERNALS },
    // CJS 前奏必须落在 factory 体内:放在脚本顶层会让 var 声明落到页面全局,
    // 把 window.module / window.exports 换成本插件的导出对象,并依赖宿主同步执行工厂
    banner: 'window.__ModuleLoader__.load({ id: "dsh-system-monitor-plugin", factory: (require) => { var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
])