/** 使用 Gemini generateContent REST API，維持與原有生詩流程相同的輸入與設定。 */
export interface PoemRequest {
  photoDataUri: string;
  styleInstruction: string;
  freshSeed?: string;
  isRegenerate: boolean;
}

const IMAGE_DATA_URI = /^data:(image\/[a-zA-Z0-9.+-]+);base64,/;

/** 與原有 schema 相同的圖片格式檢查，呼叫端應在扣額度之前執行。 */
export function isValidPhotoDataUri(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_DATA_URI.test(value);
}

export type GeminiErrorCode = 'timeout' | 'safety-blocked' | 'empty-output' | 'api-error';

export class GeminiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: GeminiErrorCode = 'api-error',
  ) {
    super(message);
    this.name = 'GeminiRequestError';
  }
}

type FetchResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};
type Fetcher = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}) => Promise<FetchResponse>;

/**
 * fetcher 可在離線測試時注入。正式呼叫只需提供資料及 Secret Manager 讀出的金鑰。
 * API 回應錯誤保留 HTTP 狀態碼與分類代碼，讓既有的退還額度及告警分流可準確運作。
 */
export async function generatePoemWithGemini(
  input: PoemRequest,
  apiKey: string,
  fetcher: Fetcher = fetch,
): Promise<{poem: string}> {
  const match = IMAGE_DATA_URI.exec(input.photoDataUri);
  if (!match) throw new Error('輸入格式不正確');
  const photoData = input.photoDataUri.slice(match[0].length);
  const prompt = [
    '你是一位細膩的詩人。仔細觀察下面的照片：注意主體、光線、色調、氛圍與可能的情緒。',
    input.styleInstruction,
    input.freshSeed || '',
    '只輸出詩本身，不要加任何解釋或前言。',
  ].filter(Boolean).join('\n\n');

  let response: FetchResponse;
  try {
    response = await fetcher(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
        body: JSON.stringify({
          contents: [{parts: [
            {text: prompt},
            {inlineData: {mimeType: match[1], data: photoData}},
          ]}],
          generationConfig: {
            temperature: input.isRegenerate ? 0.95 : 0.8,
            topP: 0.95,
            thinkingConfig: {thinkingBudget: 0},
            responseMimeType: 'application/json',
            responseJsonSchema: {
              type: 'object',
              properties: {poem: {type: 'string'}},
              required: ['poem'],
            },
          },
        }),
        signal: AbortSignal.timeout(45000),
      },
    );
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new GeminiRequestError('AI 構思時間較長，本次請求逾時，請再試一次。', 504, 'timeout');
    }
    throw err;
  }

  let payload: any;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) throw new GeminiRequestError('Gemini 服務回應錯誤', response.status, 'api-error');
    throw new GeminiRequestError('AI 模型未能產生有效的輸出。', 502, 'empty-output');
  }
  if (!response.ok) {
    const detail = typeof payload?.error?.message === 'string'
      ? payload.error.message.slice(0, 300) : 'Gemini 服務回應錯誤';
    throw new GeminiRequestError(detail, response.status, 'api-error');
  }
  if (payload?.promptFeedback?.blockReason) {
    throw new GeminiRequestError(
      `照片觸發安全過濾（${payload.promptFeedback.blockReason}）`,
      422,
      'safety-blocked',
    );
  }
  const candidate = payload?.candidates?.[0];
  if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
    if (/SAFETY|RECITATION|PROHIBITED|BLOCKLIST/i.test(String(candidate.finishReason))) {
      throw new GeminiRequestError(
        `照片觸發安全過濾（${candidate.finishReason}）`,
        422,
        'safety-blocked',
      );
    }
    throw new GeminiRequestError('AI 模型未能產生有效的輸出。', 502, 'empty-output');
  }
  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.map((part: any) => typeof part?.text === 'string' ? part.text : '').join('')
    : '';
  try {
    const output: unknown = JSON.parse(text);
    if (output && typeof output === 'object' && 'poem' in output &&
        typeof output.poem === 'string' && output.poem.trim()) {
      return {poem: output.poem};
    }
  } catch {
    // 無效 JSON 與空回應都交給外層既有的退還額度流程。
  }
  throw new GeminiRequestError('AI 模型未能產生有效的輸出。', 502, 'empty-output');
}
