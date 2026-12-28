'use strict';

(() => {
  const vscode = acquireVsCodeApi();
  const get = id => document.getElementById(id);
  const visible = (id, show) => { get(id).hidden = !show; };
  const set = (id, text) => { get(id).textContent = text; };
  const label = (id, text) => {
    get(id).title = text;
    get(id).setAttribute('aria-label', text);
  };
  const element = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const button = (text, onClick) => {
    const node = element('button', text);
    node.addEventListener('click', onClick);
    return node;
  };
  const list = items => {
    const node = element('ul');
    for (const item of items) node.append(element('li', item));
    return node;
  };

  const content = get('content');
  const prompt = get('prompt');
  const dialect = get('dialect');
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  // Never persist prompts or source in the webview's saved state.
  const drafts = new Map();
  let view;
  const post = (action, data) => vscode.postMessage({ action, tab: view?.mode, ...data });
  const t = (en, zh) => view.language?.startsWith('zh') ? zh : en;

  function modeInfo(mode) {
    switch (mode) {
      case 'general': return {
        name: t('Knowledge base', '知识库'),
        tab: t('Knowledge', '知识库'),
        hint: t('Ask about an SPF instruction and check the references in the manual.', '查询 SPF 指令用法，查看相关手册摘录。'),
        placeholder: t('Ask about SIASUN SPF…', '输入关于新松 SPF 的问题…'),
        examples: [t('How do MOVJ and MOVL differ?', 'MOVJ 和 MOVL 有什么区别？'), t('How do I use a conditional jump?', '如何使用条件跳转？')],
      };
      case 'generic': return {
        name: t('Generic coding', '通用编程'),
        tab: t('Coding', '通用编程'),
        hint: t('Describe a task to draft an SPF program. Review the validated code in a new editor.', '描述编程任务，在新编辑器中查看通过校验的 SPF 草稿。'),
        placeholder: t('Describe the program…', '描述要编写的程序…'),
        examples: [t('Count to three without motion or I/O', '循环计数三次，不使用运动或 I/O 指令'), t('Add two integer registers', '将两个整数寄存器的值相加')],
      };
      case 'template': return {
        name: t('Template programming', '模板编程'),
        tab: t('Template', '模板编程'),
        hint: t('Describe the task, then choose a template category for your controller.', '描述编程任务，再按控制器版本选择模板类别。'),
        placeholder: t('What should the template do?', '描述需要的模板…'),
      };
      case 'analysis': return {
        name: t('Source analysis', '程序解析'),
        tab: t('Analysis', '程序解析'),
        hint: t('Open an SPF file. Choose a selection or the full file to analyze, then compare annotations.', '打开 SPF 文件，选择分析选中内容或整个文件，再对比注释。'),
      };
    }
  }

  function renderService({ trusted, url, personal, account, modes, busy }, changedAccount) {
    visible('service', true);
    if (changedAccount) get('service').open = !account || !modes.length;
    get('service').classList.toggle('connected', !!account);
    set('account', account ? account.userId : !trusted ? t('Restricted Mode', '受限模式')
      : busy ? t('Connecting…', '正在连接…') : url ? t('Connection', '连接设置') : t('Offline', '离线'));
    set('endpoint', url || '');
    visible('controls', trusted);
    for (const id of ['setApiKey', 'clearApiKey', 'draft']) visible(id, !!url);
    visible('ask', !!url && (!account || account.capabilities.includes('ask')));
    visible('connect', personal);
    set('connect', account ? t('Reconnect', '重新连接') : t('Connect', '连接'));
    set('settings', t('Backend URL', '服务地址'));
    set('setApiKey', personal ? t('Set token', '设置令牌') : t('Set key', '设置密钥'));
    set('clearApiKey', personal ? t('Clear token', '清除令牌') : t('Clear key', '清除密钥'));
    set('ask', t('Ask once', '单次问答'));
    set('draft', t('Draft once', '单次编程'));
    get('details').replaceChildren();
    if (account) {
      const { limits, expiresAt, capabilities } = account;
      get('details').append(
        element('div', t('Expires ', '有效期至 ') + new Date(expiresAt).toLocaleString()),
        element('div', limits.per_minute + t('/min · ', ' 次/分钟 · ') + limits.per_day + t('/day · ', ' 次/天 · ') + limits.concurrent + t(' concurrent', ' 并发')),
        element('div', capabilities.join(' · ')),
      );
    }
    let help = '';
    if (!trusted) help = t('Online assistance requires a trusted workspace.', '在线助手需要受信任的工作区。');
    else if (!url) help = t('Set a backend URL ending in /vscode/v1 to start chatting.', '设置以 /vscode/v1 结尾的服务地址，开始对话。');
    else if (!personal) help = t('This server supports Ask and Draft. For chat, use a /vscode/v1 address.', '此服务支持单次问答和编程。使用 /vscode/v1 地址可开启对话。');
    else if (!account) help = t('Set your personal token, then connect to start chatting.', '设置个人令牌，连接后开始对话。');
    else if (!modes.length) help = t('No conversation modes are enabled for this account.', '当前账号未开通对话功能。');
    set('welcome', help);
  }

  function renderHistory(state) {
    const rows = state.sessions.map((title, index) => {
      const row = element('div', '', 'row');
      const remove = button(t('Delete', '删除'), () => post('delete', { index }));
      remove.setAttribute('aria-label', t('Delete ', '删除 ') + title);
      row.append(button(title || t('Untitled', '未命名'), () => post('load', { index })), remove);
      return row;
    });
    if (!rows.length) rows.push(element('p', t('No saved conversations in this tab.', '当前标签页暂无历史对话。'), 'muted'));
    get('sessions').replaceChildren(...rows);
    set('historyTitle', modeInfo(state.mode).name);
    set('more', t('Load more', '加载更多'));
    visible('more', state.more);
  }

  function question(text, mode) {
    if (mode !== 'analysis') return element('div', text, 'question message');
    const source = element('details', '', 'question');
    source.append(element('summary', t('Submitted source', '已提交源码')), element('pre', text));
    return source;
  }

  function renderTurn(turn, index, mode) {
    const row = element('article');
    row.append(question(turn.prompt, mode));
    const pending = turn.status === 'AwaitingSelection';
    const status = pending ? t('Choose a category', '选择类别') : turn.status === 'Partial' ? t('Partial', '未完成') : '';
    row.append(element('h3', [turn.dialect.toUpperCase(), turn.category, status].filter(Boolean).join(' · ')));
    if (mode === 'template' && !pending) row.append(element('h4', t('Template and explanation', '模板与说明')));
    if (mode !== 'generic' || !turn.programs.length) row.append(element('div', turn.text, 'message'));
    if (turn.status === 'Complete') {
      if (turn.canCompare) row.append(button(t('Compare annotations', '对比注释'), () => post('compare', { index })));
      turn.programs.forEach((draft, program) => {
        const title = mode === 'template' ? t('Expanded program ', '展开程序 ') + (program + 1) : t('Draft program', '程序草稿');
        row.append(element('h4', title), element('pre', draft.code));
        if (draft.warnings.length) row.append(element('strong', t('Validation warnings', '校验警告')), list(draft.warnings));
        row.append(button(t('Open as unsaved SPF', '在未保存的 SPF 文件中打开'), () => post('open', { index, program })));
      });
    }
    if ((mode === 'generic' || mode === 'template') && !pending) {
      row.append(element('p', turn.programs.length
        ? t('Review motion, I/O and interlocks before use. Syntax checks cannot establish operational safety.', '使用前请检查运动、I/O 和联锁。语法检查无法保证实际操作安全。')
        : t('No validated draft is available. Treat this output as reference only.', '没有通过校验的草稿。此输出仅供参考。'), 'muted'));
    }
    if (turn.sources.length) {
      const refs = element('details');
      refs.append(element('summary', t('References', '参考资料') + ' (' + turn.sources.length + ')'), list(turn.sources));
      row.append(refs);
    }
    return row;
  }

  function renderTabs() {
    visible('tabs', true);
    get('tabs').setAttribute('aria-label', t('Assistant mode', '问答模式'));
    content.setAttribute('aria-labelledby', 'tab-' + view.mode);
    for (const tab of tabs) {
      const mode = tab.dataset.mode;
      const info = modeInfo(mode);
      const selected = mode === view.mode;
      const allowed = !view.account || view.modes.some(m => m.id === mode);
      tab.textContent = info.tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.setAttribute('aria-busy', String(view.busyModes.includes(mode)));
      tab.tabIndex = selected ? 0 : -1;
      tab.disabled = !allowed || (view.busy && !view.submitted);
      label(tab.id, info.name + (allowed ? '' : t(' · Not enabled for this account', ' · 当前账号未开通')));
    }
  }

  function updateInput() {
    const length = prompt.value.length;
    set('count', length.toLocaleString() + ' / ' + prompt.maxLength.toLocaleString());
    visible('suggestions', !length);
    get('send').disabled = !view.account || !view.modes.length || view.busy || (!prompt.hidden && !prompt.value.trim());
  }

  function renderComposer(active) {
    const { mode, turns, busy, historyOpen, submitted } = view;
    const pending = mode === 'template' && turns.at(-1)?.status === 'AwaitingSelection';
    const analysis = mode === 'analysis';
    const typing = !analysis && !pending && !historyOpen;
    visible('compose', busy || (!historyOpen && (!view.account || active)));
    visible('prompt', typing && !submitted);
    visible('count', typing && !busy && active);
    visible('dialect', !historyOpen && !(busy && !active));
    visible('send', !busy);
    visible('stop', busy);
    visible('status', busy);
    set('status', busy ? t('Working…', '处理中…') : '');
    set('stop', t('Stop', '停止'));
    const action = analysis ? t('Analyze source', '分析源码') : pending ? t('Choose category', '选择类别') : '';
    set('sendLabel', action);
    label('send', action || t('Send', '发送'));
    if (!action) get('send').title += ' (Ctrl+Enter / ⌘+Enter)';
    label('prompt', t('Prompt', '输入消息'));
    label('dialect', t('Controller dialect', '控制器版本'));
    prompt.placeholder = modeInfo(mode).placeholder || '';
    prompt.disabled = busy || !active;
    dialect.disabled = busy || !active || pending;
    updateInput();
  }

  function nearLatest() {
    return content.scrollHeight - content.scrollTop - content.clientHeight < 48;
  }

  function updateLatest() {
    visible('latest', !get('conversation').hidden && !nearLatest());
  }

  function jumpToLatest() {
    content.scrollTop = content.scrollHeight;
    updateLatest();
  }

  function renderPreview() {
    const submitted = view.submitted;
    visible('preview', !!submitted);
    get('submitted').replaceChildren();
    if (submitted?.prompt) get('submitted').append(question(submitted.prompt, view.mode));
    set('streamTitle', t('In progress · Unverified', '生成中 · 尚未校验'));
    set('progress', submitted ? view.progress || t('Waiting for a reply…', '正在等待回复…') : '');
    const empty = !submitted && !view.turns.length;
    visible('intro', !view.historyOpen && empty);
    visible('conversation', !view.historyOpen && !empty);
  }

  function render(state) {
    const { account, mode, busy, historyOpen, turns, clearPrompt } = state;
    const switching = view?.mode !== mode || view?.historyOpen !== historyOpen;
    const follow = switching || !view?.submitted || nearLatest();
    const changedAccount = !view || view.account?.userId !== account?.userId || view.url !== state.url;
    view = state;
    document.documentElement.lang = t('en', 'zh-CN');
    if (!account || changedAccount) drafts.clear();
    if (clearPrompt) drafts.delete(mode);
    const draft = drafts.get(mode);
    prompt.value = draft?.text || '';
    dialect.value = draft?.dialect || state.dialect;

    const active = !!account && state.modes.length > 0;
    renderService(state, changedAccount);
    visible('tools', active);
    visible('history', !historyOpen);
    visible('closeHistory', historyOpen);
    label('history', t('History', '历史对话'));
    label('closeHistory', t('Back', '返回'));
    label('new', t('New conversation', '新建对话'));
    set('title', historyOpen ? t('History', '历史对话') : state.title || t('New conversation', '新建对话'));
    get('title').title = get('title').textContent;
    visible('saved', historyOpen);
    if (historyOpen) renderHistory(state);
    else get('sessions').replaceChildren();

    const info = modeInfo(mode);
    set('greeting', t('Hi, I’m SPF Assistant', '你好，我是新松 AI'));
    set('hint', info.hint);
    const examples = active && !turns.length && !historyOpen ? info.examples || [] : [];
    get('suggestions').replaceChildren(...examples.map(text => button(text, () => {
      prompt.value = text;
      saveDraft();
      prompt.focus();
    })));
    get('turns').replaceChildren(...turns.map((turn, index) => renderTurn(turn, index, mode)));
    renderPreview();
    set('latest', t('↓ Latest', '↓ 跳至最新'));
    visible('error', !!state.error);
    set('error', state.error || '');
    set('notice', active ? t('Review AI output before use.', 'AI 生成的内容请核实后再使用。')
      : t('Local SPF tools work offline.', '本地 SPF 工具可离线使用。'));
    for (const node of document.querySelectorAll('header button, main button, #controls button')) node.disabled = busy;
    renderTabs();
    renderComposer(active);
    if (historyOpen || get('conversation').hidden) {
      if (switching || clearPrompt) content.scrollTop = 0;
    } else if (follow && (switching || clearPrompt || state.submitted)) jumpToLatest();
    updateLatest();
    if (active && !historyOpen && clearPrompt && follow) (prompt.hidden ? get('send') : prompt).focus();
  }

  function saveDraft() {
    drafts.set(view.mode, { text: prompt.value, dialect: dialect.value });
    updateInput();
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const mode = tab.dataset.mode;
      if (mode === view.mode || tab.disabled) return;
      if (view.account) vscode.postMessage({ action: 'mode', mode });
      else render({ ...view, mode }); // Preview a mode offline without contacting the host.
    });
    tab.addEventListener('keydown', event => {
      const available = tabs.filter(item => !item.disabled);
      const index = available.indexOf(tab);
      const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: -1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      const next = available.at(target % available.length);
      next.focus();
      next.click();
    });
  }
  for (const name of ['settings', 'setApiKey', 'clearApiKey', 'ask', 'draft',
    'new', 'history', 'closeHistory', 'more', 'stop']) {
    get(name).addEventListener('click', () => post(name));
  }
  get('connect').addEventListener('click', () => post('connect', { mode: view.mode }));
  get('latest').addEventListener('click', jumpToLatest);
  content.addEventListener('scroll', updateLatest);
  prompt.addEventListener('input', saveDraft);
  dialect.addEventListener('change', saveDraft);
  get('compose').addEventListener('submit', event => {
    event.preventDefault();
    if (get('send').disabled || view.historyOpen) return;
    get('send').disabled = true;
    post('send', { dialect: dialect.value, prompt: prompt.value });
  });
  prompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      get('compose').requestSubmit();
    }
  });
  window.addEventListener('message', ({ data }) => {
    if (data.type === 'state') render(data);
    if (data.type === 'submitted' && data.mode === view.mode) {
      view.submitted = data;
      view.busyModes.push(data.mode);
      renderPreview();
      renderTabs();
      renderComposer(true);
      jumpToLatest();
    }
    if (data.type === 'progress') {
      const follow = nearLatest();
      set('progress', data.text);
      if (follow) jumpToLatest();
    }
    if (data.type === 'settled') {
      if (data.clearPrompt) drafts.delete(data.mode);
      view.busyModes = view.busyModes.filter(mode => mode !== data.mode);
      renderTabs();
    }
  });
  post('ready');
})();
