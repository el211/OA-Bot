(function () {
  'use strict';

  window.addEventListener('unhandledrejection', (event) => {
    const msg = event.reason && (event.reason.message || String(event.reason));
    if (msg && /Extension context invalidated|message port closed/i.test(msg)) {
      event.preventDefault();
    }
  });

  const STATE = {
    config: null,
    processed: new WeakSet(),
    inFlight: new WeakSet()
  };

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

  function isContextValid() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function loadConfig() {
    return new Promise((resolve, reject) => {
      if (!isContextValid()) {
        reject(new Error('Extension was reloaded — refresh this page (F5) to continue.'));
        return;
      }
      try {
        chrome.storage.sync.get(DEFAULTS, (cfg) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(cfg);
          }
        });
      } catch (e) {
        reject(new Error('Extension was reloaded — refresh this page (F5) to continue.'));
      }
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function findLabelFor(input, container) {
    if (input.id) {
      const direct = container.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (direct) return direct;
    }
    const wrapping = input.closest('label');
    if (wrapping) return wrapping;
    const sibling = input.parentElement?.querySelector('.flex-fill, [data-region="answer-label"], .answertext');
    return sibling || input.parentElement;
  }

  function extractQuestion(questionEl) {
    const qtextEl = questionEl.querySelector('.qtext');
    const questionText = qtextEl ? qtextEl.innerText.trim() : '';

    const inputs = questionEl.querySelectorAll(
      '.answer input[type="radio"], .answer input[type="checkbox"], .answer input[type="radio"][name], div[data-region="answer"] input'
    );

    const options = [];
    inputs.forEach((input) => {
      const labelEl = findLabelFor(input, questionEl);
      const text = labelEl ? labelEl.innerText.trim().replace(/^[a-zA-Z][.)]\s*/, '') : '';
      if (text) {
        options.push({ input, text, labelEl });
      }
    });

    return { questionText, options };
  }

  function buildPanel(questionEl) {
    const existing = questionEl.querySelector(':scope > .maa-panel');
    if (existing) return existing;
    const panel = document.createElement('div');
    panel.className = 'maa-panel';
    panel.innerHTML = `
      <div class="maa-header">
        <span class="maa-title">Elias</span>
        <span class="maa-provider"></span>
        <button class="maa-solve-btn" type="button">Solve</button>
      </div>
      <div class="maa-body" hidden>
        <div class="maa-status"></div>
        <div class="maa-topic"></div>
        <div class="maa-reasoning"></div>
        <div class="maa-answer"></div>
      </div>
    `;
    questionEl.prepend(panel);
    return panel;
  }

  function clearHighlights(questionEl) {
    questionEl.querySelectorAll('.maa-correct').forEach((el) => el.classList.remove('maa-correct'));
  }

  async function solveQuestion(questionEl) {
    if (STATE.inFlight.has(questionEl)) return;
    STATE.inFlight.add(questionEl);

    const panel = buildPanel(questionEl);
    const body = panel.querySelector('.maa-body');
    const status = panel.querySelector('.maa-status');
    const topicEl = panel.querySelector('.maa-topic');
    const reasoningEl = panel.querySelector('.maa-reasoning');
    const answerEl = panel.querySelector('.maa-answer');
    const providerEl = panel.querySelector('.maa-provider');

    body.hidden = false;
    status.textContent = 'Thinking…';
    topicEl.textContent = '';
    reasoningEl.textContent = '';
    answerEl.textContent = '';
    clearHighlights(questionEl);

    const { questionText, options } = extractQuestion(questionEl);
    if (!questionText || options.length === 0) {
      status.textContent = 'Could not detect a question on this block.';
      STATE.inFlight.delete(questionEl);
      return;
    }

    let config;
    try {
      config = await loadConfig();
    } catch (e) {
      status.textContent = 'Error: ' + e.message;
      STATE.inFlight.delete(questionEl);
      return;
    }
    providerEl.textContent = { claude: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', openrouter: 'OpenRouter', groq: 'Groq' }[config.provider] || config.provider;
    panel.classList.toggle('maa-hide-explanation', !!config.hideExplanation);
    panel.classList.toggle('maa-hide-answer', !!config.hideAnswer);

    try {
      if (!isContextValid()) throw new Error('Extension was reloaded — refresh this page (F5) to continue.');
      const response = await chrome.runtime.sendMessage({
        type: 'SOLVE_MCQ',
        payload: {
          question: questionText,
          options: options.map((o) => o.text)
        }
      });

      if (!response) throw new Error('No response from background.');
      if (response.error) throw new Error(response.error);

      status.textContent = 'Done';
      topicEl.innerHTML = '<strong>Topic:</strong> ' + escapeHtml(response.topic || '(unspecified)');
      reasoningEl.innerHTML =
        '<strong>Reasoning:</strong><br>' +
        escapeHtml(response.reasoning || '').replace(/\n/g, '<br>');

      const idx = Number.isInteger(response.answerIndex) ? response.answerIndex : -1;
      if (idx >= 0 && idx < options.length) {
        const chosen = options[idx];
        answerEl.innerHTML = '<strong>Answer:</strong> ' + escapeHtml(chosen.text);
        if (chosen.labelEl) chosen.labelEl.classList.add('maa-correct');
        if (config.autoSelect) {
          chosen.input.checked = true;
          chosen.input.dispatchEvent(new Event('change', { bubbles: true }));
          chosen.input.dispatchEvent(new Event('click', { bubbles: true }));
        }
      } else {
        answerEl.innerHTML = '<strong>Answer:</strong> ' + escapeHtml(response.answerText || '(none)');
      }
    } catch (e) {
      status.textContent = 'Error: ' + e.message;
    } finally {
      STATE.inFlight.delete(questionEl);
    }
  }

  function processQuestion(questionEl) {
    if (STATE.processed.has(questionEl)) return;
    STATE.processed.add(questionEl);
    const panel = buildPanel(questionEl);
    panel.querySelector('.maa-solve-btn').addEventListener('click', () => solveQuestion(questionEl));
    if (STATE.config && STATE.config.autoSolve) {
      solveQuestion(questionEl);
    }
  }

  function scan() {
    const candidates = document.querySelectorAll(
      '.que.multichoice, .que.truefalse, .que.multianswer, .que.calculatedmulti'
    );
    candidates.forEach(processQuestion);
  }

  async function init() {
    try {
      STATE.config = await loadConfig();
    } catch (_) {
      STATE.config = { ...DEFAULTS };
    }
    scan();
    const observer = new MutationObserver(() => scan());
    observer.observe(document.body, { childList: true, subtree: true });

    if (isContextValid()) {
      try {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'sync') return;
          loadConfig().then((cfg) => {
            STATE.config = cfg;
          }).catch(() => {});
        });
      } catch (_) {
        /* extension context died — page refresh will fix */
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
