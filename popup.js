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
  groqModel: 'llama-3.3-70b-versatile',
  autoSelect: false,
  autoSolve: false,
  hideExplanation: false,
  hideAnswer: false
};

const els = {
  loginClaude: document.getElementById('login-claude'),
  loginOpenai: document.getElementById('login-openai'),
  loginGemini: document.getElementById('login-gemini'),
  loginOpenrouter: document.getElementById('login-openrouter'),
  loginGroq: document.getElementById('login-groq'),
  disconnectClaude: document.getElementById('disconnect-claude'),
  disconnectOpenai: document.getElementById('disconnect-openai'),
  disconnectGemini: document.getElementById('disconnect-gemini'),
  disconnectOpenrouter: document.getElementById('disconnect-openrouter'),
  disconnectGroq: document.getElementById('disconnect-groq'),
  active: document.getElementById('active-provider'),
  claudeModel: document.getElementById('claude-model'),
  openaiModel: document.getElementById('openai-model'),
  geminiModel: document.getElementById('gemini-model'),
  openrouterModel: document.getElementById('openrouter-model'),
  groqModel: document.getElementById('groq-model'),
  autoSolve: document.getElementById('auto-solve'),
  autoSelect: document.getElementById('auto-select'),
  hideExplanation: document.getElementById('hide-explanation'),
  hideAnswer: document.getElementById('hide-answer'),
  save: document.getElementById('save'),
  status: document.getElementById('status'),
  dialog: document.getElementById('key-dialog'),
  keyTitle: document.getElementById('key-title'),
  keyHelp: document.getElementById('key-help'),
  keyInput: document.getElementById('key-input')
};

let current = { ...DEFAULTS };
let pendingProvider = null;

function load() {
  chrome.storage.sync.get(DEFAULTS, (cfg) => {
    current = cfg;
    render();
  });
}

const PROVIDER_INFO = {
  claude: {
    label: 'Claude',
    loginText: 'Login with Claude',
    loggedInText: 'Claude (logged in)',
    keyField: 'claudeKey',
    help: 'Paste your Anthropic API key from console.anthropic.com.'
  },
  openai: {
    label: 'ChatGPT',
    loginText: 'Login with ChatGPT',
    loggedInText: 'ChatGPT (logged in)',
    keyField: 'openaiKey',
    help: 'Paste your OpenAI API key from platform.openai.com.'
  },
  gemini: {
    label: 'Gemini',
    loginText: 'Login with Gemini (free tier)',
    loggedInText: 'Gemini (logged in)',
    keyField: 'geminiKey',
    help: 'Paste your Google AI Studio API key from aistudio.google.com/app/apikey (free tier available).'
  },
  openrouter: {
    label: 'OpenRouter',
    loginText: 'Login with OpenRouter (free models)',
    loggedInText: 'OpenRouter (logged in)',
    keyField: 'openrouterKey',
    help: 'Paste your OpenRouter API key from openrouter.ai/keys. Default model is free.'
  },
  groq: {
    label: 'Groq',
    loginText: 'Login with Groq (fast & free)',
    loggedInText: 'Groq (logged in)',
    keyField: 'groqKey',
    help: 'Paste your Groq API key from console.groq.com/keys. Free tier ~14,400 req/day, very fast.'
  }
};

function render() {
  els.claudeModel.value = current.claudeModel || '';
  els.openaiModel.value = current.openaiModel || '';
  els.geminiModel.value = current.geminiModel || '';
  els.openrouterModel.value = current.openrouterModel || '';
  els.groqModel.value = current.groqModel || '';
  els.autoSolve.checked = !!current.autoSolve;
  els.autoSelect.checked = !!current.autoSelect;
  els.hideExplanation.checked = !!current.hideExplanation;
  els.hideAnswer.checked = !!current.hideAnswer;

  els.loginClaude.classList.toggle('active', current.provider === 'claude');
  els.loginOpenai.classList.toggle('active', current.provider === 'openai');
  els.loginGemini.classList.toggle('active', current.provider === 'gemini');
  els.loginOpenrouter.classList.toggle('active', current.provider === 'openrouter');
  els.loginGroq.classList.toggle('active', current.provider === 'groq');

  for (const [name, info] of Object.entries(PROVIDER_INFO)) {
    const cap = name[0].toUpperCase() + name.slice(1);
    const btn = els['login' + cap];
    if (btn) btn.textContent = current[info.keyField] ? info.loggedInText : info.loginText;
    const disc = els['disconnect' + cap];
    if (disc) disc.classList.toggle('visible', !!current[info.keyField]);
  }

  const active = PROVIDER_INFO[current.provider];
  els.active.textContent = active && current[active.keyField] ? active.label : 'none';
}

function openLogin(provider) {
  pendingProvider = provider;
  const info = PROVIDER_INFO[provider];
  els.keyTitle.textContent = info.loginText;
  els.keyHelp.textContent = info.help;
  els.keyInput.value = current[info.keyField] || '';
  els.dialog.showModal();
  els.keyInput.focus();
}

els.loginClaude.addEventListener('click', () => openLogin('claude'));
els.loginOpenai.addEventListener('click', () => openLogin('openai'));
els.loginGemini.addEventListener('click', () => openLogin('gemini'));
els.loginOpenrouter.addEventListener('click', () => openLogin('openrouter'));
els.loginGroq.addEventListener('click', () => openLogin('groq'));

function disconnect(provider) {
  const info = PROVIDER_INFO[provider];
  if (!info) return;
  current[info.keyField] = '';
  if (current.provider === provider) {
    const next = Object.keys(PROVIDER_INFO).find(
      (p) => p !== provider && current[PROVIDER_INFO[p].keyField]
    );
    if (next) current.provider = next;
  }
  chrome.storage.sync.set(current, () => {
    flash('Disconnected from ' + info.label);
    render();
  });
}

els.disconnectClaude.addEventListener('click', () => disconnect('claude'));
els.disconnectOpenai.addEventListener('click', () => disconnect('openai'));
els.disconnectGemini.addEventListener('click', () => disconnect('gemini'));
els.disconnectOpenrouter.addEventListener('click', () => disconnect('openrouter'));
els.disconnectGroq.addEventListener('click', () => disconnect('groq'));

els.dialog.addEventListener('close', () => {
  if (els.dialog.returnValue !== 'default') return;
  const key = els.keyInput.value.trim();
  if (!key || !pendingProvider) return;
  const info = PROVIDER_INFO[pendingProvider];
  current[info.keyField] = key;
  current.provider = pendingProvider;
  chrome.storage.sync.set(current, () => {
    flash('Saved');
    render();
  });
});

els.save.addEventListener('click', () => {
  current.claudeModel = els.claudeModel.value.trim() || DEFAULTS.claudeModel;
  current.openaiModel = els.openaiModel.value.trim() || DEFAULTS.openaiModel;
  current.geminiModel = els.geminiModel.value.trim() || DEFAULTS.geminiModel;
  current.openrouterModel = els.openrouterModel.value.trim() || DEFAULTS.openrouterModel;
  current.groqModel = els.groqModel.value.trim() || DEFAULTS.groqModel;
  current.autoSolve = els.autoSolve.checked;
  current.autoSelect = els.autoSelect.checked;
  current.hideExplanation = els.hideExplanation.checked;
  current.hideAnswer = els.hideAnswer.checked;
  chrome.storage.sync.set(current, () => {
    flash('Saved');
    render();
  });
});

function flash(msg) {
  els.status.textContent = msg;
  setTimeout(() => {
    els.status.textContent = '';
  }, 1500);
}

load();
