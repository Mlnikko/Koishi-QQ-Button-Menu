'use strict';
const { h } = require('koishi');
const { createBannerCache } = require('./banner.cjs');

const INTERACTION_DEDUP_MS = 300000;
const MAX_HANDLED_INTERACTIONS = 2048;

const pendingAudit = data => data?.audit_id || data?.data?.message_audit?.audit_id || Number(data?.code) === 304023;
function rejectedMessage(response) {
  const { status, data } = response || {};
  if (pendingAudit(data)) return false;
  if (status >= 400) return status < 500 && status !== 408;
  return Number.isInteger(Number(data?.code)) && Number(data.code) > 0;
}

const isFresh = session => Number.isFinite(session?.timestamp) && Date.now() - session.timestamp < 298000;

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

function createQQButtonMenuTransport(config = {}, logger) {
  const bannerCache = createBannerCache();
  const handledInteractions = new Map();

  function wrapInteractionSession(session, explicitEventId) {
    const raw = session?.qq || session?.event?._data;
    const eventId = explicitEventId || (raw?.t === 'INTERACTION_CREATE' ? (raw.id || raw.d?.id) : undefined);
    if (!eventId || typeof session?.send !== 'function') return session;
    const wrappedSend = content => {
      const normalized = h.normalize(content);
      if (!normalized.length) return Promise.resolve([]);
      if (normalized.some(el => el?.type === 'passive')) return session.send(normalized);
      if (!isFresh(session)) throw Error('QQ 互动回复窗口已过期');
      session.seq ||= 0;
      return session.send([h('passive', { eventId, seq: ++session.seq }), ...normalized]);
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

      const rows = [];
      for (let i = 0; i < sections.length; i += 3) {
        rows.push({
          buttons: sections.slice(i, i + 3).map(({ id, label, fallbackCommand }) => ({
            id: 'qq_panel_sec_' + id,
            render_data: { label, visited_label: label, style: 1 },
            action: useCallback
              ? { type: 1, permission: { type: 2 }, data: 'qq_panel_sec_' + id }
              : { type: 2, permission: { type: 2 }, data: fallbackCommand || ('/help ' + label), enter: session.isDirect },
          })),
        });
      }

      const remainingRows = Math.max(0, 5 - rows.length);
      const visibleActions = remainingRows > 0 ? actions.slice(0, remainingRows * 5) : [];
      const actionsPerRow = visibleActions.length <= remainingRows
        ? 1
        : Math.min(5, Math.ceil(visibleActions.length / remainingRows));
      for (let i = 0; i < visibleActions.length; i += actionsPerRow) {
        rows.push({
          buttons: visibleActions.slice(i, i + actionsPerRow).map(({ name, label, buttonId, mode = 'auto' }) => {
            const displayLabel = label || name;
            let buttonAction;
            if (mode === 'input') {
              buttonAction = { type: 2, permission: { type: 2 }, data: name, enter: false };
            } else if (useCallback) {
              buttonAction = { type: 1, permission: { type: 2 }, data: buttonId };
            } else {
              buttonAction = { type: 2, permission: { type: 2 }, data: name, enter: mode === 'execute' ? true : session.isDirect };
            }
            return {
              id: buttonId,
              render_data: { label: displayLabel, visited_label: displayLabel, style: 1 },
              action: buttonAction,
            };
          }),
        });
      }

      const bannerAlt = String(config.bannerAlt || '菜单横幅').replace(/[\[\]\r\n]/g, '');
      const bannerWidth = Number.isSafeInteger(config.bannerWidth) && config.bannerWidth > 0 ? config.bannerWidth : 480;
      const bannerHeight = Number.isSafeInteger(config.bannerHeight) && config.bannerHeight > 0 ? config.bannerHeight : 270;
      const quickLink = quickCommand
        ? `<qqbot-cmd-input text="${encodeURIComponent(quickCommand)}" show="${encodeURIComponent(quickLabel || quickCommand)}" reference="false" />`
        : '';
      const subline = [subtitle, quickLink].filter(Boolean).join('　|　');

      session.seq ||= 0;
      const send = async image => {
        const content = [
          image && `![${bannerAlt} #${bannerWidth}px #${bannerHeight}px](${image})`,
          `**${title || 'Koishi 快捷菜单'}**`,
          subline,
        ].filter(Boolean).join('\n\n');
        attempted = true;
        const body = {
          msg_type: 2,
          msg_id: session.messageId,
          msg_seq: ++session.seq,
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
        if (!banner || !rejectedMessage(err.response) || ![304010, 40035008, 40035009, 40035010].includes(code)) throw err;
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

  async function handleButton(session, resolveAction) {
    const raw = session.qq || session.event?._data;
    const { id, data } = session.event?.button || {};
    if (session.platform !== 'qq' || session.isDirect || !session.userId || !session.channelId
      || raw?.t !== 'INTERACTION_CREATE' || raw.d?.type !== 11 || raw.d?.group_openid !== session.channelId
      || typeof data !== 'string') return;
    // QQ can still deliver clicks from messages sent under the old package name.
    const isSection = data.startsWith('qq_panel_sec_');
    const isButton = data.startsWith('qq_panel_btn_');
    if (!isSection && !isButton) return;
    if (isButton && (!raw.id || (id != null && id !== data)
      || (raw.d.group_member_openid && raw.d.group_member_openid !== session.userId))) return;
    const eventId = raw.id || raw.d.id;
    if (!eventId || !isFresh(session)) return;
    const handler = resolveAction(session, { kind: isSection ? 'section' : 'button', data });
    if (!handler) return;

    const api = session.bot.internal;
    if (isButton && raw.d?.id) {
      const now = Date.now();
      for (const [key, expires] of handledInteractions) {
        if (expires > now) break;
        handledInteractions.delete(key);
      }
      const dedupKey = JSON.stringify([session.selfId || session.bot?.selfId || '', session.channelId, session.userId, raw.d.id]);
      if (handledInteractions.has(dedupKey)) {
        try { if (session.bot.config?.manualAcknowledge) await api.acknowledgeInteraction(raw.d.id, { code: 0 }); }
        catch {}
        return;
      }
      if (handledInteractions.size >= MAX_HANDLED_INTERACTIONS) {
        handledInteractions.delete(handledInteractions.keys().next().value);
      }
      handledInteractions.set(dedupKey, now + INTERACTION_DEDUP_MS);
    }

    try {
      if (session.bot.config?.manualAcknowledge) await api.acknowledgeInteraction(raw.d.id, { code: 0 });
      const wrapped = wrapInteractionSession(session, eventId);
      const reply = await handler(wrapped);
      if (!reply) return;
      session.seq ||= 0;
      await api.sendMessage(session.channelId, {
        msg_type: 0,
        event_id: eventId,
        msg_seq: ++session.seq,
        content: h.unescape(String(reply)),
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

module.exports = { createQQButtonMenuTransport, isBareGroupMention };
