'use strict';
const { Argv, Schema, h } = require('koishi');

function getCommand(commander, name) {
  if (!commander || !name) return;
  return commander.get?.(name)
    || commander.get?.(name.toLowerCase())
    || commander.resolve?.(name);
}

function commandDescription(ctx, cmd) {
  const key = 'commands.' + cmd.name + '.description';
  try {
    const map = ctx?.i18n?.get?.(key);
    if (map && typeof map === 'object') {
      for (const locale of ['zh-CN', 'zh', '', 'en-US', 'en', ...Object.keys(map)]) {
        const value = map[locale];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
  } catch {}
  return '';
}

function commandPluginName(cmd) {
  const raw = cmd?.ctx?.scope?.runtime?.name || cmd?.ctx?.scope?.name || '';
  if (!raw || ['root', 'app', 'default'].includes(raw)) return 'koishi';
  return String(raw);
}

function listKoishiCommands(ctx) {
  const list = ctx?.$commander?._commandList;
  if (!Array.isArray(list)) return [];
  const entries = [];
  const seen = new Set();

  for (const cmd of list) {
    if (!cmd?.name || cmd.config?.hidden) continue;
    const plugin = commandPluginName(cmd);
    const description = commandDescription(ctx, cmd);
    const canonicalSlash = cmd.name.startsWith('/') ? cmd.name : '/' + cmd.name;
    const canonicalKey = canonicalSlash.toLowerCase();
    if (!seen.has(canonicalKey)) {
      seen.add(canonicalKey);
      entries.push({
        command: canonicalSlash,
        canonical: cmd.name,
        aliasOf: '',
        plugin,
        description,
      });
    }

    const aliases = Object.keys(cmd._aliases || {});
    for (const rawAlias of aliases) {
      const alias = String(rawAlias || '').trim();
      if (!alias || /\s/.test(alias)) continue;
      const bareAlias = alias.replace(/^\/+/, '').toLowerCase();
      if (!bareAlias || bareAlias === cmd.name.replace(/^\/+/, '').toLowerCase()) continue;
      const slashAlias = alias.startsWith('/') ? alias : '/' + alias;
      const aliasKey = slashAlias.toLowerCase();
      if (seen.has(aliasKey)) continue;
      seen.add(aliasKey);
      entries.push({
        command: slashAlias,
        canonical: cmd.name,
        aliasOf: canonicalSlash,
        plugin,
        description: description ? `${description}（${canonicalSlash} 别名）` : `${canonicalSlash} 别名`,
      });
    }
  }

  return entries.sort((a, b) => a.plugin.localeCompare(b.plugin)
    || Number(Boolean(a.aliasOf)) - Number(Boolean(b.aliasOf))
    || a.command.localeCompare(b.command));
}

function resolveKoishiCommand(ctx, commandText) {
  const commander = ctx?.$commander;
  if (!commander || typeof commandText !== 'string') return;
  const trimmed = commandText.trim();
  if (!trimmed) return;
  const firstToken = /^(\S+)/.exec(trimmed)?.[1];
  if (!firstToken) return;
  const command = getCommand(commander, firstToken)
    || (firstToken.startsWith('/') ? getCommand(commander, firstToken.slice(1)) : undefined);
  if (!command) return;
  return {
    command,
    plugin: commandPluginName(command),
    description: commandDescription(ctx, command),
  };
}

function sessionForFilter(session, content) {
  if (!session) return session;
  const needsAppel = session.isDirect === false && !session.stripped?.appel;
  const needsContent = content !== undefined && session.stripped?.content !== content;
  const needsResolve = typeof session.resolve !== 'function';
  if (!needsAppel && !needsContent && !needsResolve) return session;
  const stripped = {
    ...(session.stripped || {}),
    ...(needsAppel ? { appel: true } : {}),
    ...(needsContent ? { content } : {}),
  };
  return new Proxy(session, {
    get(target, prop, receiver) {
      if (prop === 'stripped') return stripped;
      if (prop === 'resolve' && needsResolve) {
        return value => (typeof value === 'function' ? value(receiver) : value);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function canUseKoishiCommand(ctx, session, commandText) {
  const resolved = resolveKoishiCommand(ctx, commandText);
  if (!resolved) return false;
  if (typeof resolved.command.ctx?.filter !== 'function') return true;
  try { return Boolean(resolved.command.ctx.filter(sessionForFilter(session))); }
  catch { return false; }
}

function resolveArgv(commander, session, input) {
  const tryParse = source => {
    const argv = Argv.parse(source);
    argv.session = session;
    const command = commander.resolveCommand?.(argv);
    return command ? { argv, command } : undefined;
  };
  return tryParse(input) || (input.startsWith('/') ? tryParse(input.slice(1)) : undefined);
}

async function executeKoishiCommand(ctx, session, commandText) {
  const commander = ctx?.$commander;
  const trimmed = String(commandText || '').trim();
  if (!commander || !trimmed) return;

  const view = sessionForFilter(session, trimmed);
  const resolved = resolveArgv(commander, view, trimmed);
  if (!resolved) return '命令当前未加载或不可用：' + trimmed;
  const { argv, command } = resolved;
  if (typeof command.ctx?.filter === 'function' && !command.ctx.filter(view)) {
    return '当前会话或账号无权执行该命令。';
  }
  argv.session = session;

  const strippedObj = session.stripped && typeof session.stripped === 'object' ? session.stripped : null;
  const prevAppel = strippedObj?.appel;
  const prevContent = strippedObj?.content;
  if (strippedObj) {
    strippedObj.appel = true;
    strippedObj.content = trimmed;
  }
  try {
    if (session.app?.database) {
      if (!session.isDirect && typeof session.observeChannel === 'function' && typeof session.collect === 'function') {
        await session.observeChannel(session.collect('channel', argv, new Set(['permissions', 'locales'])));
      }
      if (typeof session.observeUser === 'function' && typeof session.collect === 'function') {
        await session.observeUser(session.collect('user', argv, new Set(['authority', 'permissions', 'locales'])));
      }
    }
    const runCommand = () => command.execute(argv);
    const raw = typeof session.withScope === 'function'
      ? await session.withScope(`commands.${command.name}.messages`, runCommand)
      : await runCommand();
    const elements = h.normalize(raw);
    if (!elements?.length) return;
    if (elements.every(el => el?.type === 'text')) {
      return elements.map(el => el.attrs?.content || '').join('');
    }
    await session.send(elements);
  } finally {
    if (strippedObj) {
      if (prevAppel === undefined) delete strippedObj.appel;
      else strippedObj.appel = prevAppel;
      if (prevContent === undefined) delete strippedObj.content;
      else strippedObj.content = prevContent;
    }
  }
}

function syncPanelCommandSchema(ctx, discovered = []) {
  if (typeof ctx?.schema?.set !== 'function') return;
  const options = discovered.map(item => {
    const tag = item.plugin ? `[${item.plugin}]` : '';
    const detail = item.description ? `${item.command} — ${item.description} ${tag}`.trim() : `${item.command} ${tag}`.trim();
    return Schema.const(item.command).description(detail);
  });
  ctx.schema.set(
    'qq-button-menu.command',
    Schema.union([
      ...options,
      Schema.string().pattern(/\S/).description('手动输入命令（可带参数，如 /anime 或 /danbooru miku）'),
    ]),
  );
}

module.exports = {
  listKoishiCommands,
  resolveKoishiCommand,
  canUseKoishiCommand,
  executeKoishiCommand,
  syncPanelCommandSchema,
};
