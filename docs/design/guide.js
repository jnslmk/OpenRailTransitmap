// @ts-check
/* global document, getComputedStyle */
'use strict';

// This page also opens from file:// without a server or a transit data build.
const query = /** @type {HTMLInputElement} */ (document.querySelector('#query'));
const chips = [...document.querySelectorAll('.row .chip')];
const departures = [...document.querySelectorAll('#matches [data-mode]')];
function filterBoard() {
  const modes = chips.filter((chip) => chip.matches('.on')).map((chip) => chip.textContent);
  const text = query.value.trim().toLowerCase();
  for (const departure of departures) {
    const visible =
      modes.includes(departure.getAttribute('data-mode')) &&
      departure.textContent.toLowerCase().includes(text);
    departure.toggleAttribute('hidden', !visible);
  }
  document.querySelector('#matches p').toggleAttribute(
    'hidden',
    departures.some((row) => !row.hasAttribute('hidden')),
  );
}
query.addEventListener('input', filterBoard);
for (const chip of chips) {
  chip.addEventListener('click', () => {
    chip.setAttribute('aria-pressed', String(chip.classList.toggle('on')));
    filterBoard();
  });
}

const bands = [
  ['punctual', 'To the minute', 60],
  ['slight', '1–5 min', 24],
  ['late', '6–15 min', 10],
  ['severe', '16 min or more', 4],
  ['cancelled', 'Cancelled', 2],
];
for (const [key, label, count] of bands) {
  const band = document.createElement('span');
  band.className = 'punct-band punct-band-' + key;
  band.style.flexGrow = String(count);
  document.querySelector('.punct-bands').append(band);
  const item = document.createElement('span');
  item.className = 'punct-legend-item';
  const swatch = document.createElement('span');
  swatch.className = 'punct-swatch punct-band-' + key;
  item.append(swatch, label + ' (' + count + ')');
  document.querySelector('.punct-legend').append(item);
}

const state = /** @type {HTMLSelectElement} */ (document.querySelector('#state'));
const tabs = [...document.querySelector('.tabs').querySelectorAll('button')];
const message = document.querySelector('#message');
const retry = document.querySelector('#retry');
function renderInspector() {
  const selected = document.querySelector('.tab.on');
  const subject = selected.id === 'quality' ? 'punctuality data' : 'timetable';
  const messages = {
    ready: '',
    loading: 'Loading ' + subject + '…',
    empty: 'No ' + subject + ' available for RE 1.',
    error: 'Could not load the ' + subject + '. Try again.',
  };
  for (const panel of document.querySelectorAll('[role="tabpanel"]')) {
    panel.toggleAttribute(
      'hidden',
      state.value !== 'ready' || panel.id !== selected.getAttribute('aria-controls'),
    );
  }
  message.textContent = messages[state.value];
  message.toggleAttribute('hidden', state.value === 'ready');
  retry.toggleAttribute('hidden', state.value !== 'error');
}
state.addEventListener('change', renderInspector);
retry.addEventListener('click', () => {
  state.value = 'ready';
  renderInspector();
  tabs.find((tab) => tab.matches('.on')).focus();
});
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const other of tabs) {
      other.classList.toggle('on', other === tab);
      other.setAttribute('aria-selected', String(other === tab));
      other.tabIndex = other === tab ? 0 : -1;
    }
    renderInspector();
  });
  tab.addEventListener('keydown', (event) => {
    const adjacent = tabs.find((other) => other !== tab);
    const next = { ArrowLeft: adjacent, ArrowRight: adjacent, Home: tabs[0], End: tabs[1] }[
      event.key
    ];
    if (!next) return;
    event.preventDefault();
    next.click();
    next.focus();
  });
}

const styles = getComputedStyle(document.documentElement);
const value = (/** @type {string} */ name) => styles.getPropertyValue('--' + name).trim();
for (const name of ['accent', 'ink', 'muted', 'grey', 'ground', 'panel']) {
  const swatch = document.createElement('span');
  swatch.style.backgroundColor = value(name);
  const code = document.createElement('code');
  const hex = document.createElement('small');
  hex.textContent = value(name);
  code.append('--' + name, hex);
  const sample = document.createElement('div');
  sample.append(swatch, code);
  document.querySelector('#palette').append(sample);
}
for (const [label, names] of Object.entries({
  'IBM Plex Sans': ['text-body', 'text-control', 'text-support'],
  'Special roles': ['text-heading', 'text-title', 'text-percentage', 'text-badge'],
  Spacing: ['space-sm', 'space-md', 'space-lg'],
  Corners: ['radius-band', 'radius-badge', 'radius-sm', 'radius-md', 'radius-pill'],
  'Touch and focus': ['target-touch', 'focus-ring'],
})) {
  const row = document.createElement('div');
  const term = document.createElement('dt');
  term.textContent = label;
  row.append(term);
  for (const name of names) {
    const dd = document.createElement('dd');
    const code = document.createElement('code');
    code.textContent = '--' + name;
    dd.append(code, ' ' + value(name));
    row.append(dd);
  }
  document.querySelector('#metrics').append(row);
}

// Each SVG defaults to the map colours. Its #journey fragment previews the
// planner palette without fetching the file or duplicating the route geometry.
function updateIdentity() {
  const shape = document.querySelector('input[name="junction"]:checked').getAttribute('value');
  const fragment = document.querySelector('input[value="journey"]:checked') ? '#journey' : '';
  const src = 'taktlos-' + shape + '.svg' + fragment;
  for (const img of document.querySelectorAll('.identity-study .symbol')) {
    img.setAttribute('src', src);
  }
  document.querySelector('#symbol-link').setAttribute('href', src);
  for (const img of document.querySelectorAll('.geometry .symbol')) {
    img.setAttribute('src', img.getAttribute('src').split('#')[0] + fragment);
  }
}
document.querySelector('#identity').addEventListener('change', updateIdentity);
updateIdentity();
