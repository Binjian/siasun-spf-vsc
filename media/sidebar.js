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

  function renderTurn(turn) {
    const row = element('article');
    row.append(element('div', turn.prompt, 'question message'));
    row.append(element('h3', turn.dialect.toUpperCase() + ' · ' + turn.status));
    row.append(element('div', turn.text, 'message'));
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
    get('turns').replaceChildren(...turns.map(renderTurn));
    if (conversation && !turns.length) {
      get('turns').append(element('p', 'Ask a question about an instruction or a programming task. You can include selected SPF source when you confirm.', 'muted'));
    }
    visible('error', !!state.error);
    set('error', state.error || '');
    visible('stop', busy);
    set('status', busy ? 'Working…' : '');
    for (const control of document.querySelectorAll('button, select, textarea')) {
      control.disabled = busy && control.id !== 'stop';
    }
    if (clearPrompt) {
      content.scrollTop = content.scrollHeight;
      if (conversation) prompt.focus();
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
