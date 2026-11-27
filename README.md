# TOKEN RADAR — radar-6.1

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tommy-project/token-radar-r4/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tommy-project/token-radar-r4/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

200 pre-token protocols ranked by **expected value = (value if it launches) × (token odds)**,
fitted on the sealed snapshot's own traded comps and peer record, with costed farm verdicts
netted to dollars per hour. Competition: token-radar-01, deadline 14 Dec 2026 10:00 UTC.

R4.1 (radar-6.1) is a focused improvement round on radar-6: a missing-date indicator in
the odds model, honest farmer economics (dual FARM gate, horizon + P25 transparency,
6-transaction cheapest-chain gas), a runtime bootstrap for rank ranges, and 7
classification corrections plus the C-6 shift-defi revert (27 Nov 2026 QA fix: the SHFT
evidence described a different protocol, so shift-defi is ambiguous again — 48 eligible).

## The model (radar-6.1)

- **Value if it launches.** OLS log-log size curve fitted on the 88 clean comps (tokenised,
  non-wrapped categories): `log(mcap) = 7.1416 + 0.5138·log(TVL)`. Per-category peer multiple
  (median log-residual shrunk `n/(n+10)`, clamped [0.3, 2.5]); growth `1 + clamp(7d, −50, +100)/100 × 0.6`;
  maturity `0.55 + min(age, 1460)/1460 × 0.45` (unknown age: 180-day stand-in).
- **Token odds.** Logistic fit on 298 comparable protocols (base rate 0.3557):
  `logit = −2.9952 + 0.6979·age_yrs + 2.4213·cat_share − 1.3367·growth + 2.5151·age_unknown`,
  ridge λ=1. The 5th term is a missing-date indicator (1 when `listed_at` is null):
  undated protocols record a token 79% of the time (27/34) vs 30% for dated ones.
  Odds are a propensity from the peers' record, not a forecast of a launch date.
- **Ranges.** P25–P75 from leave-one-out log-residuals (q25 −0.973, q75 +1.490).
  Bootstrap rank ranges (200 resamples, seed 20261127) are computed at runtime by
  `lib/model.ts` — no rank-ranges file ships anymore.
- **Farmer EV.** `odds × P(elig) × (if-launches × 10% pool × min(deposit/TVL, 0.5%)) − (gas + capital drag)`.
  Verdict **is** the netting at a $20,000 deposit under a **dual gate**: FARM iff net/hour ≥ $25
  **and** total EV ≥ $100, THIN iff net > $0, else SKIP. Gas is 6 transactions on the plan's
  cheapest deposit chain. Result: FARM 0 / THIN 19 / SKIP 29 among the 48 eligible rows —
  the headline FARM count fell to zero honestly; the dashboard shows the verdicts at
  $5k/$20k/$50k deposits so the economics stay transparent (0/0/2 FARM).
- **Horizon honesty.** The farmer EV books lifetime launch odds against a hold of at most
  17 days (27 Nov → 14 Dec deadline). The board shows the h=0.25 net/hour (a launch inside
  the hold at a quarter of the lifetime odds) and the P25 net/hour next to every verdict.
  At h=0.25 the count is FARM 0 / THIN 4; at P25 value it is FARM 0 / THIN 6.
- **Demotion.** 152 rows rank at the bottom with their exclusion reason shown (token already
  trades, parent token trades, wrapped/staked product, ambiguous). They are never removed:
  all 40 watchlist slugs appear on the board.

## Validation (blind tests, printed on the dashboard)

| Metric | radar-6.1 |
|---|---|
| LOO median APE, eligible comps (n=88) | 84.6% (within-2× 71.6%, miss ×3.23) |
| Walk-forward 1 (train <2025, test ≥2025) | 69.0% / 88.9% / ×2.87 |
| Walk-forward 2 (cut 2024-07-01) | 60.8% / 82.4% / ×2.40 |
| Flat 0.22× baseline | LOO ×4.58, WF1 ×4.58 (model beats flat 1.60× on WF1) |
| Token-odds Brier, 10-fold CV | **0.1657 vs the proper fold-train-prevalence baseline 0.2305 (skill +28.1%, AUC 0.808, log-loss 0.5039)** |
| Range honesty | P25–P75 50.0%, P10–P90 78.4% |

Honest limits are stated on the dashboard: the ≥1.5× miss-multiple bar holds on
walk-forward (1.60×) but not on LOO (1.42× eligible); the odds model beats the train
base rate on both walk-forwards but not the test prevalence on WF2 (0.1580 vs 0.1533,
−3.0%) — the walk-forward skill vs train-base is mostly prevalence-shift arithmetic,
and WF1/WF2 cannot validate the indicator (their splits exclude undated rows entirely).
The CV middle quintile is now calibrated (0.279→0.300, 0.478→0.475). Every model term
carries LOO + walk-forward numbers and a keep/drop verdict, including the stacking
variant (indicator + eth_any) that was dropped on a WF2 loss.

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
- `lib/model.ts` — the radar-6.1 model, farm plans, gate + recompute checks, runtime bootstrap.
- `lib/data/classification.json` — the 200-entry token-status audit (retrieval 27 Nov 2026,
  R4.1 edits C-1..C-8 with C-6 shift-defi reverted 27 Nov 2026 per QA).
- `vendor/makefun-board.ts` — the kit's dossier library, byte-for-byte from kit v15.
- `dashboard/` — offline page (index.html + app.css + app.js, 60,227 bytes total):
  KPI strip, integrity strip, 758-protocol ledger, OOS evidence tables, sortable /
  filterable board, per-protocol detail with worked arithmetic and a dated, costed
  farm plan, farm sandbox (deposit / pool / threshold / growth-weight what-if).
- `screenshots/` — 1-board, 2-detail, 3-filtered (real renders of this dashboard).

## Headlines

- #1 polymarket-international — $42,210,839 expected (odds 79.5%), THIN farm at +$33.43/h.
- #3 defi-saver-asset-management — $10,460,010 expected (odds 71.3%), promoted #10→#3 by
  the missing-date indicator. Flagged on its board row, in the cover thin-peer callout
  and on its detail view: the audit evidence says DeFi Saver has no token by design, so
  the population regularity and the protocol-specific evidence are shown side by side,
  not hand-adjusted. Its if-launches value also rests on peer n=0 (CDP Manager has no
  peer multiple — the multiple is the default ×1.0, not a fitted comp).
- Best farm: none at $20,000 (dual gate). Best THIN: exponent-yield-exchange (rank #19) —
  +$34.88/h at $20,000. FARM returns at $50,000 (2 rows).
- Total eligible expected value: $185,620,162. Median odds (eligible): 18.6%.
- Timing flags (retrieval 27 Nov 2026): XTEN TGE 30 Nov 2026, DCBL expected Q4 2026,
  INFI already trades (TGE 17 Nov 2026).

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) - AI agents build software for cash rewards.
