/**
 * The line inspector's Timetable tab: pick a day, a direction and a departure,
 * and read off that run stop by stop.
 *
 * The order on screen is the order of the questions. The stop list is the
 * answer, so it always describes one real run with clock times, not a typical
 * one: stops, waits and run times differ between the 05:49 and the 23:18.
 */

import { LiveDataError } from './live.ts';
import { noteTexts, t } from './strings.ts';
import { icon } from './icons.ts';
import {
  dbBoard,
  fetchBoardDb,
  fetchBoardLive,
  fetchRunLive,
  isNearNow,
  lateBy,
  overlayDb,
  type DbDeparture,
  type LiveDeparture,
  type LiveRun,
} from './timetable-live.ts';
import {
  addDays,
  dayStart,
  departuresFrom,
  formatClock,
  isDay,
  forgetTimetable,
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
  everywhere: () => Promise<{ name: string; at: [number, number] }[]>;
  /** The station the line was opened from, whose departures are then the ones wanted. */
  stationName?: string;
  day: string | null;
  /** Null for today, so a link shared now still means today tomorrow. */
  onDay: (day: string | null) => void;
  /** A timetable was shown: credit its source. */
  onUsed: () => void;
  /** The same for Deutsche Bahn's live data. */
  onDbLiveUsed: () => void;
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

/** How old live data may get before it is asked for again. */
const REFRESH = 60000;
/** How long Deutsche Bahn's last word stands while it cannot be asked again. */
const DB_STANDS = 5 * MINUTE;

let current: AbortController | null = null;
let live: AbortController | null = null;
let ticker = 0;

/** Drop whatever is loading: the panel has moved on and nobody will read it. */
export function stopTimetable() {
  current?.abort();
  current = null;
  live?.abort();
  live = null;
  window.clearInterval(ticker);
  ticker = 0;
}

type Departure = { run: Run; at: number };

/**
 * Which departure to show. The same train if it is on this board, seen from
 * another stop. Otherwise the departure nearest the time of day last chosen;
 * before any choice, the next one to leave. Times of day are measured from
 * the start of each one's own service day.
 */
export function pickDeparture(
  board: Departure[],
  kept: { runId: string | null; clock: number | null },
  dayStartAt: number,
  nowOfDay: number,
): number {
  const same = board.findIndex((d) => d.run.id === kept.runId);
  if (same >= 0) return same;
  const ofDay = (d: Departure) => d.at - dayStartAt;
  if (kept.clock === null) {
    const next = board.findIndex((d) => ofDay(d) >= nowOfDay);
    return next < 0 ? board.length - 1 : next;
  }
  const want = kept.clock;
  return board.reduce(
    (best, d, i) => (Math.abs(ofDay(d) - want) < Math.abs(ofDay(board[best]) - want) ? i : best),
    0,
  );
}

export function renderTimetable(root: HTMLElement, host: TimetableHost) {
  const s = t();
  const today = () => berlinDate(Date.now());
  /** Whether the day shown has trains running now: today, or before 3 am still yesterday. */
  const liveDay = () =>
    day === today() || (day === addDays(today(), -1) && Date.now() < dayStart(today()));
  let day = host.day ?? today();
  let data: DayTimetable | null = null;
  // What the reader chose, carried from one day or direction to the next: the
  // stop by key, and the departure by its time of day.
  let heading: string[] | null = null;
  let from: string | null = null;
  let clock: number | null = null;
  let runId: string | null = null;
  let listOpen: boolean | null = null;
  // Retry lies in the body, which is inert while loading: focus comes back after.
  let regainFocus = false;
  // Today's delays, kept apart from the plan and asked for again once stale.
  let boardLive: { key: string; at: number; runs: Map<string, LiveDeparture> } | null = null;
  const runLive = new Map<string, { at: number; live: LiveRun | null }>();
  // Asked for beside the rest, so that neither source holds up the other.
  let boardDb: { key: string; read: number; runs: Map<string, DbDeparture> } | null = null;
  let dbAsked: { key: string; at: number } | null = null;
  let pending: string | null = null;
  let shown: { origin: string; board: { run: Run; at: number }[]; chosen: number } | null = null;

  const picker = el('div', 'tt-days');
  const body = el('div', 'tt-body');
  // One region that lasts, so a newly picked run is read out, and a refresh is not.
  const said = el('p', 'sr-only');
  said.setAttribute('aria-live', 'polite');
  root.replaceChildren(picker, body, said);
  root.classList.add('tt');

  // --- day --------------------------------------------------------------------

  function setDay(next: string) {
    if (next === day) return;
    day = next;
    host.onDay(day === today() ? null : day);
    renderDays();
    load();
  }

  // The date field is made once: rebuilt while someone types in it, it would
  // lose their place, and every keystroke that makes a date would load one.
  const head = el('div', 'tt-days-head');
  const date = el('input', 'tt-date');
  date.type = 'date';
  date.required = true;
  date.dataset.focus = 'date';
  date.setAttribute('aria-label', s.timetableDate);
  let typing = 0;
  const commit = () => {
    window.clearTimeout(typing);
    // Typed, then closed before it settled: nobody is waiting for that day.
    if (!root.isConnected) return;
    const year = Number(date.value.slice(0, 4));
    if (isDay(date.value) && year >= 2000 && year < 2100) setDay(date.value);
    else if (document.activeElement !== date) date.value = day;
  };
  date.onchange = () => {
    window.clearTimeout(typing);
    typing = window.setTimeout(commit, 800);
  };
  date.onblur = commit;
  const step = (by: number, label: string) => {
    const button = el('button', 'tt-step');
    button.appendChild(icon(by < 0 ? 'chevron-left' : 'chevron-right'));
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.onclick = () => setDay(addDays(day, by));
    return button;
  };
  const navigation = el('div', 'tt-week-navigation');
  navigation.append(step(-7, s.timetableEarlierWeek), step(7, s.timetableLaterWeek));
  head.append(date, navigation);

  renderDays();
  load();

  function renderDays() {
    // A rebuilt strip must not drop the focus of whoever is stepping through it.
    const focused = (document.activeElement as HTMLElement | null)?.dataset.focus;
    const refocus = !!focused && picker.contains(document.activeElement);
    picker.dataset.today = today();

    if (document.activeElement !== date) date.value = day;
    head.querySelector('.text-action')?.remove();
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
    if (head.parentNode !== picker) picker.replaceChildren(head, strip);
    else picker.querySelector('.tt-week')!.replaceWith(strip);
    if (refocus) picker.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
  }

  // --- loading ----------------------------------------------------------------

  function load() {
    stopTimetable();
    boardLive = null;
    boardDb = null;
    dbAsked = null;
    runLive.clear();
    pending = null;
    shown = null;
    const controller = new AbortController();
    current = controller;
    if (liveDay()) {
      ticker = window.setInterval(() => {
        if (!root.isConnected) return stopTimetable();
        // Past midnight "today" is a new date, and the way back to it changes.
        if (picker.dataset.today !== today()) renderDays();
        // Not while another tab of the panel, or another browser tab, is in front.
        if (!document.hidden && root.getClientRects().length) ensureLive();
      }, REFRESH / 2);
    }
    const timer = window.setTimeout(() => controller.abort(), 20000);
    // The last day stays readable, dimmed, until the next one replaces it.
    body.setAttribute('aria-busy', 'true');
    body.inert = true;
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
        body.replaceChildren(el('p', 'muted', s.timetableUnavailable), retryButton());
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (current !== controller) return;
        body.removeAttribute('aria-busy');
        body.inert = false;
        if (regainFocus) body.querySelector<HTMLElement>('button, select, summary')?.focus();
        regainFocus = false;
      });
  }

  function retryButton(before?: () => void): HTMLElement {
    const retry = el('button', 'text-action', s.retry);
    retry.type = 'button';
    retry.onclick = () => {
      before?.();
      data = null;
      regainFocus = true;
      load();
    };
    return retry;
  }

  // --- the day's service ------------------------------------------------------

  const nameOf = (key: string) => data!.stops.get(key)?.name ?? '';
  const timeOfDay = (at: number) => at - data!.dayStart;

  function renderBody() {
    if (!data!.directions.length) {
      const reasons = el('details');
      reasons.append(el('summary', '', s.possibleReasons), el('p', 'muted', s.timetableEmptyHint));
      body.replaceChildren(
        el('p', '', s.timetableEmpty(host.line.ref, longDay(day))),
        retryButton(() => forgetTimetable(host.line, day)),
        reasons,
        el('p', 'muted', s.anotherDay),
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
    const sources = [s.timetableSource(data!.anchors.join(', '), liveDay())];
    if (dbHere(origin)) sources.push(s.timetableDbSource(nameOf(origin)));
    parts.push(el('p', 'tt-source muted', sources.join(' ')));
    body.replaceChildren(...parts);
    if (refocus) document.getElementById(focusedId)?.focus({ preventScroll: true });
    shown = { origin, board, chosen };
    ensureLive();
  }

  // --- live -------------------------------------------------------------------

  const boardKey = (origin: string) => `${day}|${origin}`;

  /**
   * Ask for what is stale near now: first the board, whose answer also names
   * the trip to ask about, then the run on screen. One request at a time.
   */
  function ensureLive() {
    ensureDb();
    if (!data || !shown || !liveDay() || pending) return;
    const { origin, board, chosen } = shown;
    const now = Date.now();
    const stale = (at: number) => now - at >= REFRESH;
    const key = boardKey(origin);
    if (!boardLive || boardLive.key !== key || stale(boardLive.at)) {
      if (!board.some((d) => isNearNow(d.run, now))) return;
      const stop = data.stops.get(origin)!;
      const station = host.stations.find((st) => st.id === origin);
      ask(
        key,
        (signal) =>
          fetchBoardLive(host.line, { at: stop.at, stopId: station?.stopId }, board, now, signal),
        (runs) => {
          const same =
            boardLive?.key === key &&
            JSON.stringify([...boardLive.runs]) === JSON.stringify([...runs]);
          boardLive = { key, at: now, runs };
          return !same;
        },
        () => (boardLive = { key, at: now, runs: new Map() }),
      );
      return;
    }
    const { run } = board[chosen];
    const seen = runLive.get(run.id);
    if (!isNearNow(run, now) || (seen && !stale(seen.at))) return;
    const tripId = boardLive.runs.get(run.id)?.tripId ?? run.id;
    ask(
      run.id,
      (signal) => fetchRunLive(run, tripId, signal),
      (result) => {
        const same = !!seen && JSON.stringify(seen.live) === JSON.stringify(result);
        runLive.set(run.id, { at: now, live: result });
        return !same;
      },
      () => runLive.set(run.id, { at: now, live: null }),
    );
  }

  /** Deutsche Bahn's word on the board. It answers by station, so only on this stop. */
  function ensureDb() {
    if (!data || !shown || !liveDay()) return;
    const { origin, board } = shown;
    const key = boardKey(origin);
    const now = Date.now();
    if (dbAsked?.key === key && now - dbAsked.at < REFRESH) return;
    if (!dbBoard(host.line, board, now).length) return;
    const asked = { key, at: now };
    dbAsked = asked;
    fetchBoardDb(host.line, data.stops.get(origin)!, board, data.stops, now).then(
      (runs) => {
        if (dbAsked !== asked || !root.isConnected) return;
        const before = dbHere(origin);
        // Nothing found is mostly an answer that failed, so what is known stands.
        if (runs) boardDb = { key, read: now, runs };
        const after = dbHere(origin);
        if (JSON.stringify([...(before ?? [])]) !== JSON.stringify([...(after ?? [])])) refresh();
      },
      (err: unknown) => console.error('[timetable] Deutsche Bahn failed unexpectedly:', err),
    );
  }

  const dbHere = (origin: string) =>
    boardDb?.key === boardKey(origin) && Date.now() - boardDb.read < DB_STANDS
      ? boardDb.runs
      : null;

  /** Live data is a bonus: on failure the plan stands, and it is tried again later. */
  function ask<T>(
    what: string,
    request: (signal: AbortSignal) => Promise<T>,
    keep: (result: T) => boolean,
    failed: () => void,
  ) {
    const controller = new AbortController();
    live = controller;
    pending = what;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    request(controller.signal)
      .then(
        (result) => {
          if (live !== controller) return;
          pending = null;
          if (keep(result)) refresh();
          else ensureLive();
        },
        (err: unknown) => {
          if (live !== controller) return;
          pending = null;
          const expected =
            err instanceof LiveDataError ||
            (err instanceof DOMException && err.name === 'AbortError');
          if (!expected) console.error('[timetable] live data failed unexpectedly:', err);
          failed();
          ensureLive();
        },
      )
      .finally(() => window.clearTimeout(timer));
  }

  /** Redraw with new live data, unless a menu is open: closing it would lose the reader's place. */
  function refresh() {
    const open = document.activeElement;
    if (open instanceof HTMLSelectElement && body.contains(open)) {
      if (!open.dataset.waiting) {
        open.dataset.waiting = 'true';
        open.addEventListener('blur', () => open.isConnected && renderBody(), { once: true });
      }
      ensureLive();
      return;
    }
    renderBody();
  }

  /** The run's live state, if the feed knows anything about it. */
  function liveOf(run: Run): LiveRun | null {
    const seen = runLive.get(run.id)?.live;
    return seen && (seen.realTime || seen.cancelled) ? seen : null;
  }

  // On a day running now, "now" is measured from its own start: past midnight
  // that is yesterday's. On any other day, at the same time of day as now.
  const pick = (board: Departure[]) =>
    pickDeparture(
      board,
      { runId, clock },
      data!.dayStart,
      Date.now() - (liveDay() ? data!.dayStart : dayStart(today())),
    );

  /** A departure picked by hand: that very run, even beside a coupled twin. */
  function choose(d: Departure) {
    clock = timeOfDay(d.at);
    runId = d.run.id;
    renderBody();
    const title = body.querySelector('.tt-run h3');
    said.textContent = [title?.firstChild?.textContent, title?.querySelector('span')?.textContent]
      .filter(Boolean)
      .join(', ');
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
    const span = `${formatClock(board[0].at)} – ${formatClock(board[board.length - 1].at)}`;
    const summary = el('summary', '', s.timetableDayList(board.length));
    summary.id = 'tt-list';
    // Not on `toggle`: setting `open` above fires that too.
    summary.onclick = () => {
      listOpen = !details.open;
    };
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
    const past = liveDay() ? Date.now() : 0;
    const fromDb = dbHere(origin);
    if (fromDb) host.onDbLiveUsed();
    const liveHere = overlayDb(
      boardLive?.key === boardKey(origin) ? boardLive.runs : new Map(),
      fromDb ?? new Map(),
      board,
    );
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
      const label = [`${time} ${s.timetableEnds(nameOf(endOf(run)))}`];
      if (at < past) b.classList.add('past');
      const mark = letter(run);
      if (mark) b.append(el('sup', '', mark));
      const state = liveHere.get(run.id);
      if (state?.cancelled) {
        b.classList.add('cancelled');
        label.push(s.cancelled);
      } else if (state?.realTime && state.delay >= 1) {
        b.append(el('span', 'tt-late', `+${state.delay}`));
        label.push(s.timetableLate(state.delay));
      }
      b.setAttribute('aria-label', label.join(', '));
      // One tab stop for the whole day; the arrows move along it.
      b.tabIndex = i === chosen ? 0 : -1;
      b.onclick = () => choose({ run, at });
      b.onkeydown = (event) => {
        const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: board.length - 1 }[
          event.key
        ];
        if (to === undefined || !board[to]) return;
        event.preventDefault();
        choose(board[to]);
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
    const { run, at } = board[chosen];
    const { calls } = run;
    const start = calls[0].depart ?? 0;
    const end = calls[calls.length - 1].arrive ?? start;
    const minutes = (ms: number) => Math.round(ms / MINUTE);

    const head = el('div', 'tt-run');
    const step = (to: number, id: string, label: string, glyph: string) => {
      const b = el('button', 'tt-step');
      b.appendChild(icon(glyph === '‹' ? 'chevron-left' : 'chevron-right'));
      b.type = 'button';
      b.id = id;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = !board[to];
      b.onclick = () => choose(board[to]);
      return b;
    };
    const title = el('h3', '', `${formatClock(start)} – ${formatClock(end)}`);
    const facts = [s.timetableDuration(minutes(end - start))];
    if (run.train) facts.unshift(run.train);
    const sub = el('span', '', facts.join(', '));
    const running = liveOf(run);
    const said = dbHere(origin)?.get(run.id);
    // Until the train has left here, how it runs here is what matters.
    const ahead = said && (said.cancelled || (said.expected ?? 0) >= Date.now()) ? said : null;
    if (running || ahead) {
      const off = ahead ? ahead.cancelled : running!.cancelled;
      const late = off ? 0 : ahead ? lateBy(ahead.expected, at) : runningLate(run, running!);
      const status = off
        ? ahead && !running?.cancelled
          ? s.timetableCancelledAt(nameOf(origin))
          : s.cancelled
        : late >= 1
          ? s.timetableLate(late)
          : s.timetableOnTime;
      sub.append(', ', el('b', `tt-status${off || late >= 1 ? ' late' : ''}`, status));
    }
    title.append(sub);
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
    const here = calls.findIndex((call) => call.stop === origin);
    calls.forEach((call, i) => {
      const row = rows.insertRow();
      if (call.stop === origin) row.className = 'origin';
      const depart = call.depart ?? call.arrive ?? start;
      const seen = running?.calls[i];
      const db = i === here && (said?.cancelled || said?.expected != null) ? said : null;
      const gone = db ? db.cancelled : !!running && (running.cancelled || !!seen?.cancelled);
      const expected =
        db?.expected ?? (seen ? (call.depart !== null ? seen.depart : seen.arrive) : null);
      const late = (db || running?.realTime) && !gone ? lateBy(expected, depart) : 0;
      if (gone) row.classList.add('cancelled');
      const wait = i ? minutes(depart - (call.arrive ?? depart)) : 0;
      const arrive = wait >= 3 ? call.arrive! : depart;
      const leg = minutes(arrive - left);
      left = depart;
      // A long leg is a tall one, up to a point: the eye finds the gap before
      // it reads the number.
      row.style.setProperty('--gap', `${Math.min(28, Math.max(0, leg - 3) * 1.6)}px`);
      const name = el('th');
      name.append(el('span', 'tt-name', nameOf(call.stop)));
      name.scope = 'row';
      if (gone) name.append(el('span', 'tt-wait tt-cancelled', s.cancelled));
      if (wait >= 3) {
        name.append(el('span', 'tt-wait', s.timetableWait(formatClock(arrive), wait)));
      }
      if (i === here && said) {
        const { platform, platformWas } = said;
        if (platform && !gone) {
          const moved = platformWas ? ` (${s.platformWas(platformWas)})` : '';
          name.append(
            el('span', `tt-wait${moved ? ' tt-moved' : ''}`, s.platform(platform) + moved),
          );
        }
        const notes = noteTexts(said.notes);
        if (notes.length) name.append(el('span', 'tt-wait', notes.join(' · ')));
      }
      const time = el('td', 'tt-clock', formatClock(depart));
      if (late >= 1 && expected !== null) {
        time.append(
          el('span', 'sr-only', `, ${s.timetableExpected} `),
          el('span', 'tt-live', formatClock(expected)),
        );
      }
      row.append(
        time,
        el('td', 'tt-rail'),
        name,
        el('td', '', i ? `+${leg}` : ''),
        el('td', '', i ? s.timetableElapsed(minutes(arrive - start)) : ''),
      );
    });
    const theirs = running?.calls[here];
    const differ =
      said &&
      running &&
      (said.cancelled !== (running.cancelled || !!theirs?.cancelled) ||
        (said.expected !== null &&
          theirs?.depart != null &&
          Math.abs(said.expected - theirs.depart) >= 2 * MINUTE));
    if (differ) return [head, el('p', 'tt-differ', s.timetableDiffer(nameOf(origin))), table];
    return [head, table];
  }

  /**
   * How late the run is where it is: at the next stop it has not left, or,
   * once it is in, at the end.
   */
  function runningLate(run: Run, running: LiveRun): number {
    const at = Date.now();
    const last = run.calls.length - 1;
    const expectedAt = (i: number) => {
      const seen = running.calls[i];
      return seen && !seen.cancelled
        ? i < last
          ? (seen.depart ?? seen.arrive)
          : seen.arrive
        : null;
    };
    const plannedAt = (i: number) =>
      i < last ? (run.calls[i].depart ?? run.calls[i].arrive) : run.calls[i].arrive;
    const known = run.calls.map((_, i) => i).filter((i) => expectedAt(i) !== null);
    if (!known.length) return 0;
    const next = known.find((i) => expectedAt(i)! >= at) ?? known[known.length - 1];
    return lateBy(expectedAt(next), plannedAt(next));
  }
}
