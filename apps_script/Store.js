/**
 * Google Sheet storage: daily market data, the question queue, reports and a
 * refresh log. Dates are stored as plain text (yyyy-MM-dd) to avoid time zones.
 */

const SHEETS = {
  // Getter: files load in alphabetical order and Xm.js (which defines it) loads later.
  get daily() { return DAILY_COLUMNS; },
  questions: ['id', 'asked_at', 'question', 'mode', 'status', 'started_at', 'answered_at',
              'answer', 'report_name', 'cost_usd', 'duration_s', 'session_id', 'error'],
  reports: ['name', 'updated_at', 'markdown'],
  log: ['at', 'action', 'rows', 'status', 'message'],
};
const MAX_CELL = 45000; // Sheets cell limit is 50k characters

function ss_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@'); // keep ids and dates as text
  }
  return sh;
}

/** All rows of a sheet as objects. */
function readAll_(name) {
  const sh = sheet_(name);
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  const cols = SHEETS[name];
  return sh.getRange(2, 1, n, cols.length).getValues().map((r, i) => {
    const o = { _row: i + 2 };
    cols.forEach((c, j) => (o[c] = r[j] === '' ? null : r[j]));
    return o;
  });
}

function toRow_(name, obj) {
  return SHEETS[name].map((c) => {
    const v = obj[c];
    if (v === null || v === undefined) return '';
    return typeof v === 'string' && v.length > MAX_CELL ? v.slice(0, MAX_CELL) + ' …[truncated]' : v;
  });
}

/** Insert or replace rows by their first column (date / id / name). */
function upsert_(name, objs) {
  if (!objs.length) return 0;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = sheet_(name);
    const key = SHEETS[name][0];
    const existing = {};
    readAll_(name).forEach((r) => (existing[String(r[key])] = r._row));
    const appends = [];
    for (const o of objs) {
      const row = toRow_(name, o);
      const at = existing[String(o[key])];
      if (at) sh.getRange(at, 1, 1, row.length).setValues([row]);
      else appends.push(row);
    }
    if (appends.length) {
      sh.getRange(sh.getLastRow() + 1, 1, appends.length, appends[0].length).setValues(appends);
    }
    if (name === 'daily' && sh.getLastRow() > 2) {
      sh.getRange(2, 1, sh.getLastRow() - 1, SHEETS.daily.length).sort(1);
    }
    return objs.length;
  } finally {
    lock.releaseLock();
  }
}

/** Patch some fields of one row found by its key. */
function patch_(name, keyValue, fields) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const row = readAll_(name).find((r) => String(r[SHEETS[name][0]]) === String(keyValue));
    if (!row) throw new Error(name + ' ' + keyValue + ' not found');
    const merged = Object.assign({}, row, fields);
    sheet_(name).getRange(row._row, 1, 1, SHEETS[name].length).setValues([toRow_(name, merged)]);
    return merged;
  } finally {
    lock.releaseLock();
  }
}

function log_(action, rows, status, message) {
  const sh = sheet_('log');
  sh.appendRow([new Date().toISOString(), action, rows, status, message || '']);
  if (sh.getLastRow() > 201) sh.deleteRows(2, sh.getLastRow() - 201); // keep the last 200
}

// ---- market data refresh ------------------------------------------------------

/** Re-fetch the last `days` days (XM revises recent days) and upsert them. */
function refreshXm_(days) {
  const end = addDays_(new Date(), -1);
  const start = addDays_(end, -(days - 1));
  try {
    const rows = xmDailyRows_(start, end);
    upsert_('daily', rows);
    PropertiesService.getScriptProperties().setProperty('LAST_REFRESH', new Date().toISOString());
    log_('refresh', rows.length, 'ok', isoDate_(start) + ' .. ' + isoDate_(end));
    return rows.length;
  } catch (err) {
    log_('refresh', 0, 'failed', String(err));
    throw err;
  }
}

/** Time-driven trigger target (installed by setup). */
function nightlyRefresh() {
  refreshXm_(10);
}

// ---- setup --------------------------------------------------------------------

/**
 * One-time setup: create the sheets, backfill 120 days of market data and
 * install the daily 06:00 (Bogotá) refresh trigger. Safe to run again.
 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SHEET_ID') && SpreadsheetApp.getActiveSpreadsheet()) {
    props.setProperty('SHEET_ID', SpreadsheetApp.getActiveSpreadsheet().getId());
  }
  Object.keys(SHEETS).forEach(sheet_);
  const first = ss_().getSheetByName('Sheet1') || ss_().getSheetByName('Hoja 1');
  if (first && ss_().getSheets().length > 1) ss_().deleteSheet(first);

  if (!ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'nightlyRefresh')) {
    ScriptApp.newTrigger('nightlyRefresh').timeBased().everyDays(1).atHour(6).create();
  }
  if (readAll_('daily').length < 30) refreshXm_(120);
  props.setProperty('SETUP_DONE', new Date().toISOString());
  return { ok: true, days: readAll_('daily').length };
}
