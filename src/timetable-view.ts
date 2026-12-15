/**
 * The line inspector's Timetable tab: pick a day, a direction and a departure,
 * and read off that run stop by stop.
 *
 * The order on screen is the order of the questions. The stop list is the
 * answer, so it always describes one real run with clock times, not a typical
 * one: stops, waits and run times differ between the 05:49 and the 23:18.
 */

import { LiveDataError } from './live.ts';
import { t } from './strings.ts';
import {
  addDays,
  dayStart,
  departuresFrom,
  formatClock,
  isDay,
  loadTimetable,
  mainOrigin,
  sense,
  berlinDate,
  weekStart,
  type DayTimetable,
  type Direction,
  type Run,
  type TimetableLine,
  type TimetableStation,
} from './timetable.ts';

export interface TimetableHost {
  line: TimetableLine & { colour: string };
  stations: TimetableStation[];
  everywhere: { name: string; at: [number, number] }[];
  /** The station the line was opened from, whose departures are then the ones wanted. */
  stationName?: string;
  day: string | null;
  /** Null for today, so a link shared now still means today tomorrow. */
  onDay: (day: string | null) => void;
  /** A timetable was shown: credit its source. */
  onUsed: () => void;
}

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const dayFormat = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  return (day: string) => format.format(Date.parse(`${day}T12:00:00Z`));
};
const weekdayOf = dayFormat({ weekday: 'short' });
const dateOf = dayFormat({ day: 'numeric' });
const longDay = dayFormat({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/** Beyond this many, one row per hour reads faster than a run of full times. */
const DENSE = 30;
const MINUTE = 60000;

let current: AbortController | null = null;

/** Drop whatever is loading: the panel has moved on and nobody will read it. */
export function stopTimetable() {
  current?.abort();
  current = null;
}

export function renderTimetable(root: HTMLElement, host: TimetableHost) {
  const s = t();
  const today = () => berlinDate(Date.now());
  let day = host.day ?? today();
  let data: DayTimetable | null = null;
  // What the reader chose, carried from one day or direction to the next: the
  // stop by key, and the departure by its time of day.
  let heading: string[] | null = null;
  let from: string | null = null;
  let clock: number | null = null;
  let runId: string | null = null;
  let listOpen: boolean | null = null;

  const picker = el('div', 'tt-days');
  const body = el('div', 'tt-body');
  root.replaceChildren(picker, body);
  root.classList.add('tt');
  renderDays();
  load();

  // --- day --------------------------------------------------------------------

  function setDay(next: string) {
    if (next === day) return;
    day = next;
    host.onDay(day === today() ? null : day);
    renderDays();
    load();
  }

  function renderDays() {
    // A rebuilt strip must not drop the focus of whoever is stepping through it.
    const focused = (document.activeElement as HTMLElement | null)?.dataset.focus;
    const refocus = !!focused && picker.contains(document.activeElement);

    const head = el('div', 'tt-days-head');
    const date = el('input', 'tt-date');
    date.type = 'date';
    date.value = day;
    date.required = true;
    date.dataset.focus = 'date';
    date.setAttribute('aria-label', s.timetableDate);
    date.onchange = () => {
      if (isDay(date.value)) setDay(date.value);
      else date.value = day;
    };
    head.append(date);
    if (day !== today()) {
      const back = el('button', 'text-action', s.timetableToday);
      back.type = 'button';
      back.onclick = () => {
        setDay(today());
        picker.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      };
      head.append(back);
    }

    const strip = el('div', 'tt-week');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', s.timetableWeek);
    const step = (by: number, label: string, glyph: string) => {
      const b = el('button', 'tt-step', glyph);
      b.type = 'button';
      b.title = label;
      b.dataset.focus = label;
      b.setAttribute('aria-label', label);
      b.onclick = () => setDay(addDays(day, by));
      return b;
    };
    strip.append(step(-7, s.timetableEarlierWeek, '‹'));
    const monday = weekStart(day);
    for (let i = 0; i < 7; i++) {
      const d = addDays(monday, i);
      const b = el('button', 'tt-day');
      b.type = 'button';
      b.dataset.focus = `day-${i}`;
      b.append(el('span', 'tt-weekday', weekdayOf(d)), el('span', 'tt-date-no', dateOf(d)));
      b.setAttribute('aria-label', longDay(d));
      b.setAttribute('aria-pressed', String(d === day));
      if (d === today()) b.setAttribute('aria-current', 'date');
      b.onclick = () => setDay(d);
      strip.append(b);
    }
    strip.append(step(7, s.timetableLaterWeek, '›'));
    picker.replaceChildren(head, strip);
    if (refocus) picker.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
  }

  // --- loading ----------------------------------------------------------------

  function load() {
    stopTimetable();
    const controller = new AbortController();
    current = controller;
    const timer = window.setTimeout(() => controller.abort(), 20000);
    // The last day stays readable, dimmed, until the next one replaces it.
    body.setAttribute('aria-busy', 'true');
    if (!data) body.replaceChildren(el('p', 'muted', s.timetableLoading));
    loadTimetable(host.line, host.stations, host.everywhere, day, controller.signal)
      .then((result) => {
        if (current !== controller) return;
        data = result;
        if (data.directions.length) host.onUsed();
        renderBody();
      })
      .catch((err: unknown) => {
        if (current !== controller) return;
        const expected =
          err instanceof LiveDataError ||
          (err instanceof DOMException && err.name === 'AbortError');
        if (!expected) console.error('[timetable] failed unexpectedly:', err);
        data = null;
        const retry = el('button', 'text-action', s.retry);
        retry.type = 'button';
        retry.onclick = load;
        body.replaceChildren(el('p', 'muted', s.timetableUnavailable), retry);
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (current === controller) body.removeAttribute('aria-busy');
      });
  }

  // --- the day's service ------------------------------------------------------

  const nameOf = (key: string) => data!.stops.get(key)?.name ?? '';
  const timeOfDay = (at: number) => at - data!.dayStart;

  function renderBody() {
    if (!data!.directions.length) {
      body.replaceChildren(
        el('p', '', s.timetableEmpty(host.line.ref, longDay(day))),
        el('p', 'muted', s.timetableEmptyHint),
      );
      return;
    }
    const { directions } = data!;
    const direction =
      (heading && directions.find((d) => sense(heading!, d.stops) > 0)) || directions[0];
    heading = direction.stops;

    const focusedId = (document.activeElement as HTMLElement | null)?.id;
    const refocus = !!focusedId && body.contains(document.activeElement);

    const named = host.stationName
      ? direction.stops.find(
          (key) =>
            host.stations.find((st) => st.id === key)?.name === host.stationName &&
            departuresFrom(direction, key).length,
        )
      : undefined;
    const origin =
      from && departuresFrom(direction, from).length ? from : (named ?? mainOrigin(direction));
    const board = departuresFrom(direction, origin);
    const chosen = pick(board);
    // Without a choice of the reader's own, "the next one" is worked out afresh.
    if (clock !== null) clock = timeOfDay(board[chosen].at);
    runId = board[chosen].run.id;

    const parts: HTMLElement[] = [];
    if (directions.length > 1) parts.push(directionSwitch(directions, direction));
    parts.push(originRow(direction, origin));
    parts.push(dayList(board, chosen, direction, origin));
    parts.push(...runTable(board, chosen, direction, origin));
    parts.push(el('p', 'tt-source muted', s.timetableSource(data!.anchors.join(', '))));
    body.replaceChildren(...parts);
    if (refocus) document.getElementById(focusedId)?.focus({ preventScroll: true });
  }

  /**
   * The same train if it is on this board, seen from another stop. Otherwise
   * the departure nearest the time last chosen; before any choice, the next
   * one to leave.
   */
  function pick(board: { run: Run; at: number }[]): number {
    const same = board.findIndex((d) => d.run.id === runId);
    if (same >= 0) return same;
    if (clock === null) {
      const now = Date.now() - dayStart(today());
      const next = board.findIndex((d) => timeOfDay(d.at) >= now);
      return next < 0 ? board.length - 1 : next;
    }
    const want = clock;
    return board.reduce(
      (best, d, i) =>
        Math.abs(timeOfDay(d.at) - want) < Math.abs(timeOfDay(board[best].at) - want) ? i : best,
      0,
    );
  }

  function choose(at: number) {
    clock = timeOfDay(at);
    // A departure picked by hand replaces the run that was kept.
    runId = null;
    renderBody();
  }

  function directionSwitch(directions: Direction[], active: Direction): HTMLElement {
    const box = el('div', 'tabs tt-directions');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', s.timetableDirection);
    directions.forEach((d, i) => {
      const on = d === active;
      const b = el('button', `tab${on ? ' on' : ''}`, s.timetableTo(endsOf(d)));
      b.type = 'button';
      b.id = `tt-direction-${i}`;
      b.setAttribute('aria-pressed', String(on));
      b.onclick = () => {
        heading = d.stops;
        from = null;
        renderBody();
      };
      box.append(b);
    });
    return box;
  }

  /** Where a direction goes: its usual end, and the second if a good share go there. */
  function endsOf(d: Direction): string {
    const share = (key: string) =>
      d.runs.filter((r) => r.calls[r.calls.length - 1].stop === key).length / d.runs.length;
    return d.ends
      .slice(0, 2)
      .filter((key, i) => i === 0 || share(key) >= 0.25)
      .map(nameOf)
      .join(' / ');
  }

  function originRow(direction: Direction, origin: string): HTMLElement {
    const row = el('div', 'tt-origin');
    const label = el('label', '', s.timetableFrom);
    label.htmlFor = 'tt-origin';
    const select = el('select', 'select');
    select.id = 'tt-origin';
    for (const key of direction.stops) {
      if (!departuresFrom(direction, key).length) continue;
      const option = el('option', '', nameOf(key));
      option.value = key;
      option.selected = key === origin;
      select.append(option);
    }
    select.onchange = () => {
      from = select.value;
      renderBody();
    };
    row.append(label, select);
    return row;
  }

  /**
   * The whole day at a glance. A sparse line lists its times; a dense one is
   * set by the hour, as station posters are. Dense lists and phones start
   * folded, so the stops are not a screen of minutes away. Letters mark runs
   * that end elsewhere.
   */
  function dayList(
    board: { run: Run; at: number }[],
    chosen: number,
    direction: Direction,
    origin: string,
  ): HTMLElement {
    const dense = board.length > DENSE;
    const details = el('details', 'tt-list');
    details.open = listOpen ?? !(dense || window.matchMedia('(max-width: 820px)').matches);
    details.ontoggle = () => {
      if (details.isConnected) listOpen = details.open;
    };
    const span = `${formatClock(board[0].at)} – ${formatClock(board[board.length - 1].at)}`;
    const summary = el('summary', '', s.timetableDayList(board.length));
    summary.id = 'tt-list';
    summary.append(el('span', 'tt-span', span));

    const endOf = (run: Run) => run.calls[run.calls.length - 1].stop;
    const tally = new Map<string, number>();
    for (const { run } of board) tally.set(endOf(run), (tally.get(endOf(run)) ?? 0) + 1);
    const others = [...tally]
      .sort((a, b) => b[1] - a[1])
      .slice(1)
      .map(([key]) => key);
    const letter = (run: Run) => {
      const i = others.indexOf(endOf(run));
      return i < 0 ? '' : String.fromCharCode(97 + (i % 26));
    };

    const grid = el('div', dense ? 'tt-hours' : 'tt-times');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', s.timetableDayList(board.length));
    const past = day === today() ? Date.now() : 0;
    let hour = '';
    let row: HTMLElement = grid;
    board.forEach(({ run, at }, i) => {
      const time = formatClock(at);
      if (dense && time.slice(0, 2) !== hour) {
        hour = time.slice(0, 2);
        row = el('div', 'tt-minutes');
        const label = el('span', 'tt-hour', hour);
        label.setAttribute('aria-hidden', 'true');
        grid.append(label, row);
      }
      const b = el('button', 'tt-time', dense ? time.slice(3) : time);
      b.type = 'button';
      b.id = `tt-time-${i}`;
      b.setAttribute('aria-pressed', String(i === chosen));
      b.setAttribute('aria-label', `${time} ${s.timetableEnds(nameOf(endOf(run)))}`);
      if (at < past) b.classList.add('past');
      const mark = letter(run);
      if (mark) b.append(el('sup', '', mark));
      // One tab stop for the whole day; the arrows move along it.
      b.tabIndex = i === chosen ? 0 : -1;
      b.onclick = () => choose(at);
      b.onkeydown = (event) => {
        const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: board.length - 1 }[
          event.key
        ];
        if (to === undefined || !board[to]) return;
        event.preventDefault();
        choose(board[to].at);
        document.getElementById(`tt-time-${to}`)?.focus();
      };
      row.append(b);
    });

    details.append(summary, grid);
    if (others.length) {
      const key = el('p', 'tt-key muted');
      others.slice(0, 26).forEach((stop, i) => {
        const item = el('span');
        item.append(el('b', '', String.fromCharCode(97 + i)), ` ${s.timetableEnds(nameOf(stop))}`);
        key.append(item, ' ');
      });
      details.append(key);
    }
    const elsewhere = direction.runs.filter(
      (run) => !run.calls.slice(0, -1).some((c) => c.stop === origin),
    ).length;
    if (elsewhere) {
      details.append(el('p', 'muted', s.timetableElsewhere(elsewhere, nameOf(origin))));
    }
    return details;
  }

  // --- one run ----------------------------------------------------------------

  function runTable(
    board: { run: Run; at: number }[],
    chosen: number,
    direction: Direction,
    origin: string,
  ): HTMLElement[] {
    const { run } = board[chosen];
    const { calls } = run;
    const start = calls[0].depart ?? 0;
    const end = calls[calls.length - 1].arrive ?? start;
    const minutes = (ms: number) => Math.round(ms / MINUTE);

    const head = el('div', 'tt-run');
    const step = (to: number, id: string, label: string, glyph: string) => {
      const b = el('button', 'tt-step', glyph);
      b.type = 'button';
      b.id = id;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = !board[to];
      b.onclick = () => choose(board[to].at);
      return b;
    };
    const title = el('h3', '', `${formatClock(start)} – ${formatClock(end)}`);
    const facts = [s.timetableDuration(minutes(end - start))];
    if (run.train) facts.unshift(run.train);
    title.append(el('span', '', facts.join(' · ')));
    title.setAttribute('aria-live', 'polite');
    head.append(
      step(chosen - 1, 'tt-previous', s.timetablePrevious, '‹'),
      title,
      step(chosen + 1, 'tt-next', s.timetableNext, '›'),
    );

    const table = el('table', 'tt-stops');
    table.style.setProperty('--line', host.line.colour);
    const caption = table.createCaption();
    caption.className = 'sr-only';
    caption.textContent = `${host.line.ref} ${s.timetableTo(endsOf(direction))}`;
    const header = table.createTHead().insertRow();
    for (const [label, hint] of [
      [s.timetableTime, ''],
      ['', ''],
      [s.timetableStop, ''],
      [s.timetableLeg, s.timetableLegHint],
      [s.timetableTotal, s.timetableTotalHint],
    ]) {
      const th = el(label ? 'th' : 'td', '', label);
      if (label) th.scope = 'col';
      if (hint) th.title = hint;
      header.append(th);
    }
    const rows = table.createTBody();
    // The column of times shows departures, so the minutes are counted between
    // those and a reader can check them. Only a wait worth telling is set apart.
    let left = start;
    calls.forEach((call, i) => {
      const row = rows.insertRow();
      if (call.stop === origin) row.className = 'origin';
      const depart = call.depart ?? call.arrive ?? start;
      const wait = i ? minutes(depart - (call.arrive ?? depart)) : 0;
      const arrive = wait >= 3 ? call.arrive! : depart;
      const leg = minutes(arrive - left);
      left = depart;
      // A long leg is a tall one, up to a point: the eye finds the gap before
      // it reads the number.
      row.style.setProperty('--gap', `${Math.min(28, Math.max(0, leg - 3) * 1.6)}px`);
      const name = el('th', '', nameOf(call.stop));
      name.scope = 'row';
      if (wait >= 3) {
        name.append(el('span', 'tt-wait', s.timetableWait(formatClock(arrive), wait)));
      }
      row.append(
        el('td', 'tt-clock', formatClock(depart)),
        el('td', 'tt-rail'),
        name,
        el('td', '', i ? `+${leg}` : ''),
        el('td', '', i ? s.timetableElapsed(minutes(arrive - start)) : ''),
      );
    });
    return [head, table];
  }
}
