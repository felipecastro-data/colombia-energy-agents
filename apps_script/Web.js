/**
 * Web app entry points.
 *
 * The same code is deployed twice (apps_script/deploy.sh):
 *  - "dashboard": access = only me. doGet serves the dashboard; the page calls the
 *    owner-only functions below through google.script.run.
 *  - "mac-api":   access = anyone, so the Mac can reach it without a Google login.
 *    doGet refuses to show the dashboard to anyone but the owner, and every doPost
 *    action needs the token the Mac registered when it was paired.
 * The API can only read queued questions and write answers: it can never queue a
 * question, so it cannot make the Mac run a prompt.
 */

const OWNER_ONLY = 'This dashboard is private.';
const MAX_QUESTION = 1000;
const MODES = ['quick', 'thorough'];

function isOwner_() {
  const user = Session.getActiveUser().getEmail();
  return !!user && user === Session.getEffectiveUser().getEmail();
}

function requireOwner_() {
  if (!isOwner_()) throw new Error(OWNER_ONLY);
}

function doGet() {
  if (!isOwner_()) return HtmlService.createHtmlOutput(OWNER_ONLY);
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('Colombia Energy')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---- dashboard RPC (owner only, via google.script.run) -------------------------

function macStatus_() {
  const props = PropertiesService.getScriptProperties();
  const seen = props.getProperty('MAC_LAST_SEEN');
  return { paired: !!props.getProperty('MAC_TOKEN_HASH'), last_seen: seen };
}

function questionView_(q) {
  return {
    id: q.id, asked_at: q.asked_at, question: q.question, mode: q.mode, status: q.status,
    answered_at: q.answered_at, answer: q.answer, report_name: q.report_name,
    cost_usd: q.cost_usd, duration_s: q.duration_s, error: q.error,
  };
}

function getDashboard() {
  requireOwner_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SETUP_DONE')) return { needs_setup: true };
  return {
    daily: readAll_('daily').map((r) => {
      delete r._row;
      return r;
    }),
    questions: readAll_('questions').slice(-30).reverse().map(questionView_),
    reports: readAll_('reports').map((r) => ({ name: r.name, updated_at: r.updated_at })).reverse(),
    mac: macStatus_(),
    last_refresh: props.getProperty('LAST_REFRESH'),
    now: new Date().toISOString(),
  };
}

function getQuestions() {
  requireOwner_();
  return { questions: readAll_('questions').slice(-30).reverse().map(questionView_), mac: macStatus_() };
}

function ask(question, mode) {
  requireOwner_();
  question = String(question || '').trim();
  if (!question) throw new Error('Type a question first.');
  if (question.length > MAX_QUESTION) throw new Error('Keep questions under ' + MAX_QUESTION + ' characters.');
  if (MODES.indexOf(mode) < 0) mode = 'quick';
  const q = {
    id: Utilities.getUuid().slice(0, 8),
    asked_at: new Date().toISOString(),
    question: question,
    mode: mode,
    status: 'queued',
  };
  upsert_('questions', [q]);
  return questionView_(q);
}

function getReport(name) {
  requireOwner_();
  const r = readAll_('reports').find((x) => x.name === name);
  return r ? { name: r.name, updated_at: r.updated_at, markdown: r.markdown } : null;
}

function runSetup() {
  requireOwner_();
  return setup();
}

function refreshNow() {
  requireOwner_();
  return refreshXm_(10);
}

function unpairMac() {
  requireOwner_();
  PropertiesService.getScriptProperties().deleteProperty('MAC_TOKEN_HASH');
  return macStatus_();
}

// ---- Mac API (token protected, via doPost) -------------------------------------

function hash_(token) {
  return Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token), Utilities.Charset.UTF_8));
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'invalid JSON' });
  }
  const props = PropertiesService.getScriptProperties();
  const stored = props.getProperty('MAC_TOKEN_HASH');
  const token = String(body.token || '');
  if (token.length < 32) return json_({ ok: false, error: 'token required' });

  // Pairing: the first Mac to register sets the token (trust on first use).
  // Unpair from the dashboard to pair again.
  if (body.action === 'register') {
    if (stored && stored !== hash_(token)) return json_({ ok: false, error: 'already paired' });
    props.setProperty('MAC_TOKEN_HASH', hash_(token));
    return json_({ ok: true });
  }
  if (!stored || stored !== hash_(token)) return json_({ ok: false, error: 'unauthorized' });

  try {
    switch (body.action) {
      case 'poll': {
        props.setProperty('MAC_LAST_SEEN', new Date().toISOString());
        const queued = readAll_('questions')
          .filter((q) => q.status === 'queued')
          .map((q) => ({ id: q.id, question: q.question, mode: q.mode }));
        return json_({ ok: true, queued: queued });
      }
      case 'start':
        patch_('questions', body.id, { status: 'running', started_at: new Date().toISOString() });
        return json_({ ok: true });
      case 'answer': {
        const status = body.status === 'done' ? 'done' : 'failed';
        if (body.report_name && body.report_markdown) {
          upsert_('reports', [{ name: body.report_name, updated_at: new Date().toISOString(),
                                markdown: body.report_markdown }]);
        }
        patch_('questions', body.id, {
          status: status,
          answered_at: new Date().toISOString(),
          answer: body.answer || '',
          report_name: body.report_name || '',
          cost_usd: body.cost_usd === undefined ? '' : body.cost_usd,
          duration_s: body.duration_s === undefined ? '' : body.duration_s,
          session_id: body.session_id || '',
          error: body.error || '',
        });
        return json_({ ok: true });
      }
      case 'push_report':
        upsert_('reports', [{ name: String(body.name), updated_at: new Date().toISOString(),
                              markdown: String(body.markdown || '') }]);
        return json_({ ok: true });
      default:
        return json_({ ok: false, error: 'unknown action' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}
