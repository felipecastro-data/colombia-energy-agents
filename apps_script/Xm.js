/**
 * XM public API (Colombian wholesale energy market): fetch and aggregate to one
 * row per day. The aggregation functions are pure so they can be tested in Node
 * (apps_script/test/xm_test.js) against the Mac's DuckDB numbers.
 */

const XM_API = 'https://servapibi.xm.com.co';
const XM_MAX_DAYS = 31; // XM limit per request

// [metricId, entity, endpoint]
const XM_METRICS = [
  ['PrecBolsNaci', 'Sistema', 'hourly'],      // spot price, COP/kWh
  ['DemaReal', 'Sistema', 'hourly'],          // real demand, kWh
  ['Gene', 'Recurso', 'hourly'],              // generation per plant, kWh
  ['PorcVoluUtilDiar', 'Sistema', 'daily'],   // reservoir level, fraction
  ['AporEner', 'Sistema', 'daily'],           // hydro inflows, kWh
  ['AporEnerMediHist', 'Sistema', 'daily'],   // historical-mean inflows, kWh
  ['factorEmisionCO2e', 'Sistema', 'hourly'], // grid emission factor, gCO2e/kWh
];

// Columns of the "daily" sheet, in order.
const DAILY_COLUMNS = [
  'date', 'price_avg', 'price_min', 'price_max', 'demand_gwh',
  'hydro_gwh', 'thermal_gwh', 'solar_gwh', 'wind_gwh', 'cogen_gwh', 'other_gwh',
  'reservoir_pct', 'inflows_gwh', 'inflows_mean_gwh', 'co2_g_kwh',
];

const PLANT_TYPE_COLUMN = {
  HIDRAULICA: 'hydro_gwh',
  TERMICA: 'thermal_gwh',
  SOLAR: 'solar_gwh',
  EOLICA: 'wind_gwh',
  COGENERADOR: 'cogen_gwh',
};

function toNumber_(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

/** Hourly values (Hour01..Hour24) of one HourlyEntities entry. */
function hourValues_(values) {
  const out = [];
  for (let h = 1; h <= 24; h++) {
    const n = toNumber_(values['Hour' + (h < 10 ? '0' + h : h)]);
    if (n !== null) out.push(n);
  }
  return out;
}

/**
 * Aggregate raw XM responses into daily rows.
 * @param {Object} items  metricId -> array of XM "Items" (all chunks concatenated)
 * @param {Object} plantTypes  plant code -> type (HIDRAULICA, TERMICA, ...)
 * @return {Object[]} rows keyed by DAILY_COLUMNS, sorted by date
 */
function aggregateDaily_(items, plantTypes) {
  const days = {};
  const day = (d) => (days[d] = days[d] || { date: d });
  const r = (x, digits) => (x === null ? null : Number(x.toFixed(digits)));

  for (const item of items.PrecBolsNaci || []) {
    for (const ent of item.HourlyEntities || []) {
      const v = hourValues_(ent.Values);
      if (!v.length) continue;
      const row = day(item.Date);
      row.price_avg = r(v.reduce((a, b) => a + b, 0) / v.length, 2);
      row.price_min = r(Math.min.apply(null, v), 2);
      row.price_max = r(Math.max.apply(null, v), 2);
    }
  }
  for (const item of items.DemaReal || []) {
    for (const ent of item.HourlyEntities || []) {
      const v = hourValues_(ent.Values);
      if (v.length) day(item.Date).demand_gwh = r(v.reduce((a, b) => a + b, 0) / 1e6, 3);
    }
  }
  for (const item of items.Gene || []) {
    const row = day(item.Date);
    for (const ent of item.HourlyEntities || []) {
      const kwh = hourValues_(ent.Values).reduce((a, b) => a + b, 0);
      const col = PLANT_TYPE_COLUMN[plantTypes[ent.Values.code]] || 'other_gwh';
      row[col] = (row[col] || 0) + kwh / 1e6;
    }
    for (const col of Object.values(PLANT_TYPE_COLUMN).concat('other_gwh')) {
      row[col] = r(row[col] || 0, 3);
    }
  }
  const daily = (metric, col, scale, digits) => {
    for (const item of items[metric] || []) {
      for (const ent of item.DailyEntities || []) {
        const n = toNumber_(ent.Values ? ent.Values.Value : ent.Value);
        if (n !== null) day(item.Date)[col] = r(n * scale, digits);
      }
    }
  };
  daily('PorcVoluUtilDiar', 'reservoir_pct', 100, 2);
  daily('AporEner', 'inflows_gwh', 1e-6, 3);
  daily('AporEnerMediHist', 'inflows_mean_gwh', 1e-6, 3);
  for (const item of items.factorEmisionCO2e || []) {
    for (const ent of item.HourlyEntities || []) {
      const v = hourValues_(ent.Values);
      if (v.length) day(item.Date).co2_g_kwh = r(v.reduce((a, b) => a + b, 0) / v.length, 1);
    }
  }

  return Object.keys(days).sort().map((d) => {
    const row = {};
    for (const c of DAILY_COLUMNS) row[c] = days[d][c] === undefined ? null : days[d][c];
    return row;
  });
}

// ---- fetching (Apps Script runtime) -------------------------------------------

function xmPost_(path, body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = UrlFetchApp.fetch(XM_API + '/' + path, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() === 200) return JSON.parse(res.getContentText());
    Utilities.sleep(1000 * Math.pow(2, attempt));
  }
  throw new Error('XM API failed for ' + JSON.stringify(body));
}

function isoDate_(d) {
  return Utilities.formatDate(d, 'America/Bogota', 'yyyy-MM-dd');
}

function addDays_(d, n) {
  return new Date(d.getTime() + n * 86400000);
}

/** All Items of one metric between two dates, fetched in 31-day chunks. */
function xmRange_(metric, entity, endpoint, start, end) {
  let out = [];
  for (let cursor = start; cursor <= end; cursor = addDays_(cursor, XM_MAX_DAYS)) {
    const chunkEnd = new Date(Math.min(addDays_(cursor, XM_MAX_DAYS - 1).getTime(), end.getTime()));
    const data = xmPost_(endpoint, {
      MetricId: metric,
      StartDate: isoDate_(cursor),
      EndDate: isoDate_(chunkEnd),
      Entity: entity,
    });
    out = out.concat(data.Items || []);
  }
  return out;
}

function xmPlantTypes_() {
  const data = xmPost_('lists', { MetricId: 'ListadoRecursos' });
  const types = {};
  for (const item of data.Items || []) {
    const v = item.ListEntities[0].Values;
    types[v.Code] = v.Type;
  }
  return types;
}

/** Fetch every metric for [start, end] and return daily rows. */
function xmDailyRows_(start, end) {
  const items = {};
  for (const [metric, entity, endpoint] of XM_METRICS) {
    items[metric] = xmRange_(metric, entity, endpoint, start, end);
  }
  return aggregateDaily_(items, xmPlantTypes_());
}

if (typeof module !== 'undefined') module.exports = { aggregateDaily_, DAILY_COLUMNS, XM_METRICS };
