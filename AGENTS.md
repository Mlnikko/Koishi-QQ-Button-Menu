# QQ Button Menu 开发指引

插件独立提供 QQ 菜单和 `ctx.qqButtonMenu` 服务。Bridge 通过 Provider 接入。保留无 Bridge、无 Console、无数据库的运行路径。固定参数操作优先接 Koishi 指令，动态分类与状态优先接现有 Provider。

## 按改动找入口

| 行为 | 代码 | 重点测试 |
| --- | --- | --- |
| 命令注册、服务、裸 @、Console 生命周期 | `index.cjs` | `test/registration.test.cjs`、`test/qq-button-menu.test.cjs` |
| 指令发现、解析、字段挂载、过滤与写回 | `lib/commands.cjs` | `test/integration.test.cjs`，对照手输和点击 |
| 分组、状态、按钮选择 | `lib/controller.cjs` | `test/provider.test.cjs`、`test/integration.test.cjs` |
| 键盘、回执、去重、被动回复与横幅 | `lib/qq.cjs`、`lib/banner.cjs` | `test/passive.test.cjs`、`test/qq-button-menu.test.cjs` |
| 布局覆盖、按钮 ID 和旧数据 | `lib/store.cjs` | `test/store.test.cjs` |
| 控制台编辑与预览 | `client/index.js` | `test/client.test.cjs`，包含跨页面保存和预览与 QQ 键盘的对照测试 |

## 保持兼容

- 服务端直接加载 CommonJS，控制台使用 ESM。公开字段同步检查配置 Schema、`index.d.ts`、存储校验、编辑器读写和 README。新增运行时文件后检查 `package.json` 的 `files`。
- 菜单发起者和实际点击者可能不同。分开验证菜单访问、Provider 业务权限和目标指令权限。群内文字公开，管理员操作仅走可复核身份的回调。回调复用数据挂载和写回，不重新派发聊天消息。
- QQ 外层事件 ID 用于被动回复，交互 ID 用于回执和去重。按最终请求分配序号，重试同一请求复用序号。手动回执失败后允许重投，成功后同一交互只执行一次。
- 默认沿用 `data/qq-panel/panel.json`。YAML 的 `enabledSections: []` 默认启用全部。存储层的 `sections: null` 跟随全部，`sections: []` 隐藏全部，省略表示保留。改动基础配置哈希或回调编号时补旧布局和旧卡片测试。带参回调编号保留参数大小写。
- Koishi 命令和 QQ 编码器的版本相关逻辑分别集中在 `lib/commands.cjs`、`lib/qq.cjs`。调整兼容逻辑时检查最低支持版本和锁定版本。依赖注入的副作用由对应子作用域清理。

## 验证

首次安装用 `npm ci --ignore-scripts`。平时运行以下命令。

```sh
npm test
npm pack --dry-run --ignore-scripts
```

测试使用临时数据目录和本地 QQ 请求替身。涉及适配器时检查最终请求体，覆盖带库、无库和拆包。前端测试模拟 Vue 和 RPC，布局改动还需浏览器检查。打包启动验收可参考 `.github/workflows/release.yml`。交付时说明实测环境、未覆盖的真机路径和旧卡兼容性。
