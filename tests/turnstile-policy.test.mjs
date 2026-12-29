import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  isAutomatedBrowser,
  classifyTurnstileErrorCode,
  decideTurnstileErrorAction,
} from '../src/lib/turnstile-policy.ts';

test('偵測自動化／內建瀏覽器環境：Antigravity、HeadlessChrome、webdriver 回傳 true，一般 Chrome/Safari 回傳 false', () => {
  assert.equal(
    isAutomatedBrowser({
      webdriver: false,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36 Antigravity/2.43.1',
    }),
    true
  );
  assert.equal(
    isAutomatedBrowser({
      webdriver: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36',
    }),
    true
  );
  assert.equal(
    isAutomatedBrowser({
      webdriver: false,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0.0.0 Safari/537.36',
    }),
    true
  );
  assert.equal(
    isAutomatedBrowser({
      webdriver: false,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
    }),
    false
  );
  assert.equal(
    isAutomatedBrowser({
      webdriver: false,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15',
    }),
    false
  );
});

test('分類 Turnstile 錯誤碼：110*/400*/render/timeout 為 config，300*/600*/200* 為 transient', () => {
  assert.equal(classifyTurnstileErrorCode('110200'), 'config');
  assert.equal(classifyTurnstileErrorCode('turnstile:110100'), 'config');
  assert.equal(classifyTurnstileErrorCode('400020'), 'config');
  assert.equal(classifyTurnstileErrorCode('turnstile-render'), 'config');
  assert.equal(classifyTurnstileErrorCode('turnstile-timeout'), 'config');

  assert.equal(classifyTurnstileErrorCode('300010'), 'transient');
  assert.equal(classifyTurnstileErrorCode('turnstile:300030'), 'transient');
  assert.equal(classifyTurnstileErrorCode('600010'), 'transient');
  assert.equal(classifyTurnstileErrorCode('200500'), 'transient');

  assert.equal(classifyTurnstileErrorCode(''), 'unknown');
  assert.equal(classifyTurnstileErrorCode('999999'), 'unknown');
});

test('自動化瀏覽器出錯：不自動重試、不記失敗代碼也不送即時告警', () => {
  const action = decideTurnstileErrorAction({
    code: '300010',
    retryCount: 0,
    automated: true,
  });
  assert.equal(action.shouldAutoRetry, false);
  assert.equal(action.shouldTrackStatFailCode, false);
  assert.equal(action.shouldTrackStatCountOnly, false);
  assert.equal(action.shouldReportBackend, false);
  assert.match(action.userMessage, /Chrome|Safari/);
});

test('真人瀏覽器首次遇到 300010：先自動重試一次，不立刻上報警報', () => {
  const action = decideTurnstileErrorAction({
    code: '300010',
    retryCount: 0,
    automated: false,
  });
  assert.equal(action.shouldAutoRetry, true);
  assert.equal(action.shouldTrackStatFailCode, false);
  assert.equal(action.shouldTrackStatCountOnly, false);
  assert.equal(action.shouldReportBackend, false);
});

test('真人瀏覽器重試後仍 300010：停止重試、只記錄匿名次數、不發即時故障告警並給恢復提示', () => {
  const action = decideTurnstileErrorAction({
    code: '300010',
    retryCount: 1,
    automated: false,
  });
  assert.equal(action.shouldAutoRetry, false);
  assert.equal(action.shouldTrackStatFailCode, false);
  assert.equal(action.shouldTrackStatCountOnly, true);
  assert.equal(action.shouldReportBackend, false);
  assert.match(action.userMessage, /重新驗證/);
});

test('網站設定錯誤 110200：不重試、立刻記失敗代碼並上報後端即時告警', () => {
  const action = decideTurnstileErrorAction({
    code: '110200',
    retryCount: 0,
    automated: false,
  });
  assert.equal(action.shouldAutoRetry, false);
  assert.equal(action.shouldTrackStatFailCode, true);
  assert.equal(action.shouldReportBackend, true);
});

test('未知錯誤碼：先重試一次，重試後仍失敗才上報', () => {
  const first = decideTurnstileErrorAction({
    code: '999999',
    retryCount: 0,
    automated: false,
  });
  assert.equal(first.shouldAutoRetry, true);
  assert.equal(first.shouldReportBackend, false);

  const second = decideTurnstileErrorAction({
    code: '999999',
    retryCount: 1,
    automated: false,
  });
  assert.equal(second.shouldAutoRetry, false);
  assert.equal(second.shouldTrackStatFailCode, true);
  assert.equal(second.shouldReportBackend, true);
});
