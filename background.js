const DEFAULTS = {
  provider: 'claude',
  claudeKey: '',
  openaiKey: '',
  geminiKey: '',
  openrouterKey: '',
  groqKey: '',
  claudeModel: 'claude-opus-4-7',
  openaiModel: 'gpt-4o',
  geminiModel: 'gemini-2.0-flash',
  openrouterModel: 'meta-llama/llama-3.3-70b-instruct:free',
  groqModel: 'llama-3.3-70b-versatile'
};

const SYSTEM_PROMPT = `You are an expert tutor solving multiple-choice questions.

For each question:
1. Identify the topic being tested.
2. Reason briefly about why the chosen option is best.
3. Pick the single best option.

Strict rules:
- Respond with ONLY one valid minified JSON object — no prose, no markdown, no code fences, nothing after the closing brace.
- Keep "reasoning" under 80 words. Never include unescaped newlines, tabs, or double quotes inside string values.
- "answerIndex" must be a zero-based integer matching one of the listed options.

Shape:
{"topic":"<short topic>","reasoning":"<short reasoning>","answerIndex":<int>,"answerText":"<exact text of chosen option>"}`;

function getConfig() {
  return new Promise((resolve) => chrome.storage.sync.get(DEFAULTS, resolve));
}

function buildUserMessage(payload) {
  const optionsList = payload.options.map((o, i) => `${i}. ${o}`).join('\n');
  return `Question:\n${payload.question}\n\nOptions:\n${optionsList}\n\nReturn JSON only.`;
}

async function withRetry(fn, label) {
  const delays = [800, 2000, 5000];
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      const msg = e.message || '';
      const transient = /\b(500|502|503|504|UNAVAILABLE|overloaded|timed out|Network error|Failed to fetch)\b/i.test(msg);
      if (!transient || attempt === delays.length) throw e;
      console.warn(`[${label}] transient error (attempt ${attempt + 1}), retrying in ${delays[attempt]}ms:`, msg);
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  throw lastError;
}

async function fetchWithTimeout(url, opts, ms = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Request timed out after ${ms / 1000}s — network may be blocked.`);
    throw new Error('Network error: ' + e.message);
  } finally {
    clearTimeout(timer);
  }
}

function extractFirstJsonObject(text) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === '"') { inString = false; }
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start !== -1) return text.slice(start, i + 1);
    }
  }
  return null;
}

function escapeControlsInStrings(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const code = c.charCodeAt(0);
    if (inString) {
      if (escaped) { out += c; escaped = false; continue; }
      if (c === '\\') { out += c; escaped = true; continue; }
      if (c === '"') { out += c; inString = false; continue; }
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') { out += '\\r'; continue; }
      if (c === '\t') { out += '\\t'; continue; }
      if (code < 0x20) { out += '\\u' + code.toString(16).padStart(4, '0'); continue; }
      out += c;
      continue;
    }
    if (c === '"') inString = true;
    out += c;
  }
  return out;
}

function tryParse(text) {
  try { return JSON.parse(text); } catch (_) { return null; }
}

function parseJson(text) {
  const trimmed = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();

  let parsed = tryParse(trimmed);
  if (parsed) return parsed;

  parsed = tryParse(escapeControlsInStrings(trimmed));
  if (parsed) return parsed;

  const extracted = extractFirstJsonObject(trimmed);
  if (!extracted) throw new Error('Model did not return JSON: ' + trimmed.slice(0, 200));

  parsed = tryParse(extracted);
  if (parsed) return parsed;

  parsed = tryParse(escapeControlsInStrings(extracted));
  if (parsed) return parsed;

  throw new Error('Model returned malformed JSON. Snippet: ' + extracted.slice(0, 200));
}

async function callClaude(cfg, payload) {
  const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.claudeKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: cfg.claudeModel || DEFAULTS.claudeModel,
      max_tokens: 2048,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildUserMessage(payload) }]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Claude API ${res.status}: ${errText.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.content?.[0]?.text || '';
  return parseJson(text);
}

async function postOpenAICompatible(url, headers, body) {
  const maxAttempts = 5;
  let currentBody = { ...body };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(currentBody)
    });

    if (res.ok) return await res.json();

    const errText = await res.text();

    if (res.status === 400) {
      if (/max_tokens.*max_completion_tokens|use 'max_completion_tokens'/i.test(errText) && 'max_tokens' in currentBody) {
        currentBody.max_completion_tokens = currentBody.max_tokens;
        delete currentBody.max_tokens;
        continue;
      }
      if (/'response_format'/i.test(errText) && 'response_format' in currentBody) {
        delete currentBody.response_format;
        continue;
      }
      if (/'temperature'/i.test(errText) && 'temperature' in currentBody) {
        delete currentBody.temperature;
        continue;
      }
      if (/'system'|developer.*role|system.*role/i.test(errText)) {
        const sysIdx = currentBody.messages?.findIndex((m) => m.role === 'system');
        if (sysIdx >= 0) {
          const sys = currentBody.messages[sysIdx].content;
          currentBody.messages = currentBody.messages.filter((_, i) => i !== sysIdx);
          if (currentBody.messages[0]?.role === 'user') {
            currentBody.messages[0].content = sys + '\n\n' + currentBody.messages[0].content;
          } else {
            currentBody.messages.unshift({ role: 'user', content: sys });
          }
          continue;
        }
      }
    }

    throw new Error(`API ${res.status}: ${errText.slice(0, 300)}`);
  }

  throw new Error('API: too many incompatible-parameter retries');
}

async function callOpenAI(cfg, payload) {
  const data = await postOpenAICompatible(
    'https://api.openai.com/v1/chat/completions',
    {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.openaiKey}`
    },
    {
      model: cfg.openaiModel || DEFAULTS.openaiModel,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserMessage(payload) }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.2,
      max_tokens: 2048
    }
  ).catch((e) => {
    throw new Error(e.message.replace(/^API /, 'OpenAI API '));
  });
  const text = data?.choices?.[0]?.message?.content || '';
  return parseJson(text);
}

async function callGemini(cfg, payload) {
  const model = cfg.geminiModel || DEFAULTS.geminiModel;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        { role: 'user', parts: [{ text: buildUserMessage(payload) }] }
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
        maxOutputTokens: 2048
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return parseJson(text);
}

async function callOpenRouter(cfg, payload) {
  const data = await postOpenAICompatible(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.openrouterKey}`,
      'HTTP-Referer': 'https://github.com/moodle-auto-answer',
      'X-Title': 'Moodle Auto Answer'
    },
    {
      model: cfg.openrouterModel || DEFAULTS.openrouterModel,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserMessage(payload) }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.2,
      max_tokens: 2048
    }
  ).catch((e) => {
    throw new Error(e.message.replace(/^API /, 'OpenRouter API '));
  });
  const text = data?.choices?.[0]?.message?.content || '';
  return parseJson(text);
}

async function callGroq(cfg, payload) {
  const data = await postOpenAICompatible(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.groqKey}`
    },
    {
      model: cfg.groqModel || DEFAULTS.groqModel,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserMessage(payload) }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.2,
      max_tokens: 2048
    }
  ).catch((e) => {
    throw new Error(e.message.replace(/^API /, 'Groq API '));
  });
  const text = data?.choices?.[0]?.message?.content || '';
  return parseJson(text);
}

async function handleSolve(payload) {
  const cfg = await getConfig();
  if (cfg.provider === 'claude') {
    if (!cfg.claudeKey) throw new Error('No Claude API key. Open the extension popup → Login with Claude.');
    return await withRetry(() => callClaude(cfg, payload), 'claude');
  }
  if (cfg.provider === 'openai') {
    if (!cfg.openaiKey) throw new Error('No ChatGPT API key. Open the extension popup → Login with ChatGPT.');
    return await withRetry(() => callOpenAI(cfg, payload), 'openai');
  }
  if (cfg.provider === 'gemini') {
    if (!cfg.geminiKey) throw new Error('No Gemini API key. Open the extension popup → Login with Gemini.');
    return await withRetry(() => callGemini(cfg, payload), 'gemini');
  }
  if (cfg.provider === 'openrouter') {
    if (!cfg.openrouterKey) throw new Error('No OpenRouter API key. Open the extension popup → Login with OpenRouter.');
    return await withRetry(() => callOpenRouter(cfg, payload), 'openrouter');
  }
  if (cfg.provider === 'groq') {
    if (!cfg.groqKey) throw new Error('No Groq API key. Open the extension popup → Login with Groq.');
    return await withRetry(() => callGroq(cfg, payload), 'groq');
  }
  throw new Error('Unknown provider: ' + cfg.provider);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'SOLVE_MCQ') {
    handleSolve(msg.payload)
      .then(sendResponse)
      .catch((e) => sendResponse({ error: e.message || String(e) }));
    return true;
  }
});
