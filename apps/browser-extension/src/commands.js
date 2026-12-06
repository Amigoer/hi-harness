const commandPaths = {
  addImages:
    'M8 13.5 14.8 6.7a2.3 2.3 0 0 1 3.2 3.2l-8.2 8.2a4 4 0 0 1-5.6-5.6l9-9a5 5 0 0 1 7 7l-9.1 9.1',
  translate:
    'M3 5h12m-6-3v3m4 1c-1.3 4.2-4.2 7.2-8 9m2-7c1.2 2.3 3.1 4.2 5.5 5.6M13 20l4.2-10 4.2 10m-6.8-3h5.2',
  polish: 'M4 20l4.1-.9L19 8.2l-3.2-3.3L4.9 15.8 4 20zm9.9-13.2 3.3 3.3M18 3l3 3',
  explain:
    'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2.5 5H17m-9.5 4H13',
  humanTodo: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-9 10v-2a6 6 0 0 1 6-6h4m2 5 2 2 4-5',
  remember: 'M6 20V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v15l-6-4-6 4z',
  agentTodo:
    'M7 3.5h10a3.5 3.5 0 0 1 3.5 3.5v10a3.5 3.5 0 0 1-3.5 3.5H7a3.5 3.5 0 0 1-3.5-3.5V7A3.5 3.5 0 0 1 7 3.5zm.5 8.5 3 3 6-6',
};
export const commands = [
  {
    id: 'agentTodo',
    aliases: ['td', 'db', 'todo', 'task', 'daiban', '待办', '记为待办', '创建任务', '给它记待办'],
  },
  {
    id: 'humanTodo',
    aliases: ['me', '我', 'wd', 'wo', 'mytask', 'human', 'wodedaiban', '我的待办', '给我记待办'],
  },
  {
    id: 'remember',
    aliases: ['sv', 'jxl', 'save', 'remember', 'jixialai', '记下来'],
  },
  { id: 'explain', aliases: ['ex', 'js', 'explain', 'jieshi', '解释'] },
  { id: 'polish', aliases: ['pl', 'rs', 'polish', 'runse', '润色'] },
  { id: 'translate', aliases: ['tr', 'fy', 'translate', 'fanyi', '翻译'] },
];

const commandInput = /^\s*([\\/@])([^\s\\/@]*)(?:[ \t]+([\s\S]*))?$/u;

export const mainCommand = (command) =>
  ['agentTodo', 'humanTodo', 'todo', 'remember'].includes(command);

export function commandDestination(command, current, temporary, choice) {
  if (!command || command === 'send') return current;
  return mainCommand(command) || choice === 'main' || !temporary ? { kind: 'main' } : temporary;
}

export function commandPayload(command, note, destination, t) {
  return {
    destination,
    text: note.trim(),
    command: command || 'send',
    ...(command && command !== 'send' ? { commandLabel: t(command) } : {}),
  };
}

export function commandMenu(input, list, trigger, t, run, addImages) {
  let matches = [],
    index = 0,
    composing = false;
  function close() {
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function select(i, reveal = false) {
    index = i;
    [...list.children].forEach((b, n) => b.setAttribute('aria-selected', String(n === index)));
    const row = list.children[index];
    input.setAttribute('aria-activedescendant', row.id);
    // Scroll the list only. Scrolling the row into view can also move the page behind the editor.
    if (reveal && list.scrollHeight > list.clientHeight) {
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top + list.clientTop)
        list.scrollTop += item.top - bounds.top - list.clientTop;
      else if (item.bottom > bounds.top + list.clientTop + list.clientHeight)
        list.scrollTop += item.bottom - bounds.top - list.clientTop - list.clientHeight;
    }
  }
  function show(prefix, query, withImages = false) {
    const q = query.toLowerCase().trim();
    matches = commands.filter(
      (c) => c.aliases.some((a) => a.startsWith(q)) || t(c.id).toLowerCase().startsWith(q),
    );
    if (withImages && addImages) matches.unshift({ id: 'addImages', aliases: [] });
    if (!matches.length) {
      close();
      return;
    }
    list.replaceChildren(
      ...matches.map((c, i) => {
        const row = document.createElement('button'),
          hints = document.createElement('span');
        row.type = 'button';
        row.tabIndex = -1;
        row.setAttribute('role', 'option');
        row.id = list.id + '-' + c.id;
        const label = document.createElement('span');
        label.className = 'command-name';
        label.textContent = t(c.id);
        const glyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        glyph.setAttribute('viewBox', '0 0 24 24');
        glyph.setAttribute('aria-hidden', 'true');
        const line = document.createElementNS(glyph.namespaceURI, 'path');
        line.setAttribute('d', commandPaths[c.id]);
        glyph.append(line);
        row.append(glyph, label);
        hints.className = 'aliases';
        for (const alias of c.aliases.slice(0, 2)) {
          const key = document.createElement('kbd');
          key.textContent = prefix + alias;
          hints.append(key);
        }
        row.append(hints);
        row.onpointermove = (e) => {
          if (e.pointerType === 'mouse' && index !== i) select(i);
        };
        row.onpointerdown = (e) => e.preventDefault();
        row.onclick = () => invoke(i);
        return row;
      }),
    );
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    list.scrollTop = 0;
    select(0);
  }
  function invoke(i) {
    const c = matches[i];
    close();
    if (c.id === 'addImages') return addImages();
    const match = commandInput.exec(input.value.trimEnd());
    const shortcut =
      match &&
      match[3] === undefined &&
      [...c.aliases, t(c.id).toLowerCase()].some((a) => a.startsWith(match[2].toLowerCase()));
    run(c.id, shortcut ? '' : input.value);
  }
  function update() {
    if (composing) return;
    const match = commandInput.exec(input.value);
    if (!match) return close();
    const [, prefix, query, note] = match;
    if (note === undefined) return show(prefix, query);
    const name = query.toLowerCase();
    const command = commands.find(
      (c) => c.aliases.includes(name) || t(c.id).toLowerCase() === name,
    );
    close();
    if (command) run(command.id, note);
  }
  input.addEventListener('input', update);
  input.addEventListener('compositionstart', () => {
    composing = true;
    close();
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    update();
  });
  input.addEventListener('blur', (e) => {
    if (
      e.relatedTarget !== trigger &&
      !e.relatedTarget?.closest('.send-action') &&
      !list.contains(e.relatedTarget)
    )
      close();
  });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !list.hidden) close();
  });
  input.addEventListener(
    'keydown',
    (e) => {
      if (list.hidden || composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab') {
        close();
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key) || e.shiftKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter') invoke(index);
      else
        select((index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length, true);
    },
    true,
  );
  return {
    close,
    relabel() {
      if (!list.hidden)
        Array.from(list.children).forEach((row, i) => {
          row.querySelector('.command-name').textContent = t(matches[i].id);
        });
    },
    pick() {
      if (list.hidden || !matches.length) return false;
      invoke(index);
      return true;
    },
    toggle() {
      if (list.hidden || (addImages && matches[0]?.id !== 'addImages')) {
        input.focus({ preventScroll: true });
        show('/', '', true);
      } else close();
    },
  };
}
