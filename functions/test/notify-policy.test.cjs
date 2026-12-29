const {test} = require('node:test');
const assert = require('node:assert/strict');
const {
  maskDisplayName,
  classifyGeminiError,
  shouldNotifyClientError,
} = require('../lib/notify-policy');
const {cardToPreviewText, buildCardsV2} = require('../lib/notify-google-chat');
const {GeminiRequestError} = require('../lib/poem-gemini');

test('公開姓名去識別化：中文2字/3字/英文/空白/已遮罩皆正確處理', () => {
  assert.equal(maskDisplayName(''), '匿名詩人');
  assert.equal(maskDisplayName(null), '匿名詩人');
  assert.equal(maskDisplayName('匿名詩人'), '匿名詩人');
  assert.equal(maskDisplayName('王明'), '王O');
  assert.equal(maskDisplayName('林小美'), '林O美');
  assert.equal(maskDisplayName('歐陽小明'), '歐OO明');
  assert.equal(maskDisplayName('林O美'), '林O美');
  assert.equal(maskDisplayName('teacher@example.com'), 't****r');
  assert.equal(maskDisplayName('Al'), 'A*');
});

test('Gemini 錯誤分類：逾時、安全過濾、429、503、空白回應各司其職', () => {
  const timeoutErr = classifyGeminiError(new GeminiRequestError('逾時', 504, 'timeout'));
  assert.equal(timeoutErr.category, 'timeout');
  assert.equal(timeoutErr.httpStatus, 504);
  assert.equal(timeoutErr.alertStatus, 'warning');

  const safetyErr = classifyGeminiError(new GeminiRequestError('SAFETY', 422, 'safety-blocked'));
  assert.equal(safetyErr.category, 'safety-blocked');
  assert.equal(safetyErr.httpStatus, 422);
  assert.equal(safetyErr.alertStatus, 'warning');

  const quotaErr = classifyGeminiError(new GeminiRequestError('quota exceeded', 429, 'api-error'));
  assert.equal(quotaErr.category, 'quota-exhausted');
  assert.equal(quotaErr.httpStatus, 429);
  assert.equal(quotaErr.alertStatus, 'failed');

  const overloadErr = classifyGeminiError(new GeminiRequestError('overload', 503, 'api-error'));
  assert.equal(overloadErr.category, 'overload');
  assert.equal(overloadErr.alertStatus, 'warning');

  const emptyErr = classifyGeminiError(new GeminiRequestError('AI 模型未能產生有效的輸出。', 502, 'empty-output'));
  assert.equal(emptyErr.category, 'empty-output');
  assert.equal(emptyErr.alertStatus, 'failed');
});

test('前端錯誤通知過濾：真 bug 必推，使用者取消與網路瞬斷不洗版', () => {
  assert.equal(shouldNotifyClientError({stage: 'window-error', message: 'TypeError: Cannot read properties'}), true);
  assert.equal(shouldNotifyClientError({stage: 'download-image', message: 'Canvas tainted'}), true);
  assert.equal(shouldNotifyClientError({stage: 'publish-poem', message: 'HTTP 500'}), true);
  assert.equal(shouldNotifyClientError({stage: 'auth-signin', code: 'auth/popup-closed-by-user', message: 'cancelled'}), false);
  assert.equal(shouldNotifyClientError({stage: 'auth-signin', code: 'auth/popup-blocked', message: 'popup blocked'}), false);
  assert.equal(shouldNotifyClientError({stage: 'generate', message: '今天的 3 次已用完'}), false);
  assert.equal(shouldNotifyClientError({stage: 'generate', message: 'Failed to fetch'}), false);
});

test('Turnstile 前端錯誤過濾：300*/600* 訪客環境失敗不洗版，110*/400*/render/timeout 仍即時告警', () => {
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile:300010',
      message: 'Cloudflare Turnstile 驗證錯誤（300010）',
    }),
    false
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile:300030',
      message: 'Cloudflare Turnstile 驗證錯誤（300030）',
    }),
    false
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile:600010',
      message: 'Cloudflare Turnstile 驗證錯誤（600010）',
    }),
    false
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile:110200',
      message: 'Cloudflare Turnstile 驗證錯誤（110200）',
    }),
    true
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile:400020',
      message: 'Cloudflare Turnstile 驗證錯誤（400020）',
    }),
    true
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile-render',
      message: 'Turnstile render failed',
    }),
    true
  );
  assert.equal(
    shouldNotifyClientError({
      stage: 'turnstile-error',
      code: 'turnstile-timeout',
      message: 'Cloudflare Turnstile 腳本載入逾時',
    }),
    true
  );
});

test('Google Chat 卡片包含【點亮詩意 Pro】前綴與絕對網址按鈕', () => {
  const card = {
    status: 'failed',
    dedupeKey: 'test-card',
    title: '生詩失敗',
    hero: '測試錯誤摘要',
    fields: [{icon: '💬', label: '原因', value: 'timeout'}],
    footerNote: '備註測試',
  };
  const preview = cardToPreviewText(card);
  assert.match(preview, /^🚨 【點亮詩意 Pro】生詩失敗/);
  const cards = buildCardsV2(card);
  const raw = JSON.stringify(cards);
  assert.ok(raw.includes('【點亮詩意 Pro】生詩失敗'));
  assert.ok(raw.includes('https://cagoooo.github.io/PhotoPoet/'));
  assert.ok(raw.includes('https://cagoooo.github.io/Akai/admin'));
});

test('deletePoemByOwner 拒絕無效 poemId，不誤打資料庫', async () => {
  const {deletePoemByOwner} = require('../lib/auth-quota');
  const res = await deletePoemByOwner('uid-1', '../bad');
  assert.deepEqual(res, {ok: false, status: 400, error: '無效的詩作編號'});
});
