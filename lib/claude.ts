// Claude on Amazon Bedrock via the Converse API, authenticated with a Bedrock API key (Bearer token).

let resolvedModel: string | null = null;

/** Newer Claude models on Bedrock can only be called through an inference profile (us./eu./apac./global. prefix). */
function candidates(model: string, region: string): string[] {
  if (/^(us|eu|apac|global|jp|au|ca|us-gov)\./.test(model) || model.startsWith('arn:')) return [model];
  const geo = region.startsWith('eu-') ? 'eu' : region.startsWith('ap-') ? 'apac' : 'us';
  return [model, `global.${model}`, `${geo}.${model}`];
}

export async function claude(system: string, user: string, maxTokens = 1500): Promise<string> {
  const key = process.env.AWS_BEARER_TOKEN_BEDROCK;
  const model = process.env.BEDROCK_MODEL_ID;
  const region = process.env.AWS_REGION || 'us-east-1';
  if (!key || !model) throw new Error('AWS_BEARER_TOKEN_BEDROCK and BEDROCK_MODEL_ID must be set');
  const list = resolvedModel ? [resolvedModel] : candidates(model, region);
  let lastErr: any;
  for (const id of list) {
    try {
      const out = await converse(id, region, key, system, user, maxTokens);
      resolvedModel = id;
      return out;
    } catch (e: any) {
      lastErr = e;
      // Only move on to the next ID when Bedrock says this one needs an inference profile / isn't available.
      if (!/inference profile|on-demand throughput|model identifier is invalid|not found/i.test(e.message)) throw e;
    }
  }
  throw lastErr;
}

async function converse(model: string, region: string, key: string, system: string, user: string, maxTokens: number): Promise<string> {
  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/converse`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      system: [{ text: system }],
      messages: [{ role: 'user', content: [{ text: user }] }],
      inferenceConfig: { maxTokens, temperature: 0.2 },
    }),
    cache: 'no-store',
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bedrock ${res.status}: ${body.message || body.Message || JSON.stringify(body).slice(0, 300)}`);
  const parts = body.output?.message?.content || [];
  return parts.map((p: any) => p.text || '').join('').trim();
}

/** Pull the first JSON object out of a model reply. */
export function parseJson(text: string): any {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Model did not return JSON');
  return JSON.parse(text.slice(start, end + 1));
}
