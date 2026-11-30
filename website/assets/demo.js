(() => {
  const studio = document.querySelector('.studio');
  const $ = (selector) => studio.querySelector(selector);
  const t = JSON.parse(document.getElementById('demo-copy').textContent);
  const runtime = $('#demo-runtime'),
    model = $('#demo-model');
  const models = {
    Codex: ['GPT-5.2', 'GPT-5.2-Codex'],
    Pi: ['Sonnet 4.5', 'Haiku 4.5'],
    OpenClaw: ['Sonnet 4.5', 'GPT-5.2'],
    OpenCode: ['GPT-5.2-Codex', 'Sonnet 4.5'],
  };
  const events = [
    {
      time: '09:05',
      source: 'minutes',
      title: 'notesTitle',
      quote: 'notesQuote',
      result: 'followUp',
      message: 'notesAction',
    },
    {
      time: '09:12',
      source: 'docSource',
      title: 'docTitle',
      quote: 'docQuote',
      result: 'deferred',
      message: 'docAction',
    },
    {
      time: '09:20',
      source: 'formSource',
      title: 'formTitle',
      quote: 'formQuote',
      result: 'decisionNeeded',
      message: 'formAction',
      roster: { ready: 8, total: 12 },
    },
    {
      time: '16:00',
      source: 'timerSource',
      title: 'timerTitle',
      quote: 'timerQuote',
      result: 'published',
    },
  ];
  const titles = {
    goal: 'pilot',
    activity: 'activity',
    schedule: 'schedules',
    memory: 'memoryLibrary',
    pet: 'petName',
  };
  const messages = $('#studio-messages');
  const initialMessages = [...messages.children].map((node) => node.cloneNode(true));
  let count = 0,
    choice = null,
    playing = false,
    timer = 0,
    view = 'goal',
    quietUntil = 0;
  const awaitingChoice = () => count === 3 && !choice;
  const finished = () => count === events.length;
  const currentTime = () => (count ? events[count - 1].time : '09:00');
  const minutes = () => {
    const [h, m] = currentTime().split(':').map(Number);
    return h * 60 + m;
  };
  const button = (action) => $('[data-action="' + action + '"]');

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function link(label, data, value) {
    const node = el('button', 'studio-link', label);
    node.type = 'button';
    node.dataset[data] = value;
    return node;
  }
  function fillModels() {
    model.replaceChildren(...models[runtime.value].map((name) => new Option(name, name)));
  }
  function showView(next, focus = true) {
    view = next;
    for (const panel of studio.querySelectorAll('[data-panel]'))
      panel.hidden = panel.dataset.panel !== next;
    for (const tab of studio.querySelectorAll('.studio-nav [data-view]')) {
      if (tab.dataset.view === next) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    $('#studio-title').textContent = t[titles[next]];
    $('#studio-parent').textContent = t[next === 'goal' ? 'goalChat' : 'workspace'];
    $('#studio-config').hidden = next !== 'goal';
    if (focus) $('#studio-title').focus({ preventScroll: true });
    $('#studio-body').scrollTop = next === 'goal' ? $('#studio-body').scrollHeight : 0;
  }
  function refresh() {
    const clock = currentTime();
    $('#studio-time').textContent = clock;
    $('#event-count').textContent = count;
    $('#no-events').hidden = count > 0;
    $('#studio-decision').hidden = !awaitingChoice();
    $('#schedule-status').textContent = t[finished() ? 'completed' : 'scheduled'];
    $('#run-check').hidden = count !== 3 || !choice;
    $('#check-result').hidden = !finished();
    const muted = minutes() < quietUntil;
    const pet = muted
      ? 'snoozed'
      : finished()
        ? 'published'
        : awaitingChoice()
          ? 'decisionNeeded'
          : 'onWatch';
    $('.pet-card').toggleAttribute('data-alert', !muted && awaitingChoice());
    $('#pet-schedule').textContent = t[finished() ? 'completed' : 'dueTime'];
    $('#pet-status').textContent = $('#pet-update').textContent = t[pet];
    button('quiet').textContent = t[muted ? 'resume' : 'quiet'];
    button('quiet').setAttribute('aria-pressed', String(muted));
    const hint = [
      'startHint',
      'eventOneHint',
      'eventTwoHint',
      choice ? 'afterChoice' : 'decisionPrompt',
      'finished',
    ][count];
    $('#studio-hint').textContent = t[hint];
    $('#studio-stage').textContent = count
      ? t.progress + ' ' + count + ' / ' + events.length
      : t.storyLabel;
    button('restart').hidden = count === 0;
    button('step').hidden = count === 0 || awaitingChoice() || finished();
    button('step').textContent = t[count === 3 ? 'jumpCheck' : 'nextEvent'];
    button('play').textContent =
      t[
        finished()
          ? 'readRecap'
          : awaitingChoice()
            ? 'chooseNow'
            : playing
              ? 'pause'
              : count
                ? 'continuePlay'
                : 'start'
      ];
  }
  function queueNext() {
    clearTimeout(timer);
    if (playing && !awaitingChoice() && !finished() && !document.hidden)
      timer = setTimeout(advance, 6500);
  }
  function appendReply(time, text, options = {}) {
    const row = el('div', 'studio-message');
    const avatar = el('img');
    avatar.src = '/assets/xiaohai.png';
    avatar.alt = '';
    avatar.width = 32;
    avatar.height = 32;
    const body = el('div'),
      by = el('div', 'studio-by');
    by.append(el('b', '', t.petName), el('time', '', time));
    body.append(by);
    if (options.heading) body.append(el('h4', '', options.heading));
    body.append(el('p', '', text));
    if (options.roster) {
      const { ready, total } = options.roster;
      const roster = link('', 'source', options.source);
      roster.className = 'studio-roster';
      const heading = el('span', 'roster-heading');
      heading.append(el('b', '', t.rosterTitle), el('span', '', t.seeSource + ' →'));
      const track = el('span', 'roster-track');
      track.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < total; i++) track.append(el('i', i < ready ? 'ready' : ''));
      const legend = el('span', 'roster-legend');
      legend.append(
        el('span', '', ready + ' ' + t.verified),
        el('span', '', total - ready + ' ' + t.outstanding),
      );
      roster.append(heading, track, legend);
      body.append(roster);
    }
    const meta = el('div', 'studio-meta');
    meta.append(el('span', '', runtime.value + ' / ' + model.value));
    if (options.source !== undefined && !options.roster)
      meta.append(link(t.seeSource, 'source', options.source));
    if (options.memory) meta.append(link(t.usedMemory, 'view', 'memory'));
    body.append(meta);
    row.append(avatar, body);
    messages.append(row);
  }
  function addRecord(index, event, text) {
    const record = el('details', 'studio-record');
    record.dataset.record = index;
    const summary = el('summary'),
      title = el('span', 'studio-record-title');
    title.append(
      el('small', '', event.time + '  /  ' + t[event.source]),
      el('b', '', t[event.title]),
    );
    summary.append(title, el('span', 'studio-outcome', t[event.result]));
    const details = el('div', 'studio-record-body');
    details.append(
      el('small', '', t.sourceText),
      el('blockquote', '', t[event.quote]),
      el('small', '', t.outcome),
      el('p', '', text),
    );
    if (event.result !== 'deferred')
      details.append(
        el('small', '', runtime.value + ' / ' + model.value),
        link(t.openGoal + ' →', 'view', 'goal'),
      );
    record.append(summary, details);
    $('#studio-feed').prepend(record);
  }
  function advance() {
    if (awaitingChoice() || finished()) return;
    const index = count++,
      event = events[index];
    const text = t[event.message || (choice === 'prepare' ? 'prepRecap' : 'holdRecap')];
    addRecord(index, event, text);
    if (event.result !== 'deferred') {
      appendReply(event.time, text, {
        source: index,
        memory: index === 0,
        roster: event.roster,
        heading: index === 3 ? t.recapHeading : '',
      });
    }
    if (finished()) playing = false;
    refresh();
    if (view === 'goal' && event.result !== 'deferred')
      $('#studio-body').scrollTop = $('#studio-body').scrollHeight;
    $('#studio-notice').textContent = event.time + ' ' + t[event.title] + ' — ' + t[event.result];
    queueNext();
  }
  function decide(selected) {
    if (!awaitingChoice()) return;
    choice = selected;
    messages.append(el('div', 'studio-user', t[choice === 'prepare' ? 'prepare' : 'hold']));
    appendReply(currentTime(), t[choice === 'prepare' ? 'prepReply' : 'holdReply']);
    const record = $('[data-record="2"]');
    record.querySelector('.studio-outcome').textContent = t.decided;
    record
      .querySelector('.studio-record-body')
      .append(el('p', '', t[choice === 'prepare' ? 'prepReply' : 'holdReply']));
    refresh();
    $('#studio-body').scrollTop = $('#studio-body').scrollHeight;
    button('step').focus({ preventScroll: true });
    $('#studio-notice').textContent = t.decided;
    queueNext();
  }
  function reset() {
    clearTimeout(timer);
    count = 0;
    choice = null;
    playing = false;
    quietUntil = 0;
    $('#studio-feed').replaceChildren();
    messages.replaceChildren(...initialMessages.map((node) => node.cloneNode(true)));
    runtime.value = 'Codex';
    fillModels();
    showView('goal', false);
    refresh();
    $('#studio-notice').textContent = '';
    button('play').focus({ preventScroll: true });
  }
  studio.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.view) {
      showView(target.dataset.view);
      return;
    }
    if (target.hasAttribute('data-source')) {
      showView('activity');
      const record = $('[data-record="' + target.dataset.source + '"]');
      record.open = true;
      record.querySelector('summary').focus({ preventScroll: true });
      $('#studio-body').scrollTop +=
        record.getBoundingClientRect().top - $('#studio-body').getBoundingClientRect().top - 12;
      return;
    }
    if (target.dataset.choice) {
      decide(target.dataset.choice);
      return;
    }
    switch (target.dataset.action) {
      case 'play':
        if (awaitingChoice() || finished()) {
          showView('goal');
          if (awaitingChoice()) $('[data-choice]').focus({ preventScroll: true });
        } else {
          playing = !playing;
          if (!count) advance();
          else {
            refresh();
            queueNext();
          }
        }
        break;
      case 'step':
      case 'run':
        playing = false;
        advance();
        break;
      case 'restart':
        reset();
        break;
      case 'quiet':
        quietUntil = quietUntil > minutes() ? 0 : minutes() + 60;
        refresh();
        break;
    }
  });
  runtime.addEventListener('change', fillModels);
  document.addEventListener('visibilitychange', queueNext);
  const legacy = { proactive: 'goal', goals: 'goal', personal: 'memory', focus: 'activity' };
  function openLinkedView() {
    const hash = location.hash.slice(1);
    const next = Object.hasOwn(legacy, hash) ? legacy[hash] : null;
    if (next) {
      showView(next, false);
      studio.scrollIntoView({ block: 'start' });
    }
  }
  document.querySelector('.hero .primary').addEventListener('click', () => {
    if (count === 0) {
      playing = true;
      advance();
    }
  });
  fillModels();
  refresh();
  openLinkedView();
  window.addEventListener('hashchange', openLinkedView);
})();
