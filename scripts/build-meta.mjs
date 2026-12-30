// 版本口径，只有这一个地方。
//
// VERSION 是对外语义版本，BUILD 是同一版本线上的构建序号。
// 2026-12-21 从 1.0.0 Build35 修正为 1.1.0 Build35；同日频道大小写热修递增 Build36。
// 对外 Release 标题仍只显示 V1.1.0，Build 仅用于内部诊断与自动更新比较。
//
// dist.mjs 读它注入产物版本，应用内显示的版本也从打包后的 package.json 读
// （buildNumber 字段由 extraMetadata 写进去）。
export const APP_NAME = 'AgentChat';
export const VERSION = '1.1.0';
export const BUILD = 37; // 2026-12-31 GUIDE-01 候选（6458a52，Dot R3 源码通过；本地打包，未发布）
