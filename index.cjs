'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Command, Context, Schema } = require('koishi');
const { DEFAULT_TITLE, PanelStore } = require('./lib/store.cjs');
const {
  listKoishiCommands,
  findKoishiCommand,
  resolveKoishiCommand,
  sessionForFilter,
  canUseKoishiCommand,
  withInteractionData,
  executeKoishiCommand,
  createCommandSchemaUpdater,
} = require('./lib/commands.cjs');
const { createQQButtonMenuTransport, isBotSender } = require('./lib/qq.cjs');
const { PanelController } = require('./lib/controller.cjs');

// Keep earlier console layouts available after the package rename.
const DEFAULT_DATA_DIR = 'data/qq-panel';

exports.name = 'qq-button-menu';
exports.inject = { optional: ['console'] };

exports.Config = Schema.intersect([
  Schema.object({
    title: Schema.string().default(DEFAULT_TITLE).description('QQ 互动卡片主标题。'),
    subtitle: Schema.string().default('').description('卡片副标题；留空时自动沿用已注册插件的状态摘要。'),
    quickCommand: Schema.string().default('').description('标题栏右侧可选快捷指令（如 /help all）；留空不展示或由已注册插件提供。'),
    quickLabel: Schema.string().default('').description('快捷指令显示文案。'),
    bannerUrl: Schema.string().default('').description('可选顶部横幅 HTTPS 图片地址（PNG/JPEG/WebP）；留空则不发送横幅。'),
    bannerAlt: Schema.string().default('菜单横幅').description('横幅图片替代文字。'),
    bannerWidth: Schema.number().step(1).min(1).default(480).description('横幅展示宽度（像素）。'),
    bannerHeight: Schema.number().step(1).min(1).default(270).description('横幅展示高度（像素）。'),
  }).description('卡片外观'),
  Schema.object({
    commandName: Schema.string().pattern(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/).default('panel')
      .description('唤出按钮菜单的标准 Koishi 命令名（例如 panel 或 menu）。'),
    openOnBareMention: Schema.boolean().default(true)
      .description('在 QQ 群聊中仅 @ 机器人且不附带文字时自动发送按钮菜单。'),
    groupChat: Schema.boolean().default(true).description('允许在 QQ 群聊中唤出按钮菜单与点击回调按钮。'),
    allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('允许私聊唤出菜单的 QQ openid 白名单。留空或填入 * 时允许所有账号。'),
    adminUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('可以使用 adminOnly 按钮的管理员 QQ openid 列表，请填写具体账号。'),
    dataDir: Schema.string().pattern(/\S/).default(DEFAULT_DATA_DIR)
      .description('菜单的控制台配置文件（panel.json）所在目录，相对 Koishi 的 baseDir 解析。'),
  }).description('触发与权限'),
  Schema.object({
    showSections: Schema.boolean().default(true)
      .description('是否展示其他插件注册的帮助分类按钮（如 chatgpt-bridge 提供的会话/任务分类）。'),
    enabledSections: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('限制展示的插件注册分组 ID 列表；留空展示全部已注册分组。'),
    buttons: Schema.array(Schema.object({
      command: Schema.dynamic('qq-button-menu.command')
        .description('触发命令。可从已安装 Koishi 插件命令中动态选择，或手动输入带参数命令。'),
      label: Schema.string().default('').description('按钮显示文字；留空跟随命令名。'),
      mode: Schema.union([
        Schema.const('auto').description('自动（群支持回调时直执，否则预填或直发）'),
        Schema.const('execute').description('直接执行'),
        Schema.const('input').description('仅预填输入框'),
      ]).default('auto').description('点击行为。'),
      scope: Schema.union([
        Schema.const('both').description('私聊与群聊'),
        Schema.const('group').description('仅群聊'),
        Schema.const('direct').description('仅私聊'),
      ]).default('both').description('显示范围。'),
      adminOnly: Schema.boolean().default(false).description('仅 adminUsers 中的账号可操作。群内仅支持回调，预填或无回调时隐藏。群卡上的文字对群成员可见。'),
      enabled: Schema.boolean().default(true).description('是否启用。'),
    })).default([]).description('自定义扩展按钮。可在控制台「QQ 消息按钮菜单」中调整顺序、配置按钮和实时预览。'),
  }).description('按钮布局'),
]);

function consoleEntry(packageRoot, baseDir) {
  const installed = path.join(baseDir, 'node_modules', 'koishi-plugin-qq-button-menu');
  try {
    if (fs.realpathSync(installed) === fs.realpathSync(packageRoot)) return path.join(installed, 'client');
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return path.join(packageRoot, 'client');
}

function addConsoleListener(scope, name, callback) {
  const service = scope.console;
  const dispose = service.addListener(name, callback, { authority: 4 });
  if (typeof dispose === 'function') {
    scope.on('dispose', dispose);
    return;
  }
  // Console 5.30 stores listeners without returning a disposer. Never remove a replacement.
  const listeners = service.listeners;
  const registered = listeners?.[name];
  if (registered) scope.on('dispose', () => {
    if (listeners[name] === registered) delete listeners[name];
  });
}

exports.apply = (ctx, rawConfig = {}) => {
  const baseDir = ctx.baseDir || process.cwd();
  const dataDir = path.resolve(baseDir, rawConfig.dataDir || DEFAULT_DATA_DIR);
  const logger = ctx.logger('qq-button-menu');
  // A bad provider may be queried on every menu open. Log each diagnostic
  // once per plugin instance and keep session data out of the message.
  const warnings = new Set();
  const warnOnce = message => {
    if (warnings.has(message)) return;
    warnings.add(message);
    logger.warn(message);
  };
  const allowed = new Set((rawConfig.allowedUsers || []).map(u => u.trim()).filter(Boolean));
  const admins = new Set((rawConfig.adminUsers || []).map(u => u.trim()).filter(u => u && u !== '*'));
  const groupChat = rawConfig.groupChat !== false;
  const openOnBareMention = rawConfig.openOnBareMention !== false;
  const commandName = Command.normalize((rawConfig.commandName || 'panel').trim() || 'panel');

  const canAccess = session => {
    if (!session || session.platform !== 'qq' || isBotSender(session)) return false;
    if (session.isDirect) return !allowed.size || allowed.has('*') || (Boolean(session.userId) && allowed.has(session.userId));
    return groupChat;
  };

  const store = new PanelStore(path.join(dataDir, 'panel.json'), {
    showSections: rawConfig.showSections,
    sections: rawConfig.enabledSections,
    buttons: rawConfig.buttons,
  }, warnOnce);
  const transport = createQQButtonMenuTransport(rawConfig, logger);
  const controller = new PanelController({
    store,
    warn: warnOnce,
    config: rawConfig,
    listCommands: () => listKoishiCommands(ctx),
    findCommand: text => findKoishiCommand(ctx, text),
    resolveCommand: text => resolveKoishiCommand(ctx, text),
    createFilterSession: sessionForFilter,
    canUseCommand: canUseKoishiCommand,
    isAdmin: session => admins.has(session.userId),
  });

  const refreshSchema = createCommandSchemaUpdater(ctx);
  let schemaTimer;
  const scheduleSchemaRefresh = () => {
    if (schemaTimer) return;
    schemaTimer = setImmediate(() => {
      schemaTimer = undefined;
      try { refreshSchema(); }
      catch { warnOnce('菜单命令下拉列表更新失败，请检查 Koishi 的动态配置服务。'); }
    });
  };
  scheduleSchemaRefresh();
  for (const event of ['ready', 'command-added', 'command-updated', 'command-removed']) {
    ctx.on(event, scheduleSchemaRefresh);
  }

  const sendPanel = async session => {
    if (!canAccess(session) || !ctx.filter(session)) return false;
    return transport.sendPanel(session, controller.buildPanel(session));
  };

  const service = {
    send: sendPanel,
    registerProvider: provider => controller.registerProvider(provider),
    wrapInteractionSession: transport.wrapInteractionSession,
    panelState: () => controller.panelState(),
  };
  Object.defineProperty(service, Context.current, { value: ctx, enumerable: false });
  ctx.set('qqButtonMenu', service);

  // Koishi reuses existing commands, including aliases, when command() is called again.
  const conflict = [commandName, '/' + commandName].find(name =>
    ctx.$commander.get(name) || ctx.$commander.resolve(name));
  if (conflict) {
    logger.warn('命令或别名 %s 已被占用，已跳过菜单命令注册。请修改 commandName。', conflict);
  } else {
    ctx.intersect(canAccess).command(commandName, '打开 QQ 消息按钮菜单')
      .alias('/' + commandName)
      .action(async ({ session }) => {
        const sent = await sendPanel(session);
        if (!sent) return '当前会话暂不支持发送 QQ 消息按钮菜单。';
      });
  }

  ctx.on('interaction/button', session => {
    if (!groupChat || !canAccess(session)) return;
    return transport.handleButton(session, (actor, { kind, data }, dispatch) => {
      if (kind === 'section') {
        return withInteractionData(actor, undefined, () => dispatch(controller.resolveSection(actor, data)));
      }
      const text = controller.callbackCommand(actor, data);
      if (text) return executeKoishiCommand(ctx, actor, text, dispatch);
    });
  });

  if (openOnBareMention && groupChat) {
    ctx.middleware((session, next) => {
      if (transport.isBareGroupMention(session)) {
        return sendPanel(session).then(sent => (sent ? undefined : next()));
      }
      return next();
    });
  }

  ctx.inject?.(['console'], scope => {
    scope.console.addEntry(consoleEntry(__dirname, baseDir));
    addConsoleListener(scope, 'qq-button-menu/state', async () => controller.panelState());
    addConsoleListener(scope, 'qq-button-menu/save', async payload => controller.savePanel(payload));
    addConsoleListener(scope, 'qq-button-menu/reset', async () => controller.resetPanel());
  });

  ctx.on('dispose', () => {
    if (schemaTimer) { clearImmediate(schemaTimer); schemaTimer = undefined; }
  });
};
