import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const polly = new PollyClient({ region: process.env.POLLY_REGION || process.env.AWS_REGION });
const s3 = new S3Client({});

// ~11 km x 11 km square
export const gridOf = (lat, lon) => `${lat.toFixed(1)}_${lon.toFixed(1)}`;

const TG = () => `https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}`;
export const tg = (method, body) => fetch(`${TG()}/${method}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(r => r.json());

export const todayIST = (plusDays = 0) =>
  new Date(Date.now() + 5.5 * 3600e3 + plusDays * 864e5).toISOString().slice(0, 10);

// Tonight = 6 PM today to 8 AM tomorrow (IST)
export async function getForecast(lat, lon) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&hourly=temperature_2m,cloud_cover,wind_speed_10m&timezone=Asia%2FKolkata&forecast_days=2';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const h = (await res.json()).hourly;
  const from = `${todayIST()}T18:00`, to = `${todayIST(1)}T08:00`;
  const idx = h.time.flatMap((t, i) => (t >= from && t <= to ? [i] : []));
  if (!idx.length) throw new Error('No forecast hours for tonight');
  const avg = arr => idx.reduce((s, i) => s + arr[i], 0) / idx.length;
  return {
    minTemp: Math.min(...idx.map(i => h.temperature_2m[i])),
    cloud: Math.round(avg(h.cloud_cover)),
    wind: Math.round(avg(h.wind_speed_10m) * 10) / 10,
  };
}

// Frost forms on clear, calm, cold nights
export const riskOf = ({ minTemp, cloud, wind }) =>
  minTemp <= 2 ? 'SEVERE' : minTemp <= 4 && (cloud < 30 || wind < 8) ? 'RISK' : 'SAFE';

const MESSAGES = {
  SEVERE: t => `ज़रूरी चेतावनी! आज रात आपके इलाके में तेज़ पाला पड़ने का खतरा है। तापमान ${t} डिग्री तक गिर सकता है। शाम को ही खेत में हल्की सिंचाई कर दें, रात में खेत की मेड़ पर धुआँ करें, और नर्सरी को ढक दें।`,
  RISK: t => `किसान भाई ध्यान दें। आज रात आपके इलाके में पाला पड़ सकता है। तापमान लगभग ${t} डिग्री तक गिर सकता है। शाम को खेत में हल्की सिंचाई करें और नर्सरी को ढक दें।`,
};

async function hindiVoice(Text) {
  const say = (Engine, VoiceId) => polly.send(new SynthesizeSpeechCommand(
    { Text, Engine, VoiceId, LanguageCode: 'hi-IN', OutputFormat: 'mp3' }));
  const res = await say('neural', 'Kajal').catch(() => say('standard', 'Aditi'));
  return res.AudioStream.transformToByteArray();
}

async function sendAudio(chatId, audio, caption, alertKey) {
  const reply_markup = { inline_keyboard: [[{ text: '✅ समझ गया', callback_data: `ok|${alertKey}` }]] };
  if (typeof audio === 'string') return tg('sendAudio', { chat_id: chatId, audio, caption, reply_markup });
  const form = new FormData(); // first farmer: upload the MP3 itself
  form.append('chat_id', chatId);
  form.append('caption', caption);
  form.append('title', 'पाला अलर्ट');
  form.append('reply_markup', JSON.stringify(reply_markup));
  form.append('audio', new Blob([audio], { type: 'audio/mpeg' }), 'paala-alert.mp3');
  return fetch(`${TG()}/sendAudio`, { method: 'POST', body: form }).then(r => r.json());
}

// Work once per grid (1 forecast, 1 voice), send once per farmer (conditional write)
export async function alertGrid(gridId, farmers, fc, { demo = false } = {}) {
  const date = todayIST(), risk = riskOf(fc), alertKey = `${gridId}#${date}`;
  await ddb.send(new PutCommand({ TableName: process.env.FORECASTS_TABLE,
    Item: { gridId, date, ...fc, risk, demo, farmers: farmers.length, checkedAt: new Date().toISOString() } }));
  if (risk === 'SAFE' || !farmers.length) return { gridId, risk, sent: 0 };

  const text = MESSAGES[risk](Math.round(fc.minTemp));
  let mp3 = null; // synthesized lazily: no Polly cost if everyone was already alerted
  let fileId, sent = 0, skipped = 0, failed = 0;
  for (const f of farmers) {
    try { // claim this farmer's alert; fails if it already exists
      await ddb.send(new PutCommand({ TableName: process.env.ALERTS_TABLE,
        Item: { alertKey, chatId: f.chatId, gridId, date, risk, demo, status: 'PENDING' },
        ConditionExpression: 'attribute_not_exists(chatId)' }));
    } catch (e) {
      if (e.name === 'ConditionalCheckFailedException') { skipped++; continue; }
      throw e;
    }
    if (!fileId && !mp3) {
      mp3 = await hindiVoice(text); // ONE voice file per grid
      await s3.send(new PutObjectCommand({ Bucket: process.env.AUDIO_BUCKET,
        Key: `audio/${gridId}/${date}-${risk}.mp3`, Body: mp3, ContentType: 'audio/mpeg' }));
    }
    let res;
    try { res = await sendAudio(f.chatId, fileId ?? mp3, text, alertKey); }
    catch (e) { res = { ok: false, description: e.message }; }
    fileId ??= res.result?.audio?.file_id; // reuse Telegram's copy after the first upload
    await ddb.send(new UpdateCommand({ TableName: process.env.ALERTS_TABLE,
      Key: { alertKey, chatId: f.chatId },
      UpdateExpression: 'SET #s = :s, sentAt = :t, #e = :e',
      ExpressionAttributeNames: { '#s': 'status', '#e': 'error' },
      ExpressionAttributeValues: { ':s': res.ok ? 'SENT' : 'FAILED', ':t': new Date().toISOString(),
        ':e': res.ok ? null : String(res.description ?? 'unknown') } }));
    if (res.ok) sent++; else failed++;
  }
  return { gridId, risk, minTemp: fc.minTemp, sent, skipped, failed };
}
