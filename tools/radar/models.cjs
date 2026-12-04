const { getJson, previous, save, exchange, run } = require('./shared.cjs');
const providers = new Set(['openai','anthropic','google','deepseek','qwen','meta-llama','x-ai','mistralai','moonshotai','z-ai','minimax']);

function normalize(data) {
  if (!Array.isArray(data)) throw Error('Invalid model catalogue');
  return data.flatMap(model => {
    const provider = String(model.id || '').split('/')[0];
    const input = Number(model.pricing?.prompt);
    const output = Number(model.pricing?.completion);
    if (!providers.has(provider) || !model.name || model.pricing?.prompt == null ||
        model.pricing?.completion == null || model.pricing.prompt === '' || model.pricing.completion === '' ||
        !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return [];
    const modality = model.architecture?.input_modalities || [];
    const vision = modality.includes('image') || modality.includes('video');
    return [{ id: model.id, name: model.name, provider, context: Number(model.context_length) || 0, input: input * 1e6, output: output * 1e6, vision,
      multimodal: vision || modality.includes('audio') || modality.includes('file') }];
  }).sort((a,b) => a.output - b.output || a.input - b.input || a.id.localeCompare(b.id));
}
async function main() {
  const [response, fx] = await Promise.all([
    getJson('https://openrouter.ai/api/v1/models'),
    exchange().catch(() => null)
  ]);
  const items = normalize(response.data);
  if (!items.length) throw Error('No supported models returned');
  const old = fx ? {} : await previous('models.json');
  await save('models.json', { at: new Date().toISOString(), fxAt: fx?.at || old.fxAt || null,
    usdToCny: fx?.rates.CNY || old.usdToCny || null, items });
}
if (require.main === module) run(main);
module.exports = { normalize };
