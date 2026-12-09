'use strict';
const { Argv, Schema, h } = require('koishi');

const ensureLeadingSlash = name => (name.startsWith('/') ? name : '/' + name);

function getCommand(commander, name) {
  if (!commander || !name) return;
  return commander.resolve?.(name)
    || commander.get?.(name)
    || commander.get?.(name.toLowerCase());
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
    const canonicalSlash = ensureLeadingSlash(cmd.name);
    const canonicalKey = canonicalSlash.toLowerCase();
    const canonicalBare = cmd.name.replace(/^\/+/, '').toLowerCase();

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

    for (const rawAlias of Object.keys(cmd._aliases || {})) {
      const alias = String(rawAlias || '').trim();
      if (!alias || /\s/.test(alias)) continue;
      const bareAlias = alias.replace(/^\/+/, '').toLowerCase();
      if (!bareAlias || bareAlias === canonicalBare) continue;
      const slashAlias = ensureLeadingSlash(alias);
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

function findKoishiCommand(ctx, commandText) {
  const commander = ctx?.$commander;
  if (!commander || typeof commandText !== 'string') return;
  const firstToken = /^\s*(\S+)/.exec(commandText)?.[1];
  if (!firstToken) return;
  return getCommand(commander, firstToken)
    || (firstToken.startsWith('/') ? getCommand(commander, firstToken.slice(1)) : undefined);
}

function resolveKoishiCommand(ctx, commandText) {
  const command = findKoishiCommand(ctx, commandText);
  if (!command) return;
  return {
    command,
    plugin: commandPluginName(command),
    description: commandDescription(ctx, command),
  };
}

function overlayStripped(session, content) {
  const base = session.stripped && typeof session.stripped === 'object' ? session.stripped : {};
  const needsAppel = session.isDirect === false && !base.appel;
  const needsContent = content !== undefined && base.content !== content;
  return {
    needsAppel,
    needsContent,
    stripped: {
      ...base,
      ...(needsAppel ? { appel: true } : {}),
      ...(needsContent ? { content } : {}),
    },
  };
}

function sessionForFilter(session, content) {
  if (!session) return session;
  const { needsAppel, needsContent, stripped } = overlayStripped(session, content);
  const needsResolve = typeof session.resolve !== 'function';
  if (!needsAppel && !needsContent && !needsResolve) return session;
  return new Proxy(session, {
    get(target, prop, receiver) {
      // Intercept both stripped and _stripped because Cordis traceable proxies
      // invoke KoishiSession's mixed-in getter directly on _stripped.
      if (prop === 'stripped' || prop === '_stripped') return stripped;
      if (prop === 'resolve' && needsResolve) {
        return value => (typeof value === 'function' ? value(receiver) : value);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function canUseKoishiCommand(ctx, session, commandText, preResolved) {
  const command = preResolved || findKoishiCommand(ctx, commandText);
  if (!command) return false;
  if (typeof command.ctx?.filter !== 'function') return true;
  try { return Boolean(command.ctx.filter(sessionForFilter(session))); }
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

async function withCommandStripped(session, content, fn) {
  const prevUnderscore = Object.getOwnPropertyDescriptor(session, '_stripped');
  const prevStripped = Object.getOwnPropertyDescriptor(session, 'stripped');
  const nextStripped = {
    ...(session.stripped && typeof session.stripped === 'object' ? session.stripped : {}),
    appel: true,
    content,
  };
  const hasOwnWritableStripped = Boolean(prevStripped && 'value' in prevStripped && prevStripped.writable);
  session._stripped = nextStripped;
  if (hasOwnWritableStripped) session.stripped = nextStripped;
  try {
    return await fn();
  } finally {
    if (prevUnderscore) Object.defineProperty(session, '_stripped', prevUnderscore);
    else delete session._stripped;
    if (hasOwnWritableStripped) {
      if (prevStripped.configurable) Object.defineProperty(session, 'stripped', prevStripped);
      else session.stripped = prevStripped.value;
    }
  }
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

  const raw = await withCommandStripped(session, trimmed, async () => {
    if (session.app?.database) {
      if (!session.isDirect && typeof session.observeChannel === 'function' && typeof session.collect === 'function') {
        await session.observeChannel(session.collect('channel', argv, new Set(['permissions', 'locales'])));
      }
      if (typeof session.observeUser === 'function' && typeof session.collect === 'function') {
        await session.observeUser(session.collect('user', argv, new Set(['authority', 'permissions', 'locales'])));
      }
    }
    const runCommand = () => command.execute(argv);
    return typeof session.withScope === 'function'
      ? session.withScope(`commands.${command.name}.messages`, runCommand)
      : runCommand();
  });

  const elements = h.normalize(raw);
  if (!elements?.length) return;
  if (elements.every(el => el?.type === 'text')) {
    return elements.map(el => el.attrs?.content || '').join('');
  }
  await session.send(elements);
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
  findKoishiCommand,
  resolveKoishiCommand,
  sessionForFilter,
  canUseKoishiCommand,
  executeKoishiCommand,
  syncPanelCommandSchema,
};
