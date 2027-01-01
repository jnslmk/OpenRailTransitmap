# How delays spread, and which trains will be late

Research date 2026-12-24. Data: all German stations in DB's timetable feed, November 2025 to 23 December 2026.

## In short

- **Delays carry over strongly.** A regional train 5–9 minutes late is still at least 5 late half an hour on in 60% of cases, and in 94% when it was 10–19 late. At the end of the line, a train that arrives 3 or more minutes after its return trip should have left makes that trip late about 9 times in 10.
- **DB's forecast already knows much of this.** When it shows 5 or more minutes, it is right 90% of the time. But it catches only 32% of the trains that end up that late, and on average it is too low.
- **A small neural network does better, and is honest about its chances.** On months it had never seen, its expected delay misses by 2.03 minutes on average against DB's 2.41. From an 80% chance, 84% of its warnings beyond DB's came true.
- **It learns from the last twelve months, and old days count for less.** On top, the last weeks have a say of their own for every operator and line. So a line that gets worse because of construction is followed, though not at once and not all the way.
- **It can keep itself up to date.** A workflow trains it again twice a week, tests it on the newest week, and publishes it only if it holds up.
- **Connections differ, more by place than by operator.** Of what lastingly sets connections apart, about a fifth goes with the operator, a sixth with the line, and two thirds with the pair of stops. Delay is made and lost at fixed places: on RB47 towards Uelzen, 4 minutes on average at Rötgesbüttel.
- **The evening rush and November are the worst times**, early mornings, Sundays and spring the best.
- **Warnings are rare.** They catch about 1 in 30 of the late trains DB misses. The feature is "when we warn you, it is usually right".
- **It does not cover long-distance trains.** DB's own forecast is better there.

**Recommendation:** a first "likely late" release for all regional and S-Bahn trains, from an 80% chance. About 1 in 6 of the extra warnings will be a false alarm. Details are under [Recommendation](#recommendation).

## What was asked, and how it was read

The request was for "prediction models per connection". This takes a connection to be **a line, its direction and a pair of stops, plus the turnaround at each end of the line**. The question for each is: given how late the train is now, how late will it be at a stop 5 to 60 minutes from now?

A separate model for each connection would have too few trains to learn from. The result is one model for all, which knows each line's and stop's own history and has learned a few numbers of its own for every operator, line and hour of the week.

"Connection" could also mean changing trains. That was not modelled, but [How the app uses it](#how-the-app-uses-it) says how these predictions would improve the chance of catching a transfer.

"Late" means **at least 5 minutes** throughout.

## How delays spread

| Type | Departures counted | 5+ min late | Average delay |
| --- | ---: | ---: | ---: |
| Long-distance | 3.0 million | 49% | 11.1 min |
| Regional | 87.9 million | 22% | 3.6 min |
| S-Bahn | 79.7 million | 16% | 2.6 min |

### Along the line

![Share of trains 5 or more minutes late, by how late they were about 30 minutes earlier](delay-propagation/carry-over.svg)

Late trains do not catch up on average: half an hour later they have the same delay, give or take a minute. The uncertain group is 5–9 minutes late, and there the line matters. Half an hour on, the share still late runs from 36% to 76% between the lowest and highest tenth of regional lines, and from 39% to 82% for the S-Bahn.

- Lines that recover: RB63 of operator `8006D2` (13% still late), RB33 of `E0` (15%), RB64 of `O0` (20%).
- Lines that don't: RB31 of `TDRR` (97%), RB66 of `800520` (93%), S2 of `800643` (88%).

### At the end of the line

![Share of return trips that leave 5 or more minutes late, by when the incoming train arrived](delay-propagation/turnaround.svg)

What counts is not how late the incoming train is but whether it arrives before its return trip should leave. With 11–15 minutes planned at the terminus, a train 10–14 late makes 51% of return trips late, and one 15–19 late makes 94% late. With 16–30 minutes planned, the same delays give 14% and 36%.

Termini differ a lot. Among the 1,671 pairs of line and terminus with at least 40 close calls (the train arrived between 1 minute before and 20 after the planned departure), the middle one passes the delay on in 76% of cases, and the lowest tenth in 36% or less.

- **Passes nearly every delay on:** Magdeburg RE1, München Hbf RE1, Jüterbog RE4, Eberswalde RB24, Frankfurt RB51, RE50 and RB37.
- **Absorbs most:** Wedel S1 (13%), Berlin-Schöneweide S9 (9%), Wuppertal-Vohwinkel S9 (7%). At Wedel and Vohwinkel the return trip usually left before the "incoming" train arrived, so another train ran it.

### Do operators differ?

Yes, clearly. Half of the difference between lines in how often they are late goes with who runs them, and about a third of the difference in how well late trains catch up. The rest is the line itself: its route, its single track, its slack.

| Operator | 5+ min late | Of trains 5–9 late, still late 30 min on | Late trains DB's forecast catches, Jul–Aug |
| --- | ---: | ---: | ---: |
| S-Bahn Berlin | 5% | 62% | 16% |
| nordbahn | 10% | 48% | 18% |
| S-Bahn Hamburg | 14% | 74% | 10% |
| vlexx (RB) | 18% | 60% | 24% |
| SWEG | 19% | 43% | 26% |
| erixx | 21% | 67% | 27% |
| S-Bahn Stuttgart | 23% | 75% | 31% |
| S-Bahn Hannover (Transdev) | 24% | 69% | 29% |
| S-Bahn München | 26% | 62% | 31% |
| NordWestBahn | 28% | 68% | 32% |
| eurobahn (RB) | 30% | 65% | 29% |
| metronom | 33% | 65% | 32% |
| WestfalenBahn | 34% | 59% | 36% |
| trans regio | 42% | 65% | 45% |
| National Express (RE) | 48% | 69% | 56% |
| All regional / all S-Bahn | 22% / 16% | 60% / 65% | 32% together |

It is not chance. Across the 33 largest operators, summer predicts autumn well: the correlation is 0.85 for how often they are late and 0.88 for how much DB's forecast catches.

The most useful difference is **how far to believe DB when it expects a late train to catch up**. At S-Bahn Hamburg those trains stay late in 3 of 4 cases, at S-Bahn München in 1 of 3.

![Share of late trains that stayed late although DB expected them to catch up, by operator](delay-propagation/operators.svg)

**erixx is not the problem, RB47 is.** erixx is late in 21% of departures, about the average for regional trains (22%). Its lines are far apart: RB32 3%, RB42 8%, RB43 9%, RE10 19% and RB47 35%. metronom, in the same region, is late more often (33%). What does set erixx apart is DB's forecast: from July to December it caught 24% of late erixx trains, against 34% of all late regional trains. When it did warn, it was right 98% of the time.

This compares lines as they are. An operator with one hard line looks worse than one with an easy network, so the table does not say who does the better job. Codes are matched to names through the lines they run, since DB publishes no list.

### Where on a line do delays arise?

Operators and lines are the smaller part. Take trains 5–9 minutes late and ask which connections still have them late half an hour on. Some of the differences are chance, so only those that show up in both halves of the year count here:

| What the lasting differences go with | Regional | S-Bahn |
| --- | ---: | ---: |
| Operator | 20% | 17% |
| Line, within the operator | 14% | 20% |
| **Pair of stops, within the line** | **66%** | **63%** |

Delay is gained and lost at fixed places. Between one stop and the next, late trains usually change by less than a minute. But at the extremes the change is large, and it lasts: across 14,680 sections, the first half of the year agrees with the second at a correlation of 0.88.

| Trains 5–9 min late, from one stop to the next | Average change | Trains |
| --- | ---: | ---: |
| RE19 Oberhausen-Sterkrade – Duisburg (VIAS) | +8.7 min | 446 |
| RE25 Cham – Schwandorf | +6.5 | 693 |
| **RB47 Meine – Rötgesbüttel** (erixx) | **+6.5** | 547 |
| RE6 Stuttgart – Nürtingen | +5.3 | 269 |
| RE4 Hagen – Dortmund (National Express) | +4.9 | 308 |
| RS2 Bremen-Hemelingen – Bremen Hbf (NordWestBahn) | −5.0 | 1,222 |
| RE5 Grimmen – Rakow | −5.0 | 1,902 |
| RE1 Neustadt – Kaiserslautern | −5.3 | 736 |
| RB51 Epe – Gronau | −5.6 | 668 |
| RE57 Hoppecke – Brilon Wald | −6.3 | 403 |

Where a train makes up 5 minutes between two neighbouring stops, the timetable has that much slack there. A delay before such a place means little, and one after it means a lot.

### RB47, where the question came from

![Minutes of delay added or made up between each stop and the next on RB47 towards Uelzen](delay-propagation/rb47.svg)

**RB47 towards Uelzen loses most of its time at Rötgesbüttel**: 4.0 minutes on average over 6,218 trains, in both halves of the year (3.5 and 4.4). It is the wait at the station, not the run there. A third of the trains that leave Meine less than 5 late leave Rötgesbüttel 5 or more late. A wait for the oncoming train on the single track would explain it, but this data cannot show that. The line makes time up between Wittingen and Bad Bodenteich, 1.9 minutes on average and 3.5 when 5–9 late, and loses 2.1 again on the next section, to Wieren. Towards Braunschweig the losses are spread out: 1.4 minutes to Wahrenholz, 1.3 to Stederdorf and 1.0 to Gifhorn-Stadt.

The earlier look at RB47 holds up on a year of data. A train 5–9 minutes late at Knesebeck is 5 or more late at Gifhorn half an hour later in 95% of cases (976 trains), against 14% if it was on time. Close calls at the terminus pass on in 87% of cases at Uelzen (15 minutes planned, 338 cases) and 75% at Braunschweig (28 minutes, 163 cases).

One finding does not carry over to the app's main source. The earlier look found late incoming trains whose return trip still showed on time, but in the gtfs.de feed. DB's own feed, which the app now uses first for German trains, mostly does pass this on: where the incoming train will arrive 3–20 minutes too late, only 15–35% of return trips still show on time. The clear exception is the S-Bahn Hamburg, where 80% did, and 72% of its return trips in this position then left 5 or more late.

### Time of day and day of the week

![Share of departures 5 or more minutes late by hour, on weekdays](delay-propagation/hours.svg)

- **Regional trains and the S-Bahn have two peaks**, a small one at 8 and a larger one at 17–18, when 29% and 26% are late. At 4 it is 10% and 6%.
- **Long-distance trains get later all day**, from 28% at 6 to 65% at 23.
- **Late trains recover worst in the evening rush.** An S-Bahn 5–9 minutes late is still late half an hour on in 72% of cases at 17, and in 49% at 4. For regional trains it is 64% and 59%.
- **Weekends are better.** At 8, 12% of regional trains and 7% of the S-Bahn are late, against 25% and 21% on weekdays. By the evening most of that lead is gone for regional trains.

The model keeps up with this, since it learns every hour of the week by itself. On weekdays from 15 to 19 it expected 25% of trains to be late, and 26% were. At weekends in those hours it was 16% and 17%.

### Time of year

![Late departures by month against the yearly average of the same lines and hours](delay-propagation/months.svg)

Comparing the same lines at the same hours, **November is the worst month**, a sixth to a quarter above average, and February to April the best, 5–15% below. Delays also last longer then: 64% of regional trains 5–9 late were still late half an hour on in November, against 57% from February to April.

November looks like a real season, since 2025 and 2026 came out almost the same: 26.1% and 26.2% late for regional trains, 20.1% and 20.3% for the S-Bahn. For the other months there is one year only, so a bad January could be the season or that January's weather and works.

**A correction for the month was tested and does not help.** Before it, each month is already within 10% of what the model expects, because its inputs (how late trains are right now, at this station and on this line) carry the season. Adding what last November and December were off by did not improve this November and December.

## Can the "changed time" be trusted?

DB's feed has no "actual time". It has a changed time, which is a forecast before the train runs and usually the real time afterwards. This was checked before anything was counted.

- A time counts as an outcome here only if it was still in the feed at least 2 minutes after it had passed. That holds for 95.9% of 168 million departures.
- 2.7% never got a changed time. They are **unknown, not on time**, and are left out.
- The ready-made monthly files of the archive cannot be used for this. They fill missing changes with the planned time, which turns "unknown" into "on time".
- Where a time was never confirmed, the last value in the feed equals DB's forecast 97% of the time. Counting those would have scored DB's forecast against itself.
- Leaving them out has its own trap. DB drops a stop from its feed about 6.5 to 7.5 hours after the train has passed, so when two fetches are further apart, many trains have gone. Those still there tend to be the later ones. To see how much that matters, the gaps of November were imposed on complete weeks in spring, where 17.5% of trains were late: counting every confirmed train would have made it 23.3%. So results use only fetches where at least 95% of the trains were confirmed, which kept it at 17.5% in that test. A limit of 80% would add only 1% more data in September and 8% in November.

## Is something wrong with the data source?

The [archive research](delay-archive-comparison.md) measures piebro outcome coverage and compares the frozen model with DB forecasts on later dates.

**Yes, since the end of August. It is the collecting, not DB's data, and it was repaired on 22 December.** What was collected is sound, but part of the autumn is missing for good.

The archive asks DB for all stations four times a day, every 6 hours. That only just fits: DB forgets a passed stop after about 6.5 hours. A late fetch therefore loses the outcomes of the trains in between. The fetches are started by GitHub's scheduler, which began to run them hours late from 26 August and to skip some from late September:

| 2026 | Jan–Jun | Jul | Aug | Sep | Oct | Nov | Dec, to the 23rd |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Share of the time covered | 98–99% | 84% | 94% | 88% | 80% | 63% | 54% |

"Covered" is the time within 6.5 hours before a fetch. July is a separate fault of the archive, which overwrote 16 fetches.

- **The maintainer knows.** [The archive's README](https://github.com/piebro/deutsche-bahn-data#missing-data) and [issue 20](https://github.com/piebro/deutsche-bahn-data/issues/20) describe it. Since 22 December a second scheduler outside GitHub starts the fetches too, and no gap has been over 6 hours. That is only two days of evidence.
- **It does not bend the results.** Hours with gaps are left out as described above, the number of failed requests stayed below 1%, and the stations stayed the same. What it costs is examples: usable fetches fell from about 120 a month to 67 in October and 36 in November.
- **It does make the model lean on older days.** Trained for December, 38% of its examples are more than 180 days old. Giving every day the same weight, instead of every train, brings that down to 31%. It was tested on October, November and December and changed the loss by less than 0.1%, so it was left out.
- **6 to 10 in the morning was never covered well.** Even on time, the fetches fall around 4, 10, 16 and 22 o'clock German time in winter, an hour later in summer. The repair does not change that.

**What to do:** keep this source, and watch it. The refresh works out the covered share on every run, writes it into its log and warns below 90%. If it stays below that for more than two weeks, collecting the data ourselves is the way out. One round takes about 5,500 requests, so it would need a machine that keeps time, not GitHub's scheduler, and a look at DB's terms first. The other public archive, [Bahn-Vorhersage](https://bahnvorhersage.de), publishes a year at a time, too late for this.

## The model

It is a **small neural network**: about 37,000 numbers, 257 kB in the repository and 91 kB on the wire. It gives the chance of being 5 or more minutes late and the delay to expect. It takes

- **what the station feeds say now:** DB's forecast, the delay where the train was last seen, how far the incoming train eats into the turnaround, and the delays of trains that just left the same station;
- **what usually happens:** how often this line is late, and at this stop;
- **who and when:** a few learned numbers for every operator, every line and every hour of the week. This is where it knows that S-Bahn Hamburg does not catch up and that RB47 loses time.

On top of it come **four numbers per operator and line from the last weeks**, described under [When a line changes](#when-a-line-changes-construction-timetables-operators).

The same input always gives the same answer. Nothing is random once the model is trained, and it needs no library or server: `src/likely-late.ts` is under 300 lines, most of them comments and types.

It does not cover long-distance trains, where [the first version](#the-first-version) was worse than DB's forecast.

### Which kind of model?

Five kinds were trained on the same 4 million moments and tested on the same later months. To compare them fairly, each may give as many warnings as it needs to catch 3% of the late trains DB misses:

![Share of warnings that came true, by kind of model](delay-propagation/kinds.svg)

| Kind | Sep | Oct | Nov | Size | |
| --- | ---: | ---: | ---: | ---: | --- |
| Lookup table: what DB shows, the train's delay, how far ahead, times a factor per line | 72% | 72% | 69% | tiny | A fixed rule |
| Formulas: nine small regressions | 74% | 77% | 74% | tiny | Traditional fitting |
| Formulas, corrected by operator, hour, line and stop | 78% | 81% | 80% | 503 kB | [The first version](#the-first-version) of this model |
| Boosted trees | 80% | 85% | 82% | 2.8 MB | Machine learning |
| **Small neural network** | **82%** | **86%** | **84%** | **257 kB** | Machine learning, the one used |

**A fixed rule is not enough, and a big model is not needed.** The formulas treat every effect as a straight line that adds up. The trees and the network also find what only holds in combination, such as a delay that lasts on one line at rush hour. The network does it in a tenth of the size of the trees, which matters for something a phone has to load.

**This corrects an earlier version of this report.** It said that a much larger model (boosted trees) scored no better than the formulas. That test was unfair: the trees had too few examples and were not told which line a train was on. With both, they are clearly better, and so is the network.

### How much of the past?

![Loss by how many months the network was trained on](delay-propagation/past.svg)

**Twelve months, with old days counting for less.** One month is clearly worst, three months are nearly there, and every step up to twelve helped a little. On top of that, letting a day count half after 60, 120 or 240 days did equally well within a tenth of a percent. The model uses 120.

**Would 24 months be better?** That cannot be tested yet: all stations have only been collected since November 2025. It is unlikely to help much. With days counting half after 120 days, the second year would make up only about 11% of the whole, and the gains were already small between nine months and twelve. What a second year could add is a second look at each season. It can be tried in November 2027 by changing a few numbers.

### Test

The test repeats what the workflow does. For each month the network is trained only on the days before it, and its numbers for the last weeks are renewed every seven days, from the days before. Settings were chosen on June and August.

| Used for | Period |
| --- | --- |
| Choosing settings | June and August 2026 |
| **Test** | September – November 2026: 3,067,585 predictions on 84 days |
| **Test on the new timetable** | 14–23 December 2026: 339,416 predictions on 9 days |

![Average miss in minutes against how far ahead the prediction looks](delay-propagation/error-by-lead.svg)

| Average miss | DB's forecast | This model |
| --- | ---: | ---: |
| All, Sep–Nov | 2.41 min | **2.03 min** |
| Regional | 2.84 | **2.42** |
| S-Bahn | 1.95 | **1.60** |
| All, new timetable | 2.16 | **1.88** |

![Predicted chance against what happened](delay-propagation/calibration.svg)

The chances are honest: of trains given 70–80%, 75% were late. On the new timetable they were a little too high: of trains given 50–60%, 49% were late.

### Where it does not help

- **Long-distance trains.** The first version missed by more than DB does, both in autumn (5.8 minutes against 5.5) and on the new timetable.
- **Catching many more late trains at DB's level of reliability.** With as many warnings as DB gives, the model is right in 92% of cases and catches 33% of late trains. DB is right in 90% and catches 32%.
- **The next quarter of an hour.** 5–14 minutes ahead, DB's miss is 1.71 minutes and the model's 1.53.

![Share of warnings that came true against the share of late trains warned about](delay-propagation/warnings.svg)

## When a line changes: construction, timetables, operators

A model that learned from last year is wrong about a line that has been dug up since. Two things deal with that.

1. **Old days count for less.** A day counts half after 120 days, and an eighth after a year.
2. **The last weeks have the last word.** On top of the network, every operator and every line has four small numbers fitted on its last 70 days only, with a day counting half after 14. They say how much later or earlier its trains run than the network thinks. A line with little data stays close to zero. When the works end, they fade within weeks.

This is how well it worked from September to November, on lines that had clearly left the network's expectation in the two weeks *before*:

| Lines that | Share of predictions | Were late | Said without the last weeks | Said with them |
| --- | ---: | ---: | ---: | ---: |
| got worse | 1.3% | **42%** | 35% | **41%** |
| of these, by 20 points or more | 0.1% | **41%** | 23% | **32%** |
| got better | 0.3% | **23%** | 29% | **25%** |

The usual change is followed almost fully within two weeks. A collapse is followed only about halfway. Here is one of the largest of the year, picked for that reason:

![Share of late trains on RB82 by week, and the chances the model gave with and without the last weeks](delay-propagation/one-line.svg)

RB82 is a branch with four stops. It was 1–3% late until July, about 50% in October, and 5–8% in December. The model began to follow after about three weeks, but in late October it still said 33% where 52% were late. DB's construction plan, logged since 22 August, lists no long restriction on the branch in those months, only short works, most of them at night. In November the branch was closed three times for a few days of track works, and it was punctual again after that. The plan would not have warned of any of this.

How fast the numbers move is a trade-off. If they follow every bad week, all other lines get worse. The setting was loosened after this example showed it was too tight, and checked on June and August before the test months.

**The last weeks have to be recent.** Renewed only once a month, they gained nothing. Once a week made the difference, and every day was only a little better still. That is why the workflow runs twice a week.

### What was tried for construction in particular

- **Telling the model where DB is building does not help.** DB InfraGO's construction plan, which this repository has logged since 22 August 2026, was matched to the sections each line runs on: 8,929 of 11,341 restrictions of three days or longer. Knowing of them did not improve the chances, neither by stop nor by line. Lines with works were not more likely to change than others, and trains past a single-track section were only 3–5% more often late than the model says anyway. Many works are in the timetable already. The log also lacks the hours of works that run at night only, so this is not the last word.
- **Cutting off a line's past when it visibly breaks** helped in summer, when there was much data, and did harm in November and December, when there was little. It was left out.

So construction is learned from its effect on the trains. That also covers what no plan announces: staff shortages, broken trains, a slow section.

The weak point is **the first days of a change**. Nothing in the history points to it yet, and only the inputs of the moment do: DB's forecast, the train's own delay and the trains that just left.

## How often is a warning right when DB disagrees?

This is the number a "likely late" feature stands on. Regional and S-Bahn, 5–60 minutes ahead:

| DB shows | Model warns from | Right, Sep–Nov | Right, new timetable | Share of DB's misses caught, Sep–Nov |
| --- | --- | ---: | ---: | ---: |
| **On time (0–1 min)** | 60% | 70% (69–71), 32,670 warnings | 66% (60–70), 2,629 warnings | 7.4% |
| | 70% | 77% (75–79), 15,240 warnings | 76% (72–83), 1,204 warnings | 3.8% |
| | **80%** | **83% (81–85)**, 5,250 warnings | **84% (78–92)**, 360 warnings | 1.4% |
| | 85% | 87% (84–89), 2,511 warnings | 88% (84–94), 138 warnings | 0.7% |
| **Under 5 min** | 60% | 70% (69–71), 87,778 warnings | 67% (63–69), 8,145 warnings | 14.4% |
| | 70% | 77% (76–78), 42,613 warnings | 75% (71–79), 3,769 warnings | 7.7% |
| | **80%** | **84% (83–85)**, 15,464 warnings | **85% (80–88)**, 1,246 warnings | 3.1% |
| | 85% | 88% (87–89), 7,669 warnings | 91% (89–95), 581 warnings | 1.6% |

Brackets are 95% ranges, drawn by whole days because trains go wrong together. A warning here is one train at one stop, so a late train can count several times.

Many of the wrong ones are near misses: from 80%, 93% of the trains warned about while DB showed under 5 minutes ended at least 3 minutes late.

### Should the filter differ by connection?

No. The chance already does. A chance of 80% means the same on every line, because the model knows the line, its operator and the hour. Two other ways were tested with [the first version](#the-first-version), on October and November:

- **A list of 30 good lines**, picked on September, was right about as often as warning from the corrected chances, but caught only a fifth as many late trains.
- **A threshold for each operator**, aiming at 80%, caught half as many.

What did help the formulas was correcting the chance itself for operator, hour, line and stop: at the same catch, 83% of the warnings were right instead of 78%. The network now learns all of this by itself.

## What each input is worth

Tested with [the first version](#the-first-version) on September, by leaving one input out at a time. The network uses the same inputs. The columns are the extra warnings from 60%, where DB shows under 5 minutes, before any correction.

| Inputs | Right | Share of DB's misses caught |
| --- | ---: | ---: |
| Everything | 65% | 11.6% |
| History also by direction | 65% | 11.9% |
| History also by stop pair | 66% | 11.9% |
| Without the trains that just left | 65% | 7.9% |
| Without history | 65% | 10.9% |
| Without the train's delay at earlier stops | 63% | 9.9% |
| Without DB's forecast | 59% | 13.0% |
| DB's forecast alone, recalibrated | 64% | 4.6% |

- **History by pair of stops is hardly better** than history by stop: most pairs have few trains. The network does without it.
- **The trains that just left the station** are the most useful addition to DB's forecast. They come free, in the same station feed.
- **History adds little**, but it does not hurt. It also survives a timetable change: across December 2025, 95% of departures were on lines known from before.

## Keeping it up to date

The workflow [`delay-model.yml`](../../.github/workflows/delay-model.yml) does this without anyone's help, on Mondays and Thursdays:

1. It fetches the newest days from the archive.
2. It trains a new model on the year before the last week.
3. It tests that model on the last week, next to the one now published. Both get the same history, and they are compared only on days neither was trained on.
4. If the new one holds up, it lets it learn from the last week too and publishes it. If not, the old one stays and an issue is opened.

**A new model is refused** if on the last week its loss is over 1% worse than the published model's, if it expects over 25% more or 20% fewer late trains than there were, if fewer than 75% of its warnings came true, or if its expected delay misses by more than DB's forecast. If the newest delays are more than 10 days old, nothing is trained, and an issue is opened as well. Every verdict goes into a log, so that a slow decline would show.

**Where things live.** The model and its log are on a branch of their own, `delay-model`, because `main` takes pull requests only. The closure log works the same way. The tables it learns from are files of a release, `delay-model-data`: about 220 MB for the year, and up to 1.3 GB of raw replies for the current month (about 42 MB a day). The Actions cache is not an option, since OSM extracts fill it already.

**How long it takes.** Measured on GitHub on 24 December 2026:

| | First run, nothing stored | Second run |
| --- | ---: | ---: |
| Take up the stored tables | – | 27 s |
| Get the delays | 23 min | 65 s |
| Store the tables | 83 s | 4 s |
| Train and test | 41 s | 38 s |
| **Whole workflow** | **26 min** | **3 min** |

A finished month took 80 to 120 seconds. The second run came minutes after the first, so the archive had nothing new. An ordinary run also fetches three or four new days, which adds under a minute: the first run fetched 23 days in 2 minutes.

**What was run, and what was not.** The workflow has run twice on GitHub, and both runs published a model. The first created the branch and the release and stored 40 files, 776 MB with the raw replies of December. The second took them all up and replaced the one that had changed. Both models were tested on 17 to 23 December, of which the archive covers 81%: 85% of their warnings came true, and their expected delay missed by 1.89 minutes against 2.17 for DB's forecast.

Both comparisons with the published model were draws, as they had to be: each time the published one had learned from the same days. The first real one comes when the archive has moved on. Not yet seen on GitHub are a refused model, the issue that a failed run opens, and the change to a new month, when the finished month replaces the raw replies and the oldest one is deleted.

**What can still go wrong:**

- **The archive can fail again.** It is one person's project; see [Is something wrong with the data source?](#is-something-wrong-with-the-data-source) If the last week has too little to judge by, the refresh takes two weeks, then four, and then gives up and says so.
- **A new timetable** renames lines. Those start with their operator's numbers and the national average, and get their own within about a week.
- **The site can lag behind.** `build.yml` takes the model from the branch on every build, at least once a night. If it cannot, or if the model has other inputs than the app computes, the site goes out with the copy on `main`, and the run has a warning. It also warns when the model has learned nothing for 14 days.

## How the app uses it

The journey planner shows the expected delay for regional and S-Bahn trains that are 5 to 60 minutes away, and "Likely late" from an 80% chance if DB shows under 5 minutes. [`src/delay-estimate.ts`](../../src/delay-estimate.ts) gathers the inputs from DB's feed, [`src/likely-late.ts`](../../src/likely-late.ts) does the sum, and [`data/likely-late.json`](../../data/likely-late.json) holds the network and the history. Where it appears and what it asks for is in [`docs/live-data.md`](../live-data.md#our-delay-estimate), the wording in [`DESIGN.md`](../../DESIGN.md).

The inputs have to mean what they meant in training. These are easy to get wrong:

1. **Line and operator go together**, since line names repeat across Germany (there are 22 different S1s). The operator code is `tl@o` in the feed.
2. **Times are departures**, except where the train ends. At stops of up to a minute, 91% of all, arrival and departure delay agree to within about half a minute. So the app also uses the answer for an arrival where the train waits 2 minutes at most, and gives none where it waits longer.
3. **The incoming train** is the last one of the same operator to end at the platform, 3 to 75 minutes before, with no other train starting there in between. It need not be of the same line: in 8.6% of the training pairs it was not. Matching on line alone gave impossible departures in 30% of pairs; with the platform it is 5–8%, about the same as for the pairs DB names itself. Its delay so far (`incoming.seen`) counts also while it is still on its way, so the app looks for it like for a train under way.
4. **The minutes since the train set off** (`ride`) count only if it was not seen under way. The training table has nothing there otherwise. `src/likely-late.ts` used it for them too at first, which skewed the estimate of every train under way.
5. **Where the train was last seen** takes a second station. The feed does not say where a train is, so the app works out where it should have been 3 minutes ago and asks there, then where it should have been 10 minutes ago. This finds 94% of trains under way.
6. **The answer counts from DB's plan**, which can differ from the router's by up to 5 minutes. The app adds the difference, so that the minutes fit the time beside them.

**The second station matters.** On 150,000 departures from October, the expected delay missed by 2.04 minutes with both stations and by 2.13 with the rider's own alone; DB's forecast missed by 2.46. But of 679 warnings beyond DB's, only 172 were left with one station. (The model had learned from that month, so only the comparison counts.) An earlier version of this report said that 85% remain. That was measured with the first version of the model.

**The app was checked against the training data.** One fetch from the archive, of 23 December at 16:02, was played through the app's own code for a sample of 545 stations, and the inputs were compared with the training table's for 2,598 trains: time, line and the trains that just left agree in over 99%, the incoming train always where both found one (at that time without its delay so far, which the app left out until later), and the last delay seen to within a minute in 95%.

**On real trains it has only been tried on one night, and there DB was slightly better.** This was before the app followed points 3 and 6 in full. Between 00:15 and 00:45 on 25 December 2026, 648 estimates were recorded for 470 departures and final arrivals at 41 stations, some of them twice. By 01:27 the outcome of 526 was known. Ours missed by 1.32 minutes on average, DB's forecast by 1.16. No train reached the 80% needed for a warning. Christmas is probably why: only 8% of the trains were late, and the model, which counts holidays as ordinary days, expected 16%. On 24 to 26 December 2025 the two were almost level (1.29 and 1.33), although the model had learned from those days, while over all nights of the year between midnight and 2 it was ahead (2.32 and 2.58). An ordinary working day has yet to be checked live.

**For transfers:** `src/journey-reliability.ts` works out the chance of a transfer from a line's usual delays. The app does not use the estimate for that. For a train running now, this model's chance and expected delay say more. The model gives one threshold (5 minutes) and a middle value, not a full spread, so that would need a few more thresholds fitted first.

## Limits

- **There is one source, and it had gaps this autumn.** See [Is something wrong with the data source?](#is-something-wrong-with-the-data-source) November and December have the fewest examples, though they are among the test months.
- **Mornings are tested mostly on other months.** The archive's schedule has no fetch between 6 and 10; only from April to August did late ones fall there. From May to November together, 83% (81–85) of 4,525 extra warnings on weekday mornings were right, and 81% (71–89) of 191 at weekends.
- **One year of data** cannot tell a season from a one-off event, except for November and December. Public holidays are not marked, and count as the weekday they fall on.
- **A sudden collapse of a line is followed late and in part**, as RB82 shows.
- **The settings were chosen on June and August.** One of them, how fast the last weeks take over, was changed after seeing the results of all months. It was chosen on June and August again, but the later months are not quite unseen for it. Its effect on the overall numbers is below half a point.
- **A fetch takes about 5 minutes**, and everything is judged from its first second. That gives DB's forecast a small advantage.
- **The new-timetable test is short**: 9 days, just before Christmas. Its ranges are wide.
- **Incoming trains are inferred**, so some pairs are wrong. The model learned from the same pairs a feature would make.
- **Split and joined trains** count as separate trains. Replacement buses and cancelled trains are left out. The model does not predict cancellations.
- **The days when clocks change** are left out.

## Recommendation

1. **Start with all regional and S-Bahn trains, warning from an 80% chance.** Expect about 1 in 6 extra warnings to be a false alarm. About 1 in 15 will end less than 3 minutes late.
2. **For fewer false alarms, warn from 85%.** That is about 1 in 8, for half as many warnings.
3. **Let the workflow refresh the model twice a week**, on twelve months of data. Look again at 24 months in November 2027.
4. **Do not keep a list of lines or separate thresholds.** The model knows every connection it has seen.
5. **Leave long-distance trains to DB's forecast.**
6. **Do not promise that it finds most late trains.** From 80% it catches about 1 in 30 of those DB misses. No warning does not mean on time.
7. **The expected delay may be worth more than the warning.** Its average miss is 15% smaller than DB's for regional trains and 18% smaller for the S-Bahn, and it applies to every train, not only the few that get a warning.
8. **Watch the archive.** Its gaps were repaired two days before this was written. If they come back, collect the data ourselves.

## The first version

The first model was made of formulas: nine small regressions, with corrections by operator, hour, line and stop. The network replaced it, and its code was removed. These parts of the report still rest on it and cannot be run again: the two rows of formulas under [Which kind of model?](#which-kind-of-model), the results on long-distance trains, [What each input is worth](#what-each-input-is-worth), the tests of a filter by connection, and the test of a correction for the month.

## Run it again

Commands, disk and memory needs are in [`pipeline/delay-propagation/`](../../pipeline/delay-propagation/README.md), which also says how the refresh works and why this part is in Python. The app's side is TypeScript, and shared test cases hold the two to the same answers.

Data: [piebro/deutsche-bahn-data](https://huggingface.co/datasets/piebro/deutsche-bahn-data), CC BY 4.0, collected from DB's Timetables API.
