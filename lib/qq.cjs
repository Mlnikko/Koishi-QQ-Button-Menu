'use strict';
const { h } = require('koishi');
const { DEFAULT_TITLE, MAX_KEYBOARD_ROWS, MAX_BUTTONS_PER_ROW } = require('./store.cjs');
const { createBannerCache } = require('./banner.cjs');

const INTERACTION_DEDUP_MS = 300000;
const MAX_HANDLED_INTERACTIONS = 2048;
const BANNER_REJECTION_CODES = new Set([304010, 40035008, 40035009, 40035010]);

const pendingAudit = data => data?.audit_id || data?.data?.message_audit?.audit_id || Number(data?.code) === 304023;

function rejectedMessage(response) {
  const { status, data } = response || {};
  if (pendingAudit(data)) return false;
  if (status >= 400) return status < 500 && status !== 408;
  const code = Number(data?.code);
  return Number.isInteger(code) && code > 0;
}

const isFresh = session => Number.isFinite(session?.timestamp) && Date.now() - session.timestamp < 298000;

function nextSeq(session) {
  session.seq = (session.seq || 0) + 1;
  return session.seq;
}

function isBotSender(session) {
  const raw = session.event?._data?.d || session.qq?.d;
  const selfId = session.selfId || session.bot?.selfId;
  return session.event?.user?.isBot === true || raw?.author?.bot === true || (!!selfId && session.userId === selfId);
}

function isBareGroupMention(session) {
  if (session.platform !== 'qq' || session.isDirect || session.stripped?.content?.trim()
    || session.quote || session.event?.message?.quote) return false;
  const raw = session.event?._data?.d || session.qq?.d;
  if (raw?.attachments?.length || raw?.msg_elements?.length || raw?.ark_data
    || (raw?.message_type != null && ![0, 1].includes(raw.message_type)) || raw?.content?.includes('<faceType=')) return false;
  const selfId = session.selfId || session.bot?.selfId;
  const content = (session.elements || []).filter(e => e?.type !== 'text' || String(e.attrs?.content ?? e.attrs?.text ?? '').trim());
  return !!selfId && content.length > 0 && content.every(e => e?.type === 'at' && e.attrs?.id === selfId)
    && !isBotSender(session);
}

function buildKeyboardRows({ sections = [], actions = [], useCallback, isDirect }) {
  const makeButton = (id, label, command, mode = 'auto') => ({
    id,
    render_data: { label, visited_label: label, style: 1 },
    action: useCallback && mode !== 'input'
      ? { type: 1, permission: { type: 2 }, data: id }
      : { type: 2, permission: { type: 2 }, data: command, enter: mode !== 'input' && (isDirect || mode === 'execute') },
  });
  const rows = [];
  for (let i = 0; i < sections.length && rows.length < MAX_KEYBOARD_ROWS; i += 3) {
    const buttons = sections.slice(i, i + 3).map(({ id, label, fallbackCommand }) =>
      makeButton('qq_panel_sec_' + id, label, fallbackCommand || '/help ' + label));
    rows.push({ buttons });
  }

  const remainingRows = MAX_KEYBOARD_ROWS - rows.length;
  if (!remainingRows || !actions.length) return rows;

  // A group keyboard is shared. A text action would expose the command and
  // never reach the callback that checks the actual clicker's admin status.
  const visibleActions = actions
    .filter(button => !button.adminOnly || isDirect || (useCallback && button.mode !== 'input'))
    .slice(0, remainingRows * MAX_BUTTONS_PER_ROW);
  const actionsPerRow = visibleActions.length ? Math.ceil(visibleActions.length / remainingRows) : 1;
  for (let i = 0; i < visibleActions.length; i += actionsPerRow) {
    const buttons = visibleActions.slice(i, i + actionsPerRow).map(({ name, label, buttonId, mode }) =>
      makeButton(buttonId, label || name, name, mode));
    rows.push({ buttons });
  }
  return rows;
}

function buildMarkdownContent(config, { image, title, subtitle, quickCommand, quickLabel }) {
  const bannerAlt = String(config.bannerAlt || '菜单横幅').replace(/[\[\]\r\n]/g, '');
  const bannerWidth = Number.isSafeInteger(config.bannerWidth) && config.bannerWidth > 0 ? config.bannerWidth : 480;
  const bannerHeight = Number.isSafeInteger(config.bannerHeight) && config.bannerHeight > 0 ? config.bannerHeight : 270;
  const quickLink = quickCommand
    ? `<qqbot-cmd-input text="${encodeURIComponent(quickCommand)}" show="${encodeURIComponent(quickLabel || quickCommand)}" reference="false" />`
    : '';
  const subline = [subtitle, quickLink].filter(Boolean).join('　|　');
  return [
    image && `![${bannerAlt} #${bannerWidth}px #${bannerHeight}px](${image})`,
    `**${title || DEFAULT_TITLE}**`,
    subline,
  ].filter(Boolean).join('\n\n');
}

// QQ's encoder may flush several packets for one send(), including after
// before-send hooks transform the elements. Scope the counter to this event
// without patching the shared bot or predicting the encoder's split points.
function createReplySender(session, eventId) {
  const bot = session.bot;
  const method = session.isDirect ? 'sendPrivateMessage' : 'sendMessage';
  const api = bot?.internal;
  if (!bot?.constructor?.MessageEncoder || typeof bot.session !== 'function' || typeof api?.[method] !== 'function') return;

  const sendPacket = (channel, body) => {
    // The adapter retries with the same body. Keep its original sequence.
    if (body.event_id === eventId) body.msg_seq ??= nextSeq(session);
    return api[method](channel, body);
  };
  const internal = new Proxy(api, {
    get(target, key) {
      if (key === method) return sendPacket;
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const sender = Object.create(bot, {
    internal: { value: internal },
    session: { value: bot.session.bind(bot) },
  });
  // An interaction reply uses event_id even if the source also has a messageId.
  return Object.create(session, { bot: { value: sender }, messageId: { value: undefined } });
}

function createQQButtonMenuTransport(config = {}, logger) {
  const bannerCache = createBannerCache();
  const handledInteractions = new Map();

  function wrapInteractionSession(session, explicitEventId) {
    const raw = session?.qq || session?.event?._data;
    const eventId = explicitEventId || (raw?.t === 'INTERACTION_CREATE' ? (raw.id || raw.d?.id) : undefined);
    if (!eventId || typeof session?.send !== 'function') return session;
    let sender;
    const wrappedSend = (content, options) => {
      const normalized = h.normalize(content);
      if (!normalized.length) return Promise.resolve([]);
      const explicit = h.select(normalized, 'passive');
      if (explicit.length) {
        for (const { attrs } of explicit) {
          const seq = Number(attrs.seq);
          if (attrs.eventId === eventId && Number.isSafeInteger(seq) && seq > (session.seq || 0)) session.seq = seq;
        }
        return session.send(normalized, options);
      }
      if (!isFresh(session)) throw Error('QQ 互动回复窗口已过期');
      sender ??= createReplySender(session, eventId) || session;
      const passive = sender === session ? { eventId, seq: nextSeq(session) } : { eventId };
      return sender.send([h('passive', passive), ...normalized], options);
    };
    return new Proxy(session, {
      get(target, prop) {
        if (prop === 'send') return wrappedSend;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, prop, value) {
        return Reflect.set(target, prop, value, target);
      },
    });
  }

  function recordInteraction(session, interactionId) {
    const now = Date.now();
    for (const [key, expires] of handledInteractions) {
      if (expires > now) break;
      handledInteractions.delete(key);
    }
    const dedupKey = JSON.stringify([session.selfId || session.bot?.selfId || '', session.channelId, session.userId, interactionId]);
    if (handledInteractions.has(dedupKey)) return false;
    if (handledInteractions.size >= MAX_HANDLED_INTERACTIONS) {
      handledInteractions.delete(handledInteractions.keys().next().value);
    }
    handledInteractions.set(dedupKey, now + INTERACTION_DEDUP_MS);
    return true;
  }

  async function sendPanel(session, { title, subtitle, quickCommand, quickLabel, sections = [], actions = [] }) {
    const api = session.bot?.internal;
    const method = session.isDirect ? 'sendPrivateMessage' : 'sendMessage';
    if (session.platform !== 'qq' || !session.messageId || !session.channelId || !isFresh(session)
      || typeof api?.[method] !== 'function') return false;

    let attempted = false;
    try {
      const useCallback = !session.isDirect && (session.bot.config?.intents & (1 << 26)) !== 0;
      const bannerUrl = String(config.bannerUrl || '').trim();
      let banner;
      if (bannerUrl && session.bot.http) {
        try { banner = await bannerCache.get(session.bot, bannerUrl); }
        catch (err) { logger?.warn?.('QQ 菜单横幅暂不可用：' + String(err?.message || err)); }
      }

      const rows = buildKeyboardRows({ sections, actions, useCallback, isDirect: session.isDirect });
      const send = async image => {
        const content = buildMarkdownContent(config, { image, title, subtitle, quickCommand, quickLabel });
        attempted = true;
        const body = {
          msg_type: 2,
          msg_id: session.messageId,
          msg_seq: nextSeq(session),
          markdown: image ? { content, force_verify_image_resource: true } : { content },
          ...(rows.length ? { keyboard: { content: { rows } } } : {}),
        };
        const result = await api[method](session.channelId, body);
        if (rejectedMessage({ data: result })) throw Object.assign(Error('QQ 拒绝按钮菜单'), { response: { data: result } });
        return result;
      };

      let result;
      try { result = await send(banner); }
      catch (err) {
        const code = Number(err.response?.data?.code);
        if (!banner || !rejectedMessage(err.response) || !BANNER_REJECTION_CODES.has(code)) throw err;
        bannerCache.forget(session.bot, bannerUrl);
        logger?.warn?.('QQ 拒绝菜单横幅素材，已改发无横幅的按钮菜单。错误码 ' + code);
        result = await send();
      }
      if (result?.id || pendingAudit(result)) return true;
      throw Error('QQ 未返回消息或审核编号');
    } catch (err) {
      if (pendingAudit(err?.response?.data)) return true;
      const uncertain = attempted && !rejectedMessage(err?.response);
      logger?.warn?.((uncertain ? 'QQ 按钮菜单送达状态不确定：' : 'QQ 按钮菜单发送失败：')
        + String(err?.response?.data?.message || err?.message || err));
      return uncertain;
    }
  }

  async function handleButton(session, runAction) {
    const raw = session.qq || session.event?._data;
    const { id, data } = session.event?.button || {};
    if (session.platform !== 'qq' || session.isDirect || !session.userId || !session.channelId
      || raw?.t !== 'INTERACTION_CREATE' || raw.d?.type !== 11 || raw.d?.group_openid !== session.channelId
      || typeof data !== 'string') return;
    // QQ can still deliver clicks from messages sent under the old package name.
    const isSection = data.startsWith('qq_panel_sec_');
    const isButton = data.startsWith('qq_panel_btn_');
    if (!isSection && !isButton) return;
    if ((isButton && !raw.id) || (id != null && id !== data)
      || (raw.d.group_member_openid && raw.d.group_member_openid !== session.userId)) return;
    const eventId = raw.id || raw.d.id;
    if (!eventId || !isFresh(session)) return;
    const api = session.bot.internal;
    const interactionId = raw.d?.id;
    const actor = wrapInteractionSession(session, eventId);
    const acknowledge = async code => {
      if (session.bot.config?.manualAcknowledge && interactionId) {
        await api.acknowledgeInteraction(interactionId, { code });
      }
    };
    let dispatched = false;
    const dispatch = async handler => {
      if (!handler) return;
      dispatched = true;
      // Record only after a successful ACK so a failed delivery can be retried.
      await acknowledge(0);
      if (recordInteraction(session, interactionId || eventId)) return handler();
    };
    try {
      const reply = await runAction(actor, { kind: isSection ? 'section' : 'button', data }, dispatch);
      // A stale button or a rejected click never reached the handler.
      if (!dispatched) return await acknowledge(4);
      if (!reply) return;
      if (!isFresh(session)) throw Error('QQ 互动回复窗口已过期');
      await api.sendMessage(session.channelId, {
        msg_type: 0,
        event_id: eventId,
        msg_seq: nextSeq(session),
        // Section providers can return Koishi-escaped markup; command execution already normalized via h.normalize().
        content: isSection ? h.unescape(String(reply)) : String(reply),
      });
    } catch (err) {
      logger?.warn?.('QQ 菜单按钮回调执行失败：' + String(err?.response?.data?.message || err?.message || err));
    }
  }

  return {
    isFresh,
    isBareGroupMention,
    wrapInteractionSession,
    sendPanel,
    handleButton,
  };
}

module.exports = { createQQButtonMenuTransport, isBareGroupMention, isBotSender };
