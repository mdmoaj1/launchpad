// AI writing (titles, captions, hashtags) with Groq's OpenAI-compatible API.
// Needs the GROQ_API_KEY secret. Optional GROQ_MODEL secret picks the model.
import { err, json, readJson } from './util.js';

const FALLBACK_MODELS = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'openai/gpt-oss-20b'];

const FORMAT_GUIDE = {
  short: 'a vertical short video (YouTube Short, Facebook Reel, Instagram Reel), under 3 minutes',
  long: 'a long-form horizontal YouTube video (also posted to Facebook, and to Instagram as a Reel)',
  post: 'an image or text post for a Facebook Page and Instagram feed',
};

function buildPrompt(b) {
  const platforms = (b.platforms || []).join(', ') || 'YouTube, Facebook, Instagram';
  return [
    `You write titles and captions for a social media creator.`,
    `About the channel: ${String(b.channel || 'A faceless channel about space, aliens, unsolved mysteries and history, made for a US audience.').slice(0, 400)}`,
    `This post is ${FORMAT_GUIDE[b.type] || FORMAT_GUIDE.short}. It will be published to: ${platforms}.`,
    `What the post is about: ${String(b.topic || '').slice(0, 2000) || '(not given; use the current draft below)'}`,
    b.title ? `Current title draft: ${String(b.title).slice(0, 200)}` : '',
    b.caption ? `Current caption draft: ${String(b.caption).slice(0, 2000)}` : '',
    b.tone ? `Tone: ${String(b.tone).slice(0, 60)}` : '',
    ``,
    `Rules:`,
    `- Titles: max 70 characters, curiosity-driven, specific, no clickbait lies, no ALL CAPS words except acronyms, no emojis, no quotes around the title.`,
    `- The first line of the caption must hook in under 12 words.`,
    `- Caption: 2 to 5 short lines, plain conversational English for a US audience, at most 2 emojis, end with a question or call to comment.`,
    `- Hashtags: 5 to 8 relevant ones, mixing broad and niche, lowercase, no spaces.`,
    `- Tags: 8 to 15 YouTube search keywords (no #).`,
    `- Stay factual: present speculation as speculation.`,
    ``,
    `Reply with JSON only, exactly this shape:`,
    `{"titles":["option 1","option 2","option 3"],"caption":"caption text without hashtags","hashtags":["#tag"],"tags":["keyword"]}`,
  ].filter(Boolean).join('\n');
}

async function callGroq(env, model, prompt, system = 'You are a sharp social media copywriter. You always answer with valid JSON only.', maxTokens = 1200, temperature = 0.8) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
      temperature,
      max_completion_tokens: maxTokens,
      response_format: { type: 'json_object' },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error?.message || `Groq error ${res.status}`);
    e.code = data.error?.code;
    e.status = res.status;
    throw e;
  }
  return data.choices?.[0]?.message?.content || '';
}

/** Ask Groq for a JSON object; tries fallback models if one is retired. */
export async function groqJson(env, system, prompt, { maxTokens = 1200, temperature = 0.8 } = {}) {
  if (!env.GROQ_API_KEY) throw Object.assign(new Error('Add the GROQ_API_KEY secret in Cloudflare to use AI features.'), { status: 400 });
  const models = [...new Set([env.GROQ_MODEL, ...FALLBACK_MODELS].filter(Boolean))];
  let lastError;
  for (const model of models) {
    try {
      const text = await callGroq(env, model, prompt, system, maxTokens, temperature);
      return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    } catch (e) {
      lastError = e;
      if (!(e.status === 404 || e.status === 413 || e.status === 429 || /model|rate limit|too large|tokens per minute/i.test(e.message))) break;
    }
  }
  throw lastError;
}

export async function aiWrite(request, env) {
  if (!env.GROQ_API_KEY) return err('Add the GROQ_API_KEY secret in Cloudflare to use AI writing.', 400);
  const body = await readJson(request);
  const prompt = buildPrompt(body);
  const models = [env.GROQ_MODEL, ...FALLBACK_MODELS].filter(Boolean);

  let text = '', lastError;
  for (const model of [...new Set(models)]) {
    try {
      text = await callGroq(env, model, prompt);
      lastError = null;
      break;
    } catch (e) {
      lastError = e;
      // Try the next model only when this one is unavailable
      if (!(e.status === 404 || e.code === 'model_not_found' || e.code === 'model_decommissioned' || /model/i.test(e.message))) break;
    }
  }
  if (lastError) return err(lastError.status === 401 ? 'Groq rejected the API key. Check GROQ_API_KEY.' : `AI writer: ${lastError.message}`, 502);

  let out;
  try {
    out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch {
    return err('The AI reply was not in the expected format. Try again.', 502);
  }
  const clean = (s) => String(s || '').replace(/^["“]|["”]$/g, '').trim();
  return json({
    titles: (out.titles || []).map(clean).filter(Boolean).slice(0, 3),
    caption: String(out.caption || '').trim(),
    hashtags: (out.hashtags || []).map((h) => '#' + String(h).replace(/^#+/, '').replace(/\s+/g, '')).filter((h) => h.length > 1).slice(0, 10),
    tags: (out.tags || []).map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean).slice(0, 15),
  });
}

/** Plain-text chat completion (for the AI chat). Falls back to other models when one is retired or rate limited. */
export async function groqChat(env, messages, { maxTokens = 1200, temperature = 0.5 } = {}) {
  if (!env.GROQ_API_KEY) throw Object.assign(new Error('Add the GROQ_API_KEY secret in Cloudflare to use the AI chat.'), { status: 400 });
  const models = [...new Set([env.GROQ_MODEL, ...FALLBACK_MODELS].filter(Boolean))];
  let lastError;
  for (const model of models) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, temperature, max_completion_tokens: maxTokens }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return String(data.choices?.[0]?.message?.content || '').trim();
    lastError = Object.assign(new Error(data.error?.message || `Groq error ${res.status}`), { status: res.status, code: data.error?.code });
    // Try the next model when this one is gone, too small for the request, or rate limited
    if (!(res.status === 404 || res.status === 413 || res.status === 429 || /model|rate limit|too large|tokens per minute/i.test(lastError.message))) break;
  }
  throw lastError;
}
