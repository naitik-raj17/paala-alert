// Local tests with AWS and Telegram mocked out. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PollyClient } from '@aws-sdk/client-polly';
import { S3Client } from '@aws-sdk/client-s3';

Object.assign(process.env, { FARMERS_TABLE: 'F', ALERTS_TABLE: 'A', FORECASTS_TABLE: 'C',
  AUDIO_BUCKET: 'B', TELEGRAM_TOKEN: 'T', AWS_REGION: 'ap-south-1' });
const { ddb, gridOf, riskOf, alertGrid } = await import('../src/shared.mjs');

// In-memory DynamoDB that honours attribute_not_exists / attribute_exists
const db = new Map();
ddb.send = async cmd => {
  const { TableName, Item, Key, ConditionExpression } = cmd.input;
  const k = JSON.stringify([TableName, Item ? (Item.alertKey ?? Item.gridId) : Key.alertKey, Item ? (Item.chatId ?? Item.date) : Key.chatId]);
  if (ConditionExpression?.startsWith('attribute_not_exists') && db.has(k)) {
    throw Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' });
  }
  if (Item) db.set(k, Item);
  else db.set(k, { ...db.get(k), status: cmd.input.ExpressionAttributeValues[':s'] });
  return {};
};
let pollyCalls = 0, s3Calls = 0;
PollyClient.prototype.send = async () => { pollyCalls++; return { AudioStream: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } }; };
S3Client.prototype.send = async () => { s3Calls++; return {}; };
const sent = [];
globalThis.fetch = async (url, opts) => {
  const body = opts.body instanceof FormData ? Object.fromEntries([...opts.body].filter(([k]) => k !== 'audio')) : JSON.parse(opts.body);
  sent.push({ url, body, upload: opts.body instanceof FormData });
  return { json: async () => ({ ok: true, result: { audio: { file_id: 'FILE123' } } }) };
};

test('gridOf groups nearby farmers', () => {
  assert.equal(gridOf(28.6139, 77.2090), '28.6_77.2');
  assert.equal(gridOf(28.6139, 77.2090), gridOf(28.62, 77.21));
});

test('frost rule', () => {
  assert.equal(riskOf({ minTemp: 1, cloud: 90, wind: 20 }), 'SEVERE');
  assert.equal(riskOf({ minTemp: 3.5, cloud: 10, wind: 20 }), 'RISK');
  assert.equal(riskOf({ minTemp: 3.5, cloud: 90, wind: 5 }), 'RISK');
  assert.equal(riskOf({ minTemp: 3.5, cloud: 90, wind: 20 }), 'SAFE');
  assert.equal(riskOf({ minTemp: 8, cloud: 0, wind: 0 }), 'SAFE');
});

test('one voice per grid, upload once, never send twice', async () => {
  const farmers = [{ chatId: '1' }, { chatId: '2' }, { chatId: '3' }];
  const r1 = await alertGrid('28.6_77.2', farmers, { minTemp: 1, cloud: 0, wind: 2 }, { demo: true });
  assert.equal(r1.sent, 3);
  assert.equal(pollyCalls, 1);
  assert.equal(s3Calls, 1);
  assert.equal(sent.filter(s => s.upload).length, 1, 'MP3 uploaded once');
  assert.equal(sent.filter(s => s.body.audio === 'FILE123').length, 2, 'file_id reused');
  assert.match(sent[0].body.reply_markup, /ok\|28\.6_77\.2#/);

  const r2 = await alertGrid('28.6_77.2', farmers, { minTemp: 1, cloud: 0, wind: 2 }, { demo: true });
  assert.equal(r2.sent, 0);
  assert.equal(r2.skipped, 3);
  assert.equal(pollyCalls, 1, 'no Polly call when everyone already alerted');
});

test('safe night sends nothing', async () => {
  const n = sent.length;
  const r = await alertGrid('30.0_76.0', [{ chatId: '9' }], { minTemp: 10, cloud: 50, wind: 10 });
  assert.equal(r.risk, 'SAFE');
  assert.equal(sent.length, n);
});
