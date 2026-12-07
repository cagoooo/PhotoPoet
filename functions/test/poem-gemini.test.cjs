const {test} = require('node:test');
const assert = require('node:assert/strict');
const {generatePoemWithGemini, isValidPhotoDataUri} = require('../lib/poem-gemini');

const input = {
  photoDataUri: 'data:image/jpeg;base64,YWJj',
  styleInstruction: '請寫一首現代詩',
  freshSeed: '換一個角度',
  isRegenerate: true,
};

test('傳送原圖、結構化格式及既有生成設定', async () => {
  let request;
  const result = await generatePoemWithGemini(input, 'test-key', async (url, options) => {
    request = {url, ...options, body: JSON.parse(options.body)};
    return {ok: true, status: 200, json: async () => ({
      candidates: [{content: {parts: [{text: JSON.stringify({poem: '一首詩'})}]}}],
    })};
  });
  assert.deepEqual(result, {poem: '一首詩'});
  assert.match(request.url, /gemini-2\.5-flash-lite:generateContent$/);
  assert.equal(request.headers['x-goog-api-key'], 'test-key');
  assert.deepEqual(request.body.contents[0].parts[1].inlineData, {mimeType: 'image/jpeg', data: 'YWJj'});
  assert.match(request.body.contents[0].parts[0].text, /換一個角度/);
  assert.deepEqual(request.body.generationConfig.thinkingConfig, {thinkingBudget: 0});
  assert.equal(request.body.generationConfig.temperature, 0.95);
  assert.equal(request.body.generationConfig.topP, 0.95);
  assert.equal(request.body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(request.body.generationConfig.responseJsonSchema.required, ['poem']);
});

test('原圖格式判斷與首次生成溫度', async () => {
  assert.equal(isValidPhotoDataUri(input.photoDataUri), true);
  assert.equal(isValidPhotoDataUri('data:text/plain;base64,YQ=='), false);
  await generatePoemWithGemini({...input, freshSeed: '', isRegenerate: false}, 'key', async (_, opts) => {
    assert.equal(JSON.parse(opts.body).generationConfig.temperature, 0.8);
    return {ok: true, status: 200, json: async () => ({
      candidates: [{content: {parts: [{text: '{"poem":"詩"}'}]}}],
    })};
  });
});

test('空結果與不正確格式都會失敗', async () => {
  for (const body of [{}, {candidates: [{content: {parts: [{text: '{}'}]}}]}, {
    candidates: [{content: {parts: [{text: '{"poem":""}'}]}}],
  }, {
    candidates: [{finishReason: 'MAX_TOKENS', content: {parts: [{text: '{"poem":"未完成"}'}]}}],
  }]) {
    await assert.rejects(generatePoemWithGemini(input, 'key', async () => ({
      ok: true, status: 200, json: async () => body,
    })), /未能產生有效的輸出/);
  }
  await assert.rejects(generatePoemWithGemini({...input, photoDataUri: 'bad'}, 'key'), /輸入格式不正確/);
});

test('429 及 503 錯誤狀態保留供呼叫端分流及退額', async () => {
  for (const status of [429, 503]) {
    await assert.rejects(generatePoemWithGemini(input, 'key', async () => ({
      ok: false, status, json: async () => ({error: {message: '暫時無法使用'}}),
    })), error => error.status === status && error.message === '暫時無法使用');
  }
});
