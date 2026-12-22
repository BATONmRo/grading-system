export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (['checked', 'disabled', 'selected', 'value', 'hidden', 'open'].includes(key)) node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

export const button = (text, action, className = 'button', attrs = {}) =>
  element('button', { type: 'button', class: className, onclick: action, ...attrs }, text);

export const badge = (text, tone = 'neutral') => element('span', { class: 'badge badge-' + tone }, text);

export function masthead(home, actions, links = []) {
  return element('header', { class: 'masthead' }, element('div', { class: 'wrap nav' },
    element('a', { class: 'brand', href: home },
      element('img', { class: 'brand-mark', src: new URL('../../assets/course-mark.svg', import.meta.url).href, alt: '', width: 32, height: 32 }),
      element('span', {}, 'От MVP до бизнеса')),
    links.length ? element('nav', { class: 'nav-links', 'aria-label': 'Разделы курса' }, links) : null,
    element('div', { class: 'nav-actions' }, actions)));
}

export const footer = () => element('footer', { class: 'site-footer' },
  element('div', { class: 'wrap' }, 'От MVP до бизнеса'));

export function feedback() {
  const view = element('div', { class: 'notice', role: 'status', hidden: true });
  function show(message = '', tone = 'neutral', action) {
    view.hidden = !message;
    view.dataset.tone = tone;
    view.replaceChildren(element('span', {}, message));
    if (action) view.append(button(action.label, action.run, 'button button-small'));
  }
  return { view, show };
}

export function confirmAction(title, message, choices) {
  const heading = element('h2', { id: 'dialog-heading' }, title);
  const dialog = element('dialog', { class: 'dialog', 'aria-labelledby': heading.id });
  const actions = element('div', { class: 'actions' }, choices.map(choice =>
    button(choice.label, () => dialog.close(choice.value), choice.primary ? 'button button-primary' : 'button')));
  dialog.append(heading, element('p', {}, message), actions);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue;
      dialog.remove();
      resolve(value);
    }, { once: true });
    dialog.showModal();
  });
}

export function formatTime(value) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}
