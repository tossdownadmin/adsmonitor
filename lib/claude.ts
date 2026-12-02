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
    let res: Response | null = null;
    // Bedrock sometimes answers 429/5xx under load ("unable to process your request"); retry those with backoff.
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(`https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(id)}/converse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (res.status !== 429 && res.status < 500) break;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
    if (!res) throw new Error('Bedrock: no response');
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
 * Structured reply, in three tiers so a diagnosis always comes back in the shape the UI needs:
 *  1. tool call with the schema (forced; if the model refuses forced choice, let it choose the tool)
 *  2. if it still answers in prose, read JSON from the text
 *  3. if there is no JSON, one short "convert this to JSON" call turns the prose into the schema
 */
export async function claudeJson(system: string, user: string, toolName: string, schema: any, maxTokens = 4000): Promise<any> {
  const messages = [{ role: 'user', content: [{ text: user }] }];
  const tool = { toolSpec: { name: toolName, description: 'Submit the result. Always call this tool; do not answer in prose.', inputSchema: { json: schema } } };
  let body: any = null;
  for (const toolChoice of [{ tool: { name: toolName } }, { auto: {} }]) {
    try {
      body = await converse({ system: [{ text: system }], messages, inferenceConfig: { maxTokens }, toolConfig: { tools: [tool], toolChoice } });
      break;
    } catch (e: any) {
      if (!/tool/i.test(e.message)) throw e; // not a tool-choice problem: surface it
      body = null;
    }
  }
  if (!body) {
    body = await converse({
      system: [{ text: `${system}\n\nRespond with only a JSON object matching this JSON Schema, no markdown:\n${JSON.stringify(schema)}` }],
      messages,
      inferenceConfig: { maxTokens },
    });
  }
  const use = (body.output?.message?.content || []).find((p: any) => p.toolUse)?.toolUse;
  if (use?.input && typeof use.input === 'object') return use.input;

  const text = textOf(body);
  try {
    return parseJson(text, body.stopReason);
  } catch {
    // Tier 3: convert the prose answer into the schema.
    const fixed = await converse({
      system: [{ text: `Convert the analysis you are given into a single JSON object matching this JSON Schema. Keep its meaning and numbers; do not add facts. Output only the JSON, no markdown.\n${JSON.stringify(schema)}` }],
      messages: [{ role: 'user', content: [{ text }] }],
      inferenceConfig: { maxTokens },
    });
    return parseJson(textOf(fixed), fixed.stopReason);
  }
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
