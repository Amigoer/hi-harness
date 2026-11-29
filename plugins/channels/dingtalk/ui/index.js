const groups = {
  im: ['聊天消息', 'Chat'],
  mail: ['邮件', 'Mail'],
  oa: ['审批', 'Approvals'],
  todo: ['待办', 'Tasks'],
  calendar: ['日历', 'Calendar'],
  doc: ['云文档', 'Documents'],
};
export function mount(element, context) {
  const section = context.contributionId;
  const en = context.locale === 'en';
  const local = (zh, eng) => (en ? eng : zh);
  const form = document.createElement('div');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  element.replaceChildren(form, status);
  let active = true;
  let selectedAccount;
  function show(data) {
    form.replaceChildren();
    if (data.connected === false) {
      status.textContent = local('连接钉钉后可修改设置。', 'Connect DingTalk to change settings.');
      return;
    }
    status.textContent = '';
    if (data.accounts?.length) {
      const choice = data.accounts.find((a) => a.account === selectedAccount) || data.accounts[0];
      selectedAccount = choice.account;
      if (data.accounts.length > 1) {
        const label = document.createElement('label');
        label.textContent = local('连接账号 ', 'Connected account ');
        const selector = document.createElement('select');
        for (const a of data.accounts) {
          const organization =
            a.organization || local('组织名称未知', 'Organization name unavailable');
          selector.add(new Option(a.name + ' · ' + organization, a.account));
        }
        selector.value = selectedAccount;
        selector.onchange = () => {
          selectedAccount = selector.value;
          show(data);
        };
        label.append(selector);
        form.append(label);
      }
      draw(choice);
      return;
    }
    draw(data);
  }
  function draw(data) {
    for (const { group, options } of data.groups) {
      const fieldset = document.createElement('fieldset');
      fieldset.className = 'dingtalk-options';
      const title = document.createElement('legend');
      title.textContent = groups[group][en ? 1 : 0];
      fieldset.append(title);
      for (const option of options) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = option.enabled;
        label.append(input, document.createTextNode(option.label[en ? 1 : 0]));
        fieldset.append(label);
        input.onchange = async () => {
          const enabled = input.checked;
          const fields = form.querySelectorAll('fieldset,select');
          fields.forEach((field) => (field.disabled = true));
          status.textContent = local('正在保存…', 'Saving…');
          try {
            const result = await context.client.request('POST', '/' + section, {
              account: data.account,
              id: option.id,
              enabled,
            });
            if (!active) return;
            if (result.connected === false) {
              show(result);
              return;
            }
            // 保留当前焦点，同时反映其他窗口刚保存的设置。
            data.groups = result.groups;
            const inputs = form.querySelectorAll('input');
            result.groups
              .flatMap((g) => g.options)
              .forEach((v, i) => {
                inputs[i].checked = v.enabled;
              });
            status.textContent = local('已保存', 'Saved');
          } catch {
            if (active)
              await load(
                local(
                  '保存未确认，已重新读取当前设置。',
                  'Save could not be confirmed. Current settings were reloaded.',
                ),
              );
          } finally {
            fields.forEach((field) => (field.disabled = false));
          }
        };
      }
      form.append(fieldset);
    }
  }
  async function load(message = '') {
    status.textContent = local('正在读取…', 'Loading…');
    try {
      const data = await context.client.request('GET', '/' + section);
      if (!active) return;
      show(data);
      if (message && data.connected !== false) status.textContent = message;
    } catch {
      if (!active) return;
      const retry = document.createElement('button');
      retry.className = 'pill';
      retry.textContent = local('重试', 'Retry');
      retry.onclick = () => void load();
      form.replaceChildren(retry);
      status.textContent = local('暂时无法读取钉钉设置。', 'Could not load DingTalk settings.');
    }
  }
  void load();
  return {
    unmount() {
      active = false;
      element.replaceChildren();
    },
  };
}
