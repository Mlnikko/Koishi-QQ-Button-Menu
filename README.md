# Koishi-QQ-Button-Menu

QQ 消息按钮菜单会将 Koishi 指令（如 `/anime`、`/coser`、`/lm.models`）放进 QQ Markdown 消息的可点击按钮中。控制台支持调整顺序和实时预览。插件还负责 QQ `INTERACTION_CREATE` 回调去重和 `<passive eventId seq>` 被动回复，并通过 `ctx.qqButtonMenu` 接受其他插件注册的分组帮助按钮。

插件可独立运行，也可搭配 `koishi-plugin-chatgpt-bridge` 展示主桥的帮助分类。

## 快速开始

包名为 `koishi-plugin-qq-button-menu`。从源码安装时，在本目录运行 `npm pack`。然后在 Koishi 实例目录运行 `npm install`，将生成的 `.tgz` 文件路径作为参数。

先在 Koishi 启用 QQ 官方机器人适配器 `@koishijs/plugin-adapter-qq`，确认机器人能收发消息且具备 Markdown 和自定义键盘能力。需要群按钮回调时，在适配器的事件订阅中启用 `INTERACTIONS`。插件可在没有 Bridge、数据库和控制台的实例中运行。

在 `koishi.yml` 中启用插件。

```yaml
plugins:
  qq-button-menu:
    title: 我的机器人菜单
    commandName: panel
    openOnBareMention: true
    groupChat: true
    buttons:
      - command: /anime
        label: 二次元抽图
      - command: /coser
        label: Coser 盲盒
      - command: /danbooru.search
        label: 搜标签
        mode: input
```

在 QQ 中发送 `/panel` 打开菜单。开启 `openOnBareMention` 后，群里只 @ 机器人也能打开。启用 `@koishijs/plugin-console` 后，可在控制台左侧打开 **QQ 消息按钮菜单** 来编辑按钮和预览 QQ 5×5 键盘排布。

如果命令名或斜杠别名已被占用，插件会警告并跳过菜单命令注册。改用其他 `commandName` 即可。裸 @ 和服务接口仍按配置生效。

## 按钮行为与权限

| 模式 | 已订阅群回调 | 未订阅群回调 | 私聊 |
| --- | --- | --- | --- |
| `auto`（默认） | 回调执行 | 预填 | 直发 |
| `execute` | 回调执行 | 直发 | 直发 |
| `input` | 预填 | 预填 | 预填 |
| 帮助分组 | 调用 Provider | 预填备用命令 | 直发备用命令 |

预填后由用户确认发送，直发由 QQ 客户端发送命令。回调会按实际点击者检查权限，加载数据库中的用户和频道资料，遵守忽略标记和挂载钩子，并在处理结束时写回变更。它不会重放整条聊天消息中间件链。依赖聊天中间件或需要补充参数的操作宜选 `input`。开启适配器的 `manualAcknowledge` 时，菜单负责本插件按钮的回执。成功回执表示接受点击，命令本身仍可能拒绝执行。

- `allowedUsers` 只限制私聊，`groupChat` 控制群入口和群回调。`ctx.qqButtonMenu.send(session)` 同时遵守菜单实例的 Koishi 过滤器。
- `adminOnly` 按 `adminUsers` 中的 QQ openid 校验。群里只有能复核点击者的回调按钮才会显示，管理员预填按钮和无回调时的管理员按钮都会隐藏。群卡上的文字对全群可见，未填 `label` 时会展示命令文本。请避免在命令中放入敏感参数。
- 目标命令和 Provider 各自负责业务授权。菜单不会自动继承 Bridge 的群聊开关和私聊名单。共享控制台应配置登录与访问限制，菜单读写接口声明的权限等级为 4。

## 布局与升级

控制台预览可切换群聊、私聊、用户身份及回调订阅，实际显示还取决于命令过滤器和 Provider 的会话判断。分组优先排布，每行最多 3 个，扩展按钮使用剩余行，每行最多 5 个，超出 5 行的部分不显示。

控制台分别保存按钮列表和分组选择，只提交改动过的部分。两个页面同时编辑同一部分时，以最后一次保存为准。“全选”包含将来注册的分类，“全隐藏”也覆盖暂时离线的分类。

YAML 中 `enabledSections: []` 默认显示全部，关闭全部可用 `showSections: false`。修改基础按钮或分类使布局哈希变化后，旧的控制台覆盖配置会失效。布局文件损坏时，插件会记录警告并使用基础配置。“恢复默认”会移除覆盖文件。

从 0.1.1 升级到 0.1.2 时，已有布局和无参命令的按钮编号保持兼容。为防止大小写不同的参数被混用，旧卡片上的带参命令回调会失效。重新发送 `/panel` 即可使用新按钮。

从 `qq-panel` 开发版切换时，将原配置改放在 `qq-button-menu` 下，并沿用之前的 `dataDir`。默认读取实例中的 `data/qq-panel/panel.json`。

## 作为 Koishi 服务使用（`ctx.qqButtonMenu`）

```ts
ctx.inject(['qqButtonMenu'], scope => {
  const dispose = scope.qqButtonMenu.registerProvider({
    id: 'my-plugin',
    allSections: () => [{ id: 'main', label: '常用' }],
    sections: session => [{ id: 'main', label: '常用', fallbackCommand: '/help' }],
    handleSection: (session, sectionId) => '这里是公开的常用帮助内容',
    status: session => ({ subtitle: '运行中', quickCommand: '/help', quickLabel: '全部帮助' }),
  });
  scope.on('dispose', dispose);
});
```

为每个 Provider 选择稳定、唯一且不含冒号的 ID。重复注册同一 ID 会替换旧实例。用 `my-plugin:main` 这样的完整 ID 限定分组。可选的 `allSections()` 提供控制台目录，`sections(session)` 在打开菜单和点击时分别决定可用分组，`status(session)` 提供卡片摘要。这三个方法同步返回，`handleSection` 支持异步。受限内容应在 `sections`、`status` 和 `handleSection` 中共用业务访问判断。未设置 `fallbackCommand` 时备用命令为 `/help 分组标签`。

## 开发与发布

```bash
npm ci --ignore-scripts
npm test
npm pack --dry-run --ignore-scripts
```

GitHub Actions 在 `main` 推送、PR 和手动运行时测试 Node.js 20/22，并在隔离的 Koishi 实例中安装验收和上传 `.tgz`。发布时，先把与锁文件同步的版本提交合入 `main`，再推送对应的 `vX.Y.Z` 标签。工作流验证标签、版本和提交，向 npm 发布通过验收的安装包，并把同一份文件附到 GitHub Release。

### 首次发布

1. 从首个版本标签的 Actions 运行中下载 `qq-button-menu-package` 产物。npm 上尚无此包时，用该运行生成的安装包交互式发布并完成双因素验证。见 [npm 首次发布说明](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/#direct-publishing)。

   ```bash
   npm publish ./koishi-plugin-qq-button-menu-0.1.0.tgz --access public --ignore-scripts
   ```

2. 重跑该标签的发布任务。工作流会校验 npm 中的版本与已有产物一致，再创建 GitHub Release。
3. 后续发布前，在 npm 包的 Trusted Publishing 设置中选择 GitHub Actions，填写用户 `Mlnikko`、仓库 `Koishi-QQ-Button-Menu` 和工作流 `release.yml`，勾选允许直接 `npm publish`。新绑定需在 48 小时内通过一次 OIDC 发布完成验证。见 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。
