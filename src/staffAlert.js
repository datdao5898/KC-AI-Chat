const fs = require('fs');
const path = require('path');
const https = require('https');
const { updateAlertDelivery } = require('./db');

const ALERT_LOG = path.join(__dirname, '..', 'data', 'staff_alerts.log');

function requestJson(url, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers }
    }, res => {
      let body = '';
      res.on('data', d => body += d.toString());
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(body);
        else reject(new Error(`HTTP ${res.statusCode}: ${body}`));
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function getLarkTenantToken() {
  const appId = process.env.LARK_APP_ID || process.env.FEISHU_APP_ID || '';
  const appSecret = process.env.LARK_APP_SECRET || process.env.FEISHU_APP_SECRET || '';
  if (!appId || !appSecret) throw new Error('LARK_APP_ID/LARK_APP_SECRET not configured');
  const body = await requestJson('https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: appId,
    app_secret: appSecret
  });
  const data = JSON.parse(body);
  if (data.code !== 0 || !data.tenant_access_token) throw new Error(`Lark token error: ${body}`);
  return data.tenant_access_token;
}

function parseLarkReceiveIds() {
  const raw = [
    process.env.LARK_RECEIVE_IDS || '',
    process.env.LARK_RECEIVE_ID || '',
    process.env.LARK_CHAT_ID || '',
    process.env.FEISHU_RECEIVE_IDS || '',
    process.env.FEISHU_RECEIVE_ID || '',
    process.env.FEISHU_CHAT_ID || ''
  ].filter(Boolean).join(',');
  return [...new Set(raw.split(',').map(v => v.trim()).filter(Boolean))];
}

async function sendLarkMessage(message) {
  const receiveIds = parseLarkReceiveIds();
  const receiveIdType = process.env.LARK_RECEIVE_ID_TYPE || process.env.FEISHU_RECEIVE_ID_TYPE || 'chat_id';
  if (!receiveIds.length) throw new Error('LARK_RECEIVE_ID not configured');
  const token = await getLarkTenantToken();
  const results = [];
  const errors = [];

  for (const receiveId of receiveIds) {
    try {
      const body = await requestJson(`https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`, {
        receive_id: receiveId,
        msg_type: 'text',
        content: JSON.stringify({ text: message })
      }, { Authorization: `Bearer ${token}` });
      const data = JSON.parse(body);
      if (data.code !== 0) throw new Error(`Lark send error: ${body}`);
      results.push({ receiveId, messageId: data.data?.message_id || 'sent' });
    } catch (e) {
      errors.push({ receiveId, error: e.message });
    }
  }

  if (!results.length) {
    throw new Error(errors.map(e => `${e.receiveId}: ${e.error}`).join(' | ') || 'Lark send error');
  }

  return results;
}

function buildDashboardUrl(conversationId) {
  const base = String(
    process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 8660}`
  ).replace(/\/+$/, '');
  return `${base}/admin/conversations.html?conversation=${encodeURIComponent(conversationId)}`;
}

const CHANNEL_LABELS = { facebook: 'Facebook', zalo: 'Zalo', haravan_website: 'Website', haravan: 'Website' };

// "New message" pings are sent once per conversation: for its first message, and again
// only when the customer comes back after NEW_MESSAGE_ALERT_QUIET_MINUTES (default 120)
// without writing. Every message still restarts the quiet timer, so a long chat posts
// once. Staff-support alerts (notifyStaff) are not affected. State is in memory, so a
// restart can post each active conversation one more time.
const lastNewMessageAt = new Map();

function newMessageQuietMs() {
  const minutes = Number(process.env.NEW_MESSAGE_ALERT_QUIET_MINUTES);
  return (Number.isFinite(minutes) && minutes >= 0 ? minutes : 120) * 60 * 1000;
}

function shouldAnnounceNewMessage(conversationId, now = Date.now()) {
  if (!conversationId) return true;
  const key = String(conversationId);
  const last = lastNewMessageAt.get(key);
  lastNewMessageAt.set(key, now);
  if (lastNewMessageAt.size > 5000) {
    const cutoff = now - newMessageQuietMs();
    for (const [id, at] of lastNewMessageAt) if (at < cutoff) lastNewMessageAt.delete(id);
  }
  return last === undefined || now - last >= newMessageQuietMs();
}

function resetNewMessageAlertState() {
  lastNewMessageAt.clear();
}

// One Lark message when a conversation starts (or resumes after a quiet gap), so staff
// see every conversation, including the ones the AI answered, without one ping per message.
function formatNewMessageAlert({ channel, externalUserId, customer, text, status, reply, conversationId, sourceName, sourceKey }) {
  const name = String(customer?.name || '').trim();
  const phone = String(customer?.phone || '').trim();
  const email = String(customer?.email || '').trim();
  const contactLine = [
    name ? `Tên: ${name}` : '',
    phone ? `SĐT: ${phone}` : '',
    email ? `Email: ${email}` : '',
    customer?.company_name ? `Công ty: ${customer.company_name}` : '',
    customer?.tax_code ? `MST: ${customer.tax_code}` : ''
  ].filter(Boolean).join('\n');
  const replyText = String(reply || '').trim();

  return `KingCom - tin nhắn mới (${CHANNEL_LABELS[channel] || channel})

Nguồn: ${sourceName || sourceKey || CHANNEL_LABELS[channel] || channel}
Khách: ${externalUserId}
${contactLine ? `${contactLine}\n` : ''}
Tin nhắn của khách:
"${text}"

Trạng thái: ${status}${replyText ? `\n\nAI trả lời:\n"${replyText}"` : ''}

Xem hội thoại:
${buildDashboardUrl(conversationId)}`;
}

const INTENT_LABELS = {
  greeting: 'chào hỏi',
  general: 'hỏi chung',
  product_search: 'tìm sản phẩm',
  product_specs: 'thông số sản phẩm',
  price: 'hỏi giá',
  buy: 'muốn mua',
  order: 'đơn hàng',
  warranty: 'bảo hành/chính sách',
  human: 'gặp nhân viên',
  customer_info: 'thông tin khách',
  store_info: 'thông tin cửa hàng',
  catalog_info: 'danh mục sản phẩm'
};

function formatAlert({ channel, externalUserId, intent, reason, text, conversationId, sourceGroup, sourceName, sourceKey }) {
  const sourceLine = [sourceName ? `Nguồn: ${sourceName}` : '', sourceKey ? `Mã nguồn: ${sourceKey}` : ''].filter(Boolean).join('\n');
  return `KingCom - cần nhân viên hỗ trợ

Kênh: ${CHANNEL_LABELS[channel] || channel}
Khách: ${externalUserId}
Khách đang hỏi: ${INTENT_LABELS[intent] || intent || 'chưa rõ'}
Lý do: ${reason}
${sourceLine ? `\n${sourceLine}` : ''}

Tin nhắn của khách:
"${text}"

Xem hội thoại:
${buildDashboardUrl(conversationId)}

Gợi ý: kiểm tra dữ liệu sản phẩm/FAQ, trả lời khách thủ công, hoặc bổ sung dữ liệu nếu còn thiếu.`;
}

async function notifyNewMessage(payload) {
  if (process.env.LARK_ALERT_ENABLED === 'false') return { ok: true, skipped: 'lark_disabled' };
  if (process.env.NEW_MESSAGE_LARK_ALERT_ENABLED === 'false') return { ok: true, skipped: 'new_message_lark_disabled' };
  // everyMessage: the customer asked for staff instead of the AI, so each message reaches Lark.
  if (!payload.everyMessage && !shouldAnnounceNewMessage(payload.conversationId)) return { ok: true, skipped: 'conversation_already_announced' };

  const message = formatNewMessageAlert(payload);
  fs.mkdirSync(path.dirname(ALERT_LOG), { recursive: true });
  fs.appendFileSync(ALERT_LOG, `[${new Date().toISOString()}] new_message=${payload.conversationId || ''}\n${message}\n\n`, 'utf8');

  try {
    const result = await sendLarkMessage(message);
    return { ok: true, mode: 'lark', result };
  } catch (e) {
    console.error('Lark new message alert failed:', e.message);
    return { ok: false, error: e.message };
  }
}

async function notifyStaff(alertId, payload) {
  const message = formatAlert(payload);
  fs.mkdirSync(path.dirname(ALERT_LOG), { recursive: true });
  fs.appendFileSync(ALERT_LOG, `[${new Date().toISOString()}] alert=${alertId}\n${message}\n\n`, 'utf8');

  if (process.env.LARK_ALERT_ENABLED !== 'false') {
    try {
      const result = await sendLarkMessage(message);
      await updateAlertDelivery(alertId, 'sent_lark', JSON.stringify(result).slice(0, 500));
      return { ok: true, mode: 'lark', result };
    } catch (e) {
      console.error('Lark staff alert failed:', e.message);
    }
  }

  const token = process.env.STAFF_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
  const chatId = process.env.STAFF_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || '';
  if (!token || !chatId) {
    await updateAlertDelivery(alertId, 'logged', 'Lark send failed/disabled and Telegram token/chat_id not configured');
    console.warn('Staff alert logged only. Configure STAFF_TELEGRAM_BOT_TOKEN and STAFF_TELEGRAM_CHAT_ID, or enable LARK alerting.');
    return { ok: true, mode: 'logged' };
  }

  try {
    await requestJson(`https://api.telegram.org/bot${token}/sendMessage`, {
      chat_id: chatId,
      text: message,
      disable_web_page_preview: true
    });
    await updateAlertDelivery(alertId, 'sent', '');
    return { ok: true, mode: 'telegram' };
  } catch (e) {
    await updateAlertDelivery(alertId, 'failed', e.message);
    console.error('Staff Telegram alert failed:', e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = {
  notifyStaff,
  notifyNewMessage,
  formatAlert,
  formatNewMessageAlert,
  shouldAnnounceNewMessage,
  resetNewMessageAlertState,
  sendLarkMessage,
  buildDashboardUrl
};
