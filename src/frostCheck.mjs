import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, getForecast, alertGrid } from './shared.mjs';

async function scanAll(TableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({ TableName, ExclusiveStartKey }));
    items.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

export const handler = async (event = {}) => {
  const farmers = await scanAll(process.env.FARMERS_TABLE);
  const grids = {};
  for (const f of farmers) (grids[f.gridId] ??= []).push(f);
  const forced = event.forceMinTemp != null; // for testing only
  const results = [];
  for (const [gridId, list] of Object.entries(grids)) {
    try { // one bad grid must not stop the others
      const fc = forced ? { minTemp: Number(event.forceMinTemp), cloud: 0, wind: 2 }
                        : await getForecast(list[0].lat, list[0].lon);
      results.push(await alertGrid(gridId, list, fc, { demo: forced }));
    } catch (e) {
      console.error('grid failed', gridId, e);
      results.push({ gridId, error: e.message });
    }
  }
  console.log(JSON.stringify(results));
  return results;
};
