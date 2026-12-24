'use strict';

(() => {
  const vscode = acquireVsCodeApi();
  const post = (action, data) => vscode.postMessage({ action, ...data });
  const get = id => document.getElementById(id);
  const visible = (id, show) => { get(id).hidden = !show; };
  const set = (id, text) => { get(id).textContent = text; };
  const element = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const button = (label, onClick) => {
    const node = element('button', label);
    node.addEventListener('click', onClick);
    return node;
  };
  const list = items => {
    const node = element('ul');
    for (const item of items) node.append(element('li', item));
    return node;
  };
  let connected = false;
  function renderService({ trusted, url, personal, account, modes }) {
    const ready = !!account;
    if (ready !== connected || !ready) get('service').open = !ready;
    connected = ready;
    set('account', account ? account.userId : !trusted ? 'Restricted Mode' : url ? 'Connection' : 'Offline');
    set('endpoint', url || '');
    visible('controls', trusted);
    for (const id of ['setApiKey', 'clearApiKey', 'ask', 'draft']) visible(id, !!url);
    visible('connect', personal);
    set('connect', ready ? 'Reconnect' : 'Connect');
    set('setApiKey', personal ? 'Set token' : 'Set key');
    set('clearApiKey', personal ? 'Clear token' : 'Clear key');
    get('details').replaceChildren();
    if (account) {
      const { limits, expiresAt, capabilities } = account;
      get('details').append(
        element('div', 'Expires ' + new Date(expiresAt).toLocaleString()),
        element('div', limits.per_minute + '/min · ' + limits.per_day + '/day · ' + limits.concurrent + ' concurrent'),
        element('div', capabilities.join(' · ')),
      );
    }
    const active = ready && modes.length > 0;
    visible('tools', active);
    visible('intro', !active);
    if (!trusted) set('welcome', 'Online assistance requires a trusted workspace.');
    else if (!url) set('welcome', 'Set a backend URL to get started. For saved conversations, use the HTTPS address ending in /vscode/v1.');
    else if (!personal) set('welcome', 'Your legacy server supports Ask and Draft. Saved conversations require the /vscode/v1 endpoint.');
    else if (!ready) set('welcome', 'Set your personal access token, then connect to view your account and continue saved conversations.');
    else if (!active) set('welcome', 'No conversation modes are enabled for this account.');
    return active;
  }

  function renderHistory(state) {
    const rows = state.sessions.map((title, index) => {
      const row = element('div', '', 'row');
      const remove = button('Delete', () => post('delete', { index }));
      remove.setAttribute('aria-label', 'Delete ' + title);
      row.append(button(title || 'Untitled', () => post('load', { index })), remove);
      return row;
    });
    if (!rows.length) rows.push(element('p', 'No saved conversations in this mode.', 'muted'));
    get('sessions').replaceChildren(...rows);
    visible('more', state.more);
  }

  function renderTurn(turn, index, mode) {
    const row = element('article');
    if (mode === 'analysis') {
      const source = element('details');
      source.append(element('summary', 'Submitted source'), element('pre', turn.prompt));
      row.append(source);
    } else row.append(element('div', turn.prompt, 'question message'));
    const pending = turn.status === 'AwaitingSelection';
    row.append(element('h3', [turn.dialect.toUpperCase(), turn.category, pending ? 'Choose a category' : turn.status]
      .filter(Boolean).join(' · ')));
    if (mode === 'template' && !pending) row.append(element('h4', 'Template and explanation'));
    if (mode !== 'generic' || !turn.programs.length) row.append(element('div', turn.text, 'message'));
    if (turn.status === 'Complete') {
      if (turn.canCompare) row.append(button('Compare annotations', () => post('compare', { index })));
      turn.programs.forEach((draft, program) => {
        const title = mode === 'template' ? 'Expanded program ' + (program + 1) : 'Draft program';
        row.append(element('h4', title), element('pre', draft.code));
        if (draft.warnings.length) row.append(element('strong', 'Validation warnings'), list(draft.warnings));
        row.append(button('Open as unsaved SPF', () => post('open', { index, program })));
      });
    }
    if ((mode === 'generic' || mode === 'template') && !pending) {
      row.append(element('p', turn.programs.length
        ? 'Review motion, I/O and interlocks before use. Syntax checks cannot establish operational safety.'
        : 'No validated draft is available. Treat this output as reference only.', 'muted'));
    }
    if (turn.sources.length) {
      const refs = element('details');
      refs.append(element('summary', 'References (' + turn.sources.length + ')'), list(turn.sources));
      row.append(refs);
    }
    return row;
  }

  const content = get('content');
  const prompt = get('prompt');
  function render(state) {
    const { busy, clearPrompt, dialect, historyOpen, mode, modes, turns } = state;
    const active = renderService(state);
    const conversation = active && !historyOpen;
    const pending = mode === 'template' && turns.at(-1)?.status === 'AwaitingSelection';
    const analysis = mode === 'analysis';
    visible('prompt', !pending && !analysis);
    set('send', analysis ? 'Analyze source' : pending ? 'Choose category' : 'Send');
    prompt.placeholder = mode === 'general' ? 'Ask about SIASUN SPF…' : 'Describe the program…';
    if (clearPrompt) prompt.value = '';
    get('mode').replaceChildren(...modes.map(m => new Option(m.label, m.id, false, m.id === mode)));
    if (clearPrompt || !prompt.value) get('dialect').value = dialect;
    visible('saved', active && historyOpen);
    visible('history', !historyOpen);
    visible('closeHistory', historyOpen);
    visible('compose', conversation);
    visible('conversation', conversation);
    visible('preview', false);
    set('progress', '');
    if (historyOpen) renderHistory(state);
    else get('sessions').replaceChildren();
    set('title', state.title || 'New conversation');
    get('turns').replaceChildren(...turns.map((turn, index) => renderTurn(turn, index, mode)));
    if (conversation && !turns.length) {
      const tips = {
        general: 'Ask about an instruction or a programming task. You can include selected SPF source when you confirm.',
        generic: 'Describe a program to draft. You can review validated code in a new, unsaved SPF editor.',
        template: 'Describe your task, then choose a template category. Review expanded programs separately from the template.',
        analysis: 'Open an SPF file. Choose whether to send the selection or entire file, then compare annotations in a read-only view.',
      };
      get('turns').append(element('p', tips[mode], 'muted'));
    }
    visible('error', !!state.error);
    set('error', state.error || '');
    visible('stop', busy);
    set('status', busy ? 'Working…' : '');
    for (const control of document.querySelectorAll('button, select, textarea')) {
      control.disabled = busy && control.id !== 'stop';
    }
    get('dialect').disabled = busy || pending;
    if (clearPrompt) {
      content.scrollTop = content.scrollHeight;
      if (conversation) (pending || analysis ? get('send') : prompt).focus();
    }
  }

  for (const name of ['settings', 'setApiKey', 'clearApiKey', 'connect', 'ask', 'draft',
    'new', 'history', 'closeHistory', 'more', 'stop']) {
    get(name).addEventListener('click', () => post(name));
  }
  get('mode').addEventListener('change', e => post('mode', { mode: e.target.value }));
  get('compose').addEventListener('submit', event => {
    event.preventDefault();
    post('send', { dialect: get('dialect').value, prompt: prompt.value });
  });
  prompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      get('compose').requestSubmit();
    }
  });
  window.addEventListener('message', ({ data }) => {
    if (data.type === 'state') render(data);
    if (data.type === 'progress') {
      const follow = get('preview').hidden || content.scrollHeight - content.scrollTop - content.clientHeight < 48;
      visible('preview', true);
      set('progress', data.text);
      if (follow) content.scrollTop = content.scrollHeight;
    }
  });
  post('ready');
})();
