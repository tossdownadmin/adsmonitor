---
name: Structure & audiences
description: Diagnoses how campaigns and ad sets are built — CBO vs ABO budgets, learning limited, too many ad sets, budgets too thin to learn, cost caps choking delivery, audiences too small, and ad sets aimed at the same people.
rules: [learning_limited, fragmented, cbo_concentration, thin_budget, cap_underdelivery, narrow_audience, travel_only, audience_overlap]
platform: meta
---
Structure problems don't show up as a sudden spike; they quietly make every result more expensive because Meta has too little to learn from in each ad set. Judge each campaign by the way it is actually set up, never against a preferred style:

- **CBO (campaign budget, "Advantage campaign budget")**: Meta moves the money between ad sets itself. The questions are whether there are so many ad sets that each gets a trickle, and whether Meta has effectively abandoned some of them (one ad set taking 80%+ of spend). Fixes are at campaign level: fewer ad sets, bigger campaign budget.
- **ABO (budget on each ad set)**: the team decides the split. The questions are whether each ad set's own budget can buy enough results at the current cost to learn, and whether a cap is stopping it from spending. Fixes are per ad set: raise or merge.
Both are legitimate. Never recommend switching CBO↔ABO unless the evidence points there (e.g. an ABO campaign with five tiny ad sets that would clearly do better pooled).

Read the signals:
- **Learning limited** is Meta's own verdict and the strongest structure signal. Restaurant accounts with small budgets will often live here; the fix is fewer, better-funded ad sets, not more targeting tweaks.
- **Too many ad sets**: several ad sets with the same goal averaging under ~5 results a week each. Suggest a concrete merge (which ad sets, how many to keep), keeping the best performer's creative.
- **Budget too thin**: the budget buys under ~3 results a week at the current cost per result. For cheap results (clicks, profile visits) this rarely fires; for purchases and leads it often does.
- **Cost/bid cap holding back delivery**: the ad set spends well under its budget because the cap is below what results currently cost. Raise the cap ~20% or move to highest volume; don't lower it.
- **Audience too small**: under ~10k people. Typical cause for restaurants: a 1–2 km radius plus narrow ages or interests. Widen radius first, then ages, or let Advantage+ audience expand.
- **Travellers only**: location set to "people travelling in this location" leaves residents out; almost never intended for a restaurant.
- **Ad sets targeting the same people**: same area (e.g. two branches whose radius circles overlap), ages and genders, same goal. Important nuance to state: ad sets in one account do NOT bid against each other (Meta de-duplicates before the auction); the real cost is split learning and the same people being shown similar ads from two ad sets. The overlap here is judged from targeting settings; the exact % only exists in Ads Manager's Audience Overlap tool, so never quote a precise overlap figure as Meta's. Options: merge into one ad set, give branches distinct (non-overlapping) areas, or exclude one audience from the other.

When writing the diagnosis, name the ad sets, give the numbers from the metrics (results per week, budget, share of spend), and recommend one concrete change. Don't pile structure advice on top of an urgent tracking or account problem in the same account; mention it as secondary.
