import { PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, gridOf, tg } from './shared.mjs';

const askLocation = chat_id => tg('sendMessage', { chat_id,
  text: 'नमस्ते! पाला अलर्ट पाने के लिए नीचे बटन दबाकर अपनी लोकेशन भेजें।',
  reply_markup: { keyboard: [[{ text: '📍 लोकेशन भेजें', request_location: true }]],
    resize_keyboard: true, one_time_keyboard: true } });

export const handler = async (event) => {
  // Only Telegram knows this secret, so fake requests are rejected
  if (event.headers?.['x-telegram-bot-api-secret-token'] !== process.env.WEBHOOK_SECRET) return { statusCode: 401 };
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body;
    const update = JSON.parse(raw || '{}');
    const msg = update.message;

    if (msg?.location) {
      const { latitude: lat, longitude: lon } = msg.location;
      await ddb.send(new PutCommand({ TableName: process.env.FARMERS_TABLE, Item: {
        chatId: String(msg.chat.id), name: msg.from?.first_name ?? '', lat, lon,
        gridId: gridOf(lat, lon), joinedAt: new Date().toISOString() } }));
      await tg('sendMessage', { chat_id: msg.chat.id,
        text: 'धन्यवाद! पाला पड़ने की संभावना होने पर हम आपको शाम को सूचना भेजेंगे।',
        reply_markup: { remove_keyboard: true } });
    } else if (msg?.chat) {
      // /start or anything else (text, sticker, voice): ask for the location again
      await askLocation(msg.chat.id);
    } else if (update.callback_query) {
      const cq = update.callback_query; // data = "ok|<alertKey>"
      const alertKey = cq.data?.split('|')[1];
      if (alertKey && cq.message) {
        await ddb.send(new UpdateCommand({ TableName: process.env.ALERTS_TABLE,
          Key: { alertKey, chatId: String(cq.message.chat.id) },
          ConditionExpression: 'attribute_exists(chatId)',
          UpdateExpression: 'SET #s = :c, confirmedAt = :t',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':c': 'CONFIRMED', ':t': new Date().toISOString() } }))
          .catch(e => { if (e.name !== 'ConditionalCheckFailedException') throw e; });
      }
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'धन्यवाद 🙏' });
    }
  } catch (e) {
    // Always 200 so Telegram doesn't retry the same update forever
    console.error('telegram update failed', e);
  }
  return { statusCode: 200 };
};
