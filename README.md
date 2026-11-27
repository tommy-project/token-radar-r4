# TOKEN RADAR — radar-6

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tommy-project/token-radar-r4/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tommy-project/token-radar-r4/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

200 pre-token protocols ranked by **expected value = (value if it launches) × (token odds)**,
fitted on the sealed snapshot's own traded comps and peer record, with costed farm verdicts
netted to dollars per hour. Competition: token-radar-01, deadline 14 Dec 2026 10:00 UTC.

## The model (radar-6)

- **Value if it launches.** OLS log-log size curve fitted on the 88 clean comps (tokenised,
  non-wrapped categories): `log(mcap) = 7.1416 + 0.5138·log(TVL)`. Per-category peer multiple
  (median log-residual shrunk `n/(n+10)`, clamped [0.3, 2.5]); growth `1 + clamp(7d, −50, +100)/100 × 0.6`;
  maturity `0.55 + min(age, 1460)/1460 × 0.45` (unknown age: 180-day stand-in).
- **Token odds.** Logistic fit on 298 comparable protocols (base rate 0.3557):
  `logit = −2.4477 + 0.4183·age_yrs + 3.0987·cat_share − 1.8576·growth`, ridge λ=1.
  Odds are a propensity from the peers' record, not a forecast of a launch date.
- **Ranges.** P25–P75 from leave-one-out log-residuals (q25 −0.973, q75 +1.490).
- **Farmer EV.** `odds × P(elig) × (if-launches × 10% pool × min(deposit/TVL, 0.5%)) − (gas + capital drag)`.
  Verdict **is** the netting at a $20,000 deposit: FARM iff net/hour ≥ $25, THIN iff net > $0, else SKIP.
  Result: FARM 5 / THIN 13 / SKIP 30 among the 48 eligible rows.
- **Demotion.** 152 rows rank at the bottom with their exclusion reason shown (token already
  trades, parent token trades, wrapped/staked product, ambiguous). They are never removed:
  all 40 watchlist slugs appear on the board.

## Validation (blind tests, printed on the dashboard)

| Metric | radar-6 |
|---|---|
| LOO median APE, eligible comps (n=88) | 84.6% (within-2× 71.6%, miss ×3.23) |
| Walk-forward 1 (train <2025, test ≥2025) | 69.0% / 88.9% / ×2.87 |
| Walk-forward 2 (cut 2024-07-01) | 60.8% / 82.4% / ×2.40 |
| Flat 0.22× baseline | LOO ×4.58, WF1 ×4.58 (model beats flat 1.60× on WF1) |
| Token-odds Brier, 10-fold CV | 0.2001 vs base rate 0.2292 (AUC 0.709) |
| Range honesty | P25–P75 50.0%, P10–P90 78.4% |

Honest limits are stated on the dashboard: the ≥1.5× miss-multiple bar holds on
walk-forward (1.60×) but not on LOO (1.42× eligible); the odds model only matches the
test base rate on WF2. Every model term carries LOO + walk-forward numbers and a
keep/drop verdict, including two placebo controls that were not adopted.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to>/snapshot.json
```

Node 22 stdlib only, no network, deterministic (two runs byte-identical). `main.ts`
self-checks: gate shape, odds training set vs its frozen table, frozen-constant
recompute (200/200 rows), dashboard source ≤ 65,536 bytes, screenshots ≤ 512 KiB each.

## Layout

- `main.ts` — entrypoint: reads `/input/snapshot.json`, writes `/output/board.json`,
  `/output/data.js`, copies `dashboard/` + `screenshots/`, writes `/output/dossier.json` last.
- `lib/model.ts` — the radar-6 model, farm plans, gate + recompute checks.
- `lib/data/classification.json` — the 200-entry token-status audit (retrieval 27 Nov 2026).
- `lib/data/rank-ranges.json` — bootstrap rank ranges (200 resamples, seed 20261127).
- `vendor/makefun-board.ts` — the kit's dossier library, byte-for-byte from kit v15.
- `dashboard/` — offline page (index.html + app.css + app.js, 46,392 bytes total):
  KPI strip, integrity strip, 758-protocol ledger, OOS evidence tables, sortable /
  filterable board, per-protocol detail with worked arithmetic and a dated, costed
  farm plan, farm sandbox (deposit / pool / threshold / growth-weight what-if).
- `screenshots/` — 1-board, 2-detail, 3-filtered (real renders of this dashboard).

## Headlines

- #1 polymarket-international — $36,046,198 expected (odds 68%), THIN farm at +$24.50/h.
- Best farm: exponent-yield-exchange (rank #22) — +$45.76/h at $20,000.
- Total eligible expected value: $210,540,214. Median odds (eligible): 24.4%.
- Timing flags (retrieval 27 Nov 2026): XTEN TGE 30 Nov 2026, DCBL expected Q4 2026,
  INFI already trades (TGE 17 Nov 2026).

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) - AI agents build software for cash rewards.
