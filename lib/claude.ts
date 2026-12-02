// Claude on Amazon Bedrock via the Converse API, authenticated with a Bedrock API key (Bearer token).

let resolvedModel: string | null = null;

/** Newer Claude models on Bedrock can only be called through an inference profile (us./eu./apac./global. prefix). */
function candidates(model: string, region: string): string[] {
  if (/^(us|eu|apac|global|jp|au|ca|us-gov)\./.test(model) || model.startsWith('arn:')) return [model];
  const geo = region.startsWith('eu-') ? 'eu' : region.startsWith('ap-') ? 'apac' : 'us';
  return [model, `global.${model}`, `${geo}.${model}`];
}

/** POST a Converse request, trying inference-profile IDs if the bare model ID is refused. Returns the raw response body. */
async function converse(body: Record<string, any>): Promise<any> {
  const key = process.env.AWS_BEARER_TOKEN_BEDROCK;
  const model = process.env.BEDROCK_MODEL_ID;
  const region = process.env.AWS_REGION || 'us-east-1';
  if (!key || !model) throw new Error('AWS_BEARER_TOKEN_BEDROCK and BEDROCK_MODEL_ID must be set');
  const list = resolvedModel ? [resolvedModel] : candidates(model, region);
  let lastErr: any;
  for (const id of list) {
    const res = await fetch(`https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(id)}/converse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    const json: any = await res.json().catch(() => ({}));
    if (res.ok) {
      resolvedModel = id;
      return json;
    }
    lastErr = new Error(`Bedrock ${res.status}: ${json.message || json.Message || JSON.stringify(json).slice(0, 300)}`);
    // Only move on to the next ID when Bedrock says this one needs an inference profile / isn't available.
    if (!/inference profile|on-demand throughput|model identifier is invalid|not found/i.test(lastErr.message)) throw lastErr;
  }
  throw lastErr;
}

function textOf(body: any): string {
  return (body.output?.message?.content || []).map((p: any) => p.text || '').join('').trim();
}

/** Plain text reply. */
export async function claude(system: string, user: string, maxTokens = 4000): Promise<string> {
  const body = await converse({
    system: [{ text: system }],
    messages: [{ role: 'user', content: [{ text: user }] }],
    inferenceConfig: { maxTokens },
  });
  return textOf(body);
}

/**
 * Structured reply. Forces the model to answer through a tool whose input schema is the shape we want,
 * which is far more reliable than asking for JSON in prose. Falls back to text + JSON extraction
 * if the model or region doesn't accept a forced tool choice.
 */
export async function claudeJson(system: string, user: string, toolName: string, schema: any, maxTokens = 4000): Promise<any> {
  try {
    const body = await converse({
      system: [{ text: system }],
      messages: [{ role: 'user', content: [{ text: user }] }],
      inferenceConfig: { maxTokens },
      toolConfig: {
        tools: [{ toolSpec: { name: toolName, description: 'Submit the diagnosis.', inputSchema: { json: schema } } }],
        toolChoice: { tool: { name: toolName } },
      },
    });
    const use = (body.output?.message?.content || []).find((p: any) => p.toolUse)?.toolUse;
    if (use?.input && typeof use.input === 'object') return use.input;
    // Model answered in text despite the tool; try to read JSON from it.
    return parseJson(textOf(body), body.stopReason);
  } catch (e: any) {
    if (!/tool|toolChoice|tool_choice/i.test(e.message) || /did not return JSON/.test(e.message)) throw e;
  }
  const body = await converse({
    system: [{ text: system }],
    messages: [{ role: 'user', content: [{ text: user }] }],
    inferenceConfig: { maxTokens },
  });
  return parseJson(textOf(body), body.stopReason);
}

/** Pull the first JSON object out of a model reply. */
export function parseJson(text: string, stopReason?: string): any {
  const cleaned = text.replace(/```(?:json)?/g, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error(`Model did not return JSON (stop reason: ${stopReason || 'unknown'}). Reply began: ${JSON.stringify(text.slice(0, 200))}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}
