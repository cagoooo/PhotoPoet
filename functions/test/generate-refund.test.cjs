const {test} = require('node:test');
const assert = require('node:assert/strict');

test('Gemini 失敗時退回額度並保留 429 狀態', async () => {
  const auth = require('../lib/auth-quota');
  const turnstile = require('../lib/turnstile');
  const line = require('../lib/notify-line');
  const chat = require('../lib/notify-google-chat');
  const https = require('firebase-functions/v2/https');
  const oldOnRequest = https.onRequest;
  https.onRequest = (_options, handler) => handler;
  let refund = null;
  auth.verifyIdToken = async () => ({uid: 'test-user', name: '測試'});
  auth.consumeQuota = async () => ({ok: true, remaining: 2, day: '2026-01-01'});
  auth.refundQuota = async (uid, day) => { refund = {uid, day}; return 3; };
  auth.recordDailyStat = async () => {};
  turnstile.verifyTurnstile = async () => ({ok: true});
  line.notifyAdmin = async () => {};
  chat.notifyGoogleChat = async () => ({ok: true});
  process.env.GOOGLE_GENAI_API_KEY = 'test-key';
  const oldFetch = global.fetch;
  global.fetch = async () => ({
    ok: false, status: 429,
    json: async () => ({error: {message: 'quota exceeded'}}),
  });
  try {
    const {generatePoem} = require('../lib/index');
    let result;
    const res = {
      status(code) { this.code = code; return this; },
      json(body) { result = {code: this.code, body}; return this; },
      setHeader() {},
    };
    await generatePoem({
      method: 'POST', headers: {authorization: 'Bearer test'},
      body: {photo: 'data:image/png;base64,YWJj', turnstileToken: 'test'},
    }, res);
    assert.deepEqual(refund, {uid: 'test-user', day: '2026-01-01'});
    assert.equal(result.code, 429);
    assert.equal(result.body.refunded, true);
    assert.equal(result.body.remaining, 3);
  } finally {
    global.fetch = oldFetch;
    https.onRequest = oldOnRequest;
    delete process.env.GOOGLE_GENAI_API_KEY;
  }
});
