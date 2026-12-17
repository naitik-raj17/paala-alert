import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, todayIST, alertGrid } from './shared.mjs';

const json = (statusCode, body) => ({ statusCode,
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const scan = async TableName => {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({ TableName, ExclusiveStartKey }));
    items.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
};
const { FARMERS_TABLE, FORECASTS_TABLE, ALERTS_TABLE } = process.env;

export const handler = async (event) => {
  if (event.headers?.['x-admin-key'] !== process.env.ADMIN_KEY) return json(401, { error: 'unauthorized' });
  const date = todayIST();

  if (event.routeKey === 'GET /dashboard') {
    const [farmers, forecasts, alerts] = await Promise.all(
      [scan(FARMERS_TABLE), scan(FORECASTS_TABLE), scan(ALERTS_TABLE)]);
    const grids = {};
    for (const f of farmers)
      (grids[f.gridId] ??= { gridId: f.gridId, lat: f.lat, lon: f.lon,
        farmers: 0, sent: 0, confirmed: 0, failed: 0, risk: null, minTemp: null }).farmers++;
    for (const fc of forecasts)
      if (fc.date === date && grids[fc.gridId])
        Object.assign(grids[fc.gridId], { risk: fc.risk, minTemp: fc.minTemp, cloud: fc.cloud,
          wind: fc.wind, demo: fc.demo, checkedAt: fc.checkedAt });
    for (const a of alerts) if (a.date === date && grids[a.gridId]) {
      if (a.status === 'SENT' || a.status === 'CONFIRMED') grids[a.gridId].sent++;
      if (a.status === 'CONFIRMED') grids[a.gridId].confirmed++;
      if (a.status === 'FAILED') grids[a.gridId].failed++;
    }
    return json(200, { date, grids: Object.values(grids).sort((a, b) => b.farmers - a.farmers) });
  }

  if (event.routeKey === 'POST /simulate') { // demo mode: pretend tonight is cold
    let body;
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'bad json' }); }
    const { gridId, minTemp = 1 } = body;
    if (!gridId || !Number.isFinite(Number(minTemp))) return json(400, { error: 'gridId and numeric minTemp required' });
    const farmers = (await scan(FARMERS_TABLE)).filter(f => f.gridId === gridId);
    if (!farmers.length) return json(404, { error: 'no farmers in this area' });
    return json(200, await alertGrid(gridId, farmers, { minTemp: Number(minTemp), cloud: 0, wind: 2 }, { demo: true }));
  }
  return json(404, { error: 'not found' });
};
