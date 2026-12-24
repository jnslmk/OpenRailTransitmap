"""Step 8. The report's charts, as SVG, from the results of the earlier steps.

Usage: charts.py   -> docs/research/delay-propagation/*.svg
"""

import json
from datetime import date
from html import escape
from pathlib import Path

from common import CACHE
from operators import NAMES

OUT = Path(__file__).resolve().parents[2] / "docs" / "research" / "delay-propagation"
INK, SOFT, GRID, PAPER = "#191919", "#666666", "#e6e6e6", "#ffffff"
# One colour per thing, the same in every chart.
COLOURS = {"Regional": "#257de0", "S-Bahn": "#f47230", "Long-distance": "#00b894",
           "This model": "#257de0", "DB's forecast": "#f47230", "Delay a few stops back": "#00b894",
           "September": "#257de0", "November": "#f47230", "Were late": "#191919", "Said": "#257de0", "Without last weeks": "#f47230"}
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
LOSS, GAIN = "#f47230", "#257de0"
CATS = {"regional": "Regional", "sbahn": "S-Bahn", "long": "Long-distance"}
W, H, LEFT, RIGHT, TOP, BOTTOM = 720, 400, 56, 176, 76, 58


def chart(name: str, title: str, note: str, x_title: str, series: dict[str, list[tuple[float, float, str]]],
          xs: list[tuple[float, str]], ys: list[tuple[float, str]], points: dict[str, tuple[float, float, str]] | None = None,
          diagonal: bool = False) -> None:
    """Lines named at their ends. `points` are single marks, named to their left."""
    x0, x1, y0, y1 = xs[0][0], xs[-1][0], ys[0][0], ys[-1][0]
    px = lambda x: LEFT + (x - x0) / (x1 - x0) * (W - LEFT - RIGHT)
    py = lambda y: H - BOTTOM - (y - y0) / (y1 - y0) * (H - TOP - BOTTOM)
    text = lambda x, y, s, fill=SOFT, size=12, anchor="start", weight=400: (
        f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" text-anchor="{anchor}" font-weight="{weight}">{escape(s)}</text>')
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" role="img" aria-label="{escape(title)}" '
           'font-family="system-ui, -apple-system, Segoe UI, sans-serif">',
           f'<rect width="{W}" height="{H}" fill="{PAPER}"/>', text(16, 26, title, INK, 16, weight=600), text(16, 46, note)]
    for y, label in ys:
        out.append(f'<line x1="{LEFT}" x2="{W - RIGHT}" y1="{py(y):.1f}" y2="{py(y):.1f}" stroke="{GRID}"/>')
        out.append(text(LEFT - 8, py(y) + 4, label, anchor="end"))
    for x, label in xs:
        out.append(text(px(x), H - BOTTOM + 20, label, anchor="middle"))
    out.append(text((LEFT + W - RIGHT) / 2, H - 14, x_title, anchor="middle"))
    if diagonal:
        out.append(f'<line x1="{px(x0):.1f}" y1="{py(y0):.1f}" x2="{px(x1):.1f}" y2="{py(y1):.1f}" stroke="{SOFT}" stroke-dasharray="3 4"/>')
    ends = []
    for label, line in series.items():
        colour = COLOURS[label]
        path = " ".join(f"{px(x):.1f},{py(y):.1f}" for x, y, _ in line)
        out.append(f'<polyline points="{path}" fill="none" stroke="{colour}" stroke-width="2" stroke-linejoin="round"/>')
        for x, y, tip in line:
            out.append(f'<circle cx="{px(x):.1f}" cy="{py(y):.1f}" r="4" fill="{colour}" stroke="{PAPER}" stroke-width="2"><title>{escape(tip)}</title></circle>')
        right = max(line, key=lambda p: p[0])
        ends.append([py(right[1]) + 4, px(right[0]) + 12, label])
    ends.sort()
    for a, b in zip(ends, ends[1:]):
        b[0] = max(b[0], a[0] + 16)
    out += [text(x, y, label, INK, 13, weight=500) for y, x, label in ends]
    for label, (x, y, tip) in (points or {}).items():
        out.append(f'<circle cx="{px(x):.1f}" cy="{py(y):.1f}" r="6" fill="{COLOURS[label]}" stroke="{PAPER}" stroke-width="2"><title>{escape(tip)}</title></circle>')
        out.append(text(px(x) - 11, py(y) + 4, label, INK, 13, anchor="end", weight=500))
    out.append("</svg>\n")
    (OUT / f"{name}.svg").write_text("\n".join(out))


def bars(name: str, title: str, note: str, rows: list[tuple[str, float, str]], usual: tuple[float, str] | None = None) -> None:
    """One bar per name, and maybe a line for the usual value."""
    left, step, top = 250, 24, 84
    height = top + step * len(rows) + 30
    px = lambda v: left + v * (W - left - 70)
    text = lambda x, y, s, fill=SOFT, size=12, anchor="start", weight=400: (
        f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" text-anchor="{anchor}" font-weight="{weight}">{escape(s)}</text>')
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {height}" role="img" aria-label="{escape(title)}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">',
           f'<rect width="{W}" height="{height}" fill="{PAPER}"/>', text(16, 26, title, INK, 16, weight=600), text(16, 46, note)]
    for i, (label, value, tip) in enumerate(rows):
        y = top + i * step
        out.append(text(left - 10, y + 13, label, INK, 13, "end"))
        out.append(f'<rect x="{left}" y="{y}" width="{px(value) - left:.1f}" height="16" rx="2" fill="{COLOURS["Regional"]}"><title>{escape(tip)}</title></rect>')
        out.append(text(W - 24, y + 13, f"{value:.0%}", INK, 13, "end"))
    if usual:
        out.append(f'<line x1="{px(usual[0]):.1f}" x2="{px(usual[0]):.1f}" y1="{top - 6}" y2="{top + step * len(rows)}" stroke="{INK}" stroke-dasharray="3 4"/>')
        out.append(text(px(usual[0]), top + step * len(rows) + 16, usual[1], anchor="middle"))
    out.append("</svg>\n")
    (OUT / f"{name}.svg").write_text("\n".join(out))


def signed(name: str, title: str, note: str, rows: list[tuple[str, float, str]]) -> None:
    """One bar per name, to the right of zero or to the left of it."""
    left, step, top = 290, 24, 72
    height = top + step * len(rows) + 16
    low, high = min(0, *(v for _, v, _ in rows)), max(v for _, v, _ in rows)
    px = lambda v: left + 40 + (v - low) / (high - low) * (W - left - 90)
    text = lambda x, y, s, fill=SOFT, size=12, anchor="start", weight=400: (
        f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" text-anchor="{anchor}" font-weight="{weight}">{escape(s)}</text>')
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {height}" role="img" aria-label="{escape(title)}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">',
           f'<rect width="{W}" height="{height}" fill="{PAPER}"/>', text(16, 26, title, INK, 16, weight=600), text(16, 46, note)]
    for i, (label, value, tip) in enumerate(rows):
        y, a, b = top + i * step, px(min(value, 0)), px(max(value, 0))
        out.append(text(left - 10, y + 13, label, INK, 13, "end"))
        out.append(f'<rect x="{a:.1f}" y="{y}" width="{max(b - a, 1):.1f}" height="16" rx="2" fill="{LOSS if value > 0 else GAIN}"><title>{escape(tip)}</title></rect>')
        out.append(text(b + 6 if value > 0 else a - 6, y + 13, f"{value:+.1f}", INK, 12, "start" if value > 0 else "end"))
    out.append(f'<line x1="{px(0):.1f}" x2="{px(0):.1f}" y1="{top - 6}" y2="{top + step * len(rows)}" stroke="{SOFT}"/>')
    out.append("</svg>\n")
    (OUT / f"{name}.svg").write_text("\n".join(out))


def percent(step: int = 20, top: int = 100) -> list[tuple[float, str]]:
    return [(v / 100, f"{v}%") for v in range(0, top + 1, step)]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    load = lambda n: json.loads((CACHE / "results" / f"{n}.json").read_text())
    seen, net = load("describe"), load("network")
    autumn = net["Sep-Nov"]

    bands = {0: (0, "0-1"), 2: (1, "2-4"), 5: (2, "5-9"), 10: (3, "10-19"), 20: (4, "20+")}
    chart("carry-over", "A late train is still late half an hour later",
          "Share of trains 5+ min late, by how late they were about 30 min earlier", "Delay about 30 min earlier (min)",
          {label: [(bands[r["band"]][0], r["late5"], f"{label}, {bands[r['band']][1]} min late before: {r['late5']:.0%} of {r['n']:,}")
                   for r in seen["carry"] if r["cat"] == cat and r["ahead"] == 30] for cat, label in CATS.items()},
          list(bands.values()), percent())

    chart("turnaround", "A late arrival at the end of the line delays the return trip",
          "Share of return trips leaving 5+ min late, by when the incoming train arrived",
          "Arrival of the incoming train, minutes before (-) or after (+) the planned departure",
          {CATS[cat]: [(r["over"], r["late5"], f"{CATS[cat]}, {r['over']:+d} min: {r['late5']:.0%} of {r['n']:,}")
                       for r in seen["turn_excess"] if r["cat"] == cat and -20 <= r["over"] <= 20 and r["n"] >= 200] for cat in ("regional", "sbahn")},
          [(v, f"{v:+d}" if v else "0") for v in range(-20, 21, 5)], percent())

    leads = [(0, "5-14"), (15, "15-29"), (30, "30-44"), (45, "45-60")]
    chart("error-by-lead", "DB's forecast misses by more the further ahead you look",
          "Average miss in minutes, regional and S-Bahn, Sep-Nov 2026", "Minutes before the planned departure",
          {label: [(at, autumn["lead"][str(at)][key], f"{label}, {name} min ahead: {autumn['lead'][str(at)][key]:.2f} min") for at, name in leads]
           for label, key in (("DB's forecast", "DB's forecast"), ("This model", "network"))},
          leads, [(v, str(v)) for v in range(5)])

    db = autumn["DB warns"]
    chart("warnings", "Catching more late trains costs reliability",
          "Warnings of 5+ min late, 5-60 min ahead, Sep-Nov 2026. Vertical: share that came true",
          "Share of all late trains that were warned about",
          {"This model": [(r["caught"], r["right"], f"From {r['tau']:.0%}: {r['right']:.0%} right, {r['caught']:.0%} caught") for r in reversed(autumn["all warnings"])]},
          percent(20, 80), [(v / 100, f"{v}%") for v in range(50, 101, 10)],
          {"DB's forecast": (db["caught"], db["right"], f"{db['right']:.0%} right, {db['caught']:.0%} caught")})

    shown = (("table", "Lookup table"), ("formulas", "Formulas"), ("corrected", "Formulas, corrected"), ("boosted trees", "Boosted trees"), ("network", "Neural network"))
    # The first version of the model, whose code is gone: "The first version" in the report.
    gone = {"2026-09": {"formulas": 0.7420, "corrected": 0.7788}, "2026-10": {"formulas": 0.7722, "corrected": 0.8110}, "2026-11": {"formulas": 0.7368, "corrected": 0.8030}}
    months = sorted(p.stem[6:] for p in (CACHE / "results").glob("kinds-*.json"))
    tried = [load(f"kinds-{m}") for m in months]
    right = {k: [gone[m][k] if k in gone[m] else t[k]["right at 3%"] for t, m in zip(tried, months)] for k, _ in shown}
    bars("kinds", "Which kind of model warns best?",
         "Share of warnings that came true when each catches 3% of the late trains DB misses. Sep-Nov 2026",
         [(label, sum(right[k]) / len(right[k]), f"{label}: " + ", ".join(f"{v:.0%} in {m}" for v, m in zip(right[k], months))) for k, label in shown])

    spans = ("1 month", "3 months", "6 months", "9 months", "12 months")
    past = {m: load(f"past-{m}") for m in ("2026-09", "2026-11")}
    chart("past", "More past helps, but less and less",
          "Loss on the month after, in percent above the best for that month (lower is better)", "Months of past the network was trained on",
          {label: [(int(k.split()[0]), past[m][k]["loss"] / min(r["loss"] for r in past[m].values()) - 1, f"{label}, {k}: {past[m][k]['loss']:.4f}")
                   for k in spans if past[m][k]["examples"]] for m, label in (("2026-09", "September"), ("2026-11", "November"))},
          [(v, str(v)) for v in (1, 3, 6, 9, 12)], [(v / 100, f"{v}%") for v in range(6)])

    weeks = [r for r in net["one line"]["weeks"] if r["n"] >= 45 and r["week"] >= "2026-05"]
    at = lambda day: (date.fromisoformat(day) - date.fromisoformat(weeks[0]["week"])).days / 7
    short = lambda day: f"{int(day[8:])} {MONTHS[int(day[5:7]) - 1]}"
    firsts = [f"2026-{m:02d}-01" for m in range(5, 12)]
    chart("one-line", "A line breaks down, and the model follows part of the way",
          "RB82 Steinach - Rothenburg ob der Tauber: share 5+ min late by week, and the average chance the model gave", "2026",
          {label: [(at(r["week"]), r[k], f"{label}, week from {short(r['week'])}: {r[k]:.0%} of {r['n']:,}") for r in weeks if at(r["week"]) < 26]
           for k, label in (("late", "Were late"), ("with", "Said"), ("without", "Without last weeks"))},
          [(at(d), short(d)[2:]) for d in firsts], percent(20, 60))

    chart("hours", "The evening rush is the latest part of the day",
          "Share of departures 5+ min late, by planned hour. Weekdays, Nov 2025 - Nov 2026", "Hour of the planned departure",
          {label: [(r["hour"], r["late5"], f"{label}, {r['hour']}:00: {r['late5']:.0%} of {r['n']:,}") for r in seen["hours"] if r["cat"] == cat and not r["weekend"] and r["hour"] >= 4] for cat, label in CATS.items()},
          [(v, f"{v}:00") for v in range(4, 24, 3)] + [(23.001, "")], percent(20, 80))

    calendar = {r["month"]: i for i, r in enumerate(r for r in seen["months"] if r["cat"] == "regional")}
    short = lambda m: MONTHS[int(m[5:]) - 1]
    chart("months", "November is the latest month, spring the most punctual",
          "Late departures against the yearly average of the same lines and hours (1 = average)", "November 2025 to November 2026",
          {CATS[cat]: [(calendar[r["month"]], r["against_usual"], f"{CATS[cat]}, {short(r['month'])} {r['month'][:4]}: {r['against_usual']:.2f} times the usual share, {r['late5']:.0%} late") for r in seen["months"] if r["cat"] == cat] for cat in ("regional", "sbahn")},
          [(i, short(m)) for m, i in calendar.items()], [(v / 10, f"{v / 10:.1f}") for v in range(8, 14)])

    line = {(r["from"], r["to"]): r for r in load("connections")["rb47"]}
    stops = ["Braunschweig Hbf", "Braunschweig-Gliesmarode", "Meine", "Rötgesbüttel", "Gifhorn", "Gifhorn-Stadt", "Triangel", "Wahrenholz",
             "Schönewörde", "Vorhop", "Knesebeck", "Wittingen", "Bad Bodenteich", "Wieren", "Stederdorf (Kr Uelzen)", "Uelzen"]
    signed("rb47", "RB47 to Uelzen loses most of its time in one place",
           "Average minutes of delay added (right) or made up (left) between one stop and the next, Nov 2025 - Nov 2026",
           [(f"{a} - {b}".replace(" (Kr Uelzen)", "").replace("Braunschweig-Gl", "Gl"), line[a, b]["change"], f"{a} to {b}: {line[a, b]['change']:+.1f} min, {line[a, b]['n']:,} trains") for a, b in zip(stops, stops[1:])])

    summer = {r["operator"]: r for r in seen["forecast"] if r["season"] == "summer"}
    known = sorted(((NAMES[o], r["hoped_late"] / r["hoped"], f"{NAMES[o]}: {r['hoped_late'] / r['hoped']:.0%} of {r['hoped']:,.0f}")
                    for o, r in summer.items() if o in NAMES and r["hoped"] >= 900), key=lambda r: -r[1])
    everyone = [sum(r[k] for r in summer.values()) for k in ("hoped_late", "hoped")]
    bars("operators", "DB expects the train to catch up. Does it?",
         "Trains 5+ min late that DB forecast under 5 min further on: share that stayed 5+ late. Jul-Aug 2026",
         known, (everyone[0] / everyone[1], f"all {everyone[0] / everyone[1]:.0%}"))

    chart("calibration", "When the model says 70%, about 70% are late",
          "Predicted chance against what happened, Sep-Nov 2026", "Predicted chance of being 5+ min late",
          {"This model": [(r["said"], r["was"], f"Said {r['said']:.0%}, was {r['was']:.0%} of {r['n']:,}") for r in autumn["calibration"]]},
          percent(), percent(), diagonal=True)
    print("\n".join(sorted(p.name for p in OUT.glob("*.svg"))))


if __name__ == "__main__":
    main()
