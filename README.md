# Koishi-QQ-Button-Menu

QQ 消息按钮菜单会将 Koishi 指令（如 `/anime`、`/coser`、`/lm.models`）放进 QQ Markdown 消息的可点击按钮中。控制台支持拖拽排序和实时预览。插件还负责 QQ `INTERACTION_CREATE` 回调去重和 `<passive eventId seq>` 被动回复，并通过 `ctx.qqButtonMenu` 接受其他插件注册的分组帮助按钮。

插件可独立运行，也可搭配 `koishi-plugin-chatgpt-bridge` 展示主桥的帮助分类。

## 快速开始

包名为 `koishi-plugin-qq-button-menu`。从源码安装时，在本目录运行 `npm pack`，然后在 Koishi 实例目录执行 `npm install /路径/koishi-plugin-qq-button-menu-0.1.0.tgz`。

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

从 `qq-panel` 开发版切换时，将原配置改放在 `qq-button-menu` 下，并沿用之前的 `dataDir`。默认读取实例中的 `data/qq-panel/panel.json`，可继续使用控制台已保存的布局。

## 作为 Koishi 服务使用（`ctx.qqButtonMenu`）

```ts
ctx.inject(['qqButtonMenu'], ({ qqButtonMenu }) => {
  const dispose = qqButtonMenu.registerProvider({
    id: 'my-plugin',
    allSections: () => [{ id: 'main', label: '常用' }],
    sections: session => [{ id: 'main', label: '常用' }],
    handleSection: (session, sectionId) => '这里是常用帮助内容',
    status: session => ({ subtitle: '运行中', quickCommand: '/help', quickLabel: '全部帮助' }),
  });
  ctx.on('dispose', dispose);
});
```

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
