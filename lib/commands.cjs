'use strict';
const { Argv, Channel, Schema, User, h } = require('koishi');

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

function sessionForFilter(session, content) {
  if (!session) return session;
  const base = session.stripped || {};
  const needsAppel = session.isDirect === false && !base.appel;
  const needsContent = content !== undefined && base.content !== content;
  const needsResolve = typeof session.resolve !== 'function';
  if (!needsAppel && !needsContent && !needsResolve) return session;
  const stripped = { ...base };
  if (needsAppel) stripped.appel = true;
  if (needsContent) stripped.content = content;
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

function canUseKoishiCommand(session, command) {
  if (!command) return false;
  if (typeof command.ctx?.filter !== 'function') return true;
  try { return Boolean(command.ctx.filter(session)); }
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

// interaction/button does not run Koishi's message middleware. Attach only the
// observed data and its hooks, without redispatching a click as a chat message.
async function withInteractionData(session, argv, action) {
  const app = session.app;
  if (!app?.database) return action();

  const previous = Object.getOwnPropertyDescriptor(session, 'argv');
  // Koishi collects command-specific fields from session.argv in before-attach-*.
  if (argv) Object.defineProperty(session, 'argv', { value: argv, configurable: true, writable: true });
  try {
    if (!session.isDirect) {
      const fields = new Set(['flag', 'assignee', 'guildId', 'permissions', 'locales']);
      app.emit('before-attach-channel', session, fields);
      const channel = await session.observeChannel(fields);
      if (await app.serial(session, 'attach-channel', session)) return;
      if (channel.flag & Channel.Flag.ignore) return;
      if (channel.assignee !== session.selfId && !session.stripped?.atSelf) return;
    }

    const fields = new Set(['id', 'flag', 'authority', 'permissions', 'locales']);
    app.emit('before-attach-user', session, fields);
    const user = await session.observeUser(fields);
    if (await app.serial(session, 'attach-user', session)) return;
    if (user.flag & User.Flag.ignore) return;

    // Session.collect() rebinds argv.session to the original, unwrapped session.
    if (argv) argv.session = session;
    return await action();
  } finally {
    if (argv) {
      if (previous) Object.defineProperty(session, 'argv', previous);
      else delete session.argv;
    }
    // Early Koishi 4.18 releases keep references until message processing ends.
    // A button event must release its own references even when a hook rejects it.
    app.$processor?._userCache?.delete(session.id);
    app.$processor?._channelCache?.delete(session.id);
    // For QQ groups the channel and guild generally refer to the same record.
    const records = new Set([session.user, session.channel, session.guild]);
    await Promise.all([...records].map(record => record?.$update?.()));
  }
}

async function executeKoishiCommand(ctx, session, commandText, dispatch) {
  const commander = ctx?.$commander;
  const trimmed = String(commandText || '').trim();
  if (!commander || !trimmed) return;

  const view = sessionForFilter(session, trimmed);
  const resolved = resolveArgv(commander, view, trimmed);
  if (!resolved) return;
  const { argv, command } = resolved;
  argv.session = session;

  const execute = () => {
    const entry = findKoishiCommand(ctx, trimmed);
    if (!canUseKoishiCommand(session, entry)) return;
    if (entry !== command && !canUseKoishiCommand(session, command)) return;
    const runCommand = () => command.execute(argv);
    return dispatch(() => typeof session.withScope === 'function'
      ? session.withScope(`commands.${command.name}.messages`, runCommand)
      : runCommand());
  };
  const raw = await withCommandStripped(session, trimmed, () => withInteractionData(session, argv, execute));

  const elements = h.normalize(raw);
  if (!elements?.length) return;
  if (elements.every(el => el?.type === 'text')) {
    return elements.map(el => el.attrs?.content || '').join('');
  }
  await session.send(elements);
}

function createCommandSchemaUpdater(ctx) {
  const name = 'qq-button-menu.command';
  let schema, previous;
  return () => {
    const discovered = listKoishiCommands(ctx);
    const signature = JSON.stringify(discovered);
    if (signature === previous) return;
    const options = discovered.map(item => {
      const tag = item.plugin ? `[${item.plugin}]` : '';
      const detail = item.description ? `${item.command} — ${item.description} ${tag}`.trim() : `${item.command} ${tag}`.trim();
      return Schema.const(item.command).description(detail);
    });
    options.push(Schema.string().pattern(/\S/).description('手动输入命令（可带参数，如 /anime 或 /danbooru miku）'));
    // Each schema.set() registers a disposal hook in Koishi 4.18. Keep one union per instance.
    if (!schema) {
      const initial = Schema.union(options);
      ctx.schema.set(name, initial);
      schema = initial;
    } else {
      schema.list = options;
      ctx.emit('internal/schema', name);
    }
    previous = signature;
  };
}

module.exports = {
  listKoishiCommands,
  findKoishiCommand,
  resolveKoishiCommand,
  sessionForFilter,
  canUseKoishiCommand,
  withInteractionData,
  executeKoishiCommand,
  createCommandSchemaUpdater,
};
