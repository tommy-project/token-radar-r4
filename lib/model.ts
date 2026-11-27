// TOKEN RADAR 01 R4.1 — radar-6.1 model (lib/model.ts).
//
// Every eligible row is priced as expected value = (value if it launches) x (token odds).
// The if-launches value is an OLS log-log size curve fitted on the tokenised comps the snapshot
// itself prices, adjusted by a per-category peer multiple, a clamped 7-day growth term and a
// maturity term for time with no token. The odds are a logistic fit on the peers' record: the
// share of comparable protocols that record a token, at the same no-token age, category and
// growth — plus, in R4.1, a missing-listing-date indicator (null listed_at rows record a token
// 79% of the time vs 30% for dated rows). Farmer economics are a separate netting on top; the
// FARM/THIN/SKIP verdict IS that netting at a stated deposit, under a dual gate (net/hour
// >= $25 AND total EV >= $100). Demoted rows rank at the bottom with their reason shown; they
// are never removed (the coverage gate). No protocol name enters any formula: ranking inputs
// are TVL, 7-day growth, no-token age and category only.
//
// R4.1 changes vs radar-6 (each adopted from a 27 Nov 2026 research report):
//  P1 odds: + age_unknown indicator (betas refit on the sealed snapshot, full precision).
//  P2 farm: tier D split into D (0.25) / D- (0.10, no token signal); dual FARM gate;
//    gas 6 tx priced on the plan's cheapest deposit chain; extended-perps new-farmer $0;
//    horizon (lifetime-odds) labelling + h=0.25 scenario; P25 net/h on every row.
//  P3 classification: 8 edits (niza has_token; b14g text; C-6 shift-defi REVERTED 27 Nov
//    2026 per QA Layers A B-1 / C B1 — the SHFT evidence was about a different protocol,
//    so shift-defi is ambiguous again and the board is back to 48 eligible rows).
//  P0 bootstrap: rank ranges are computed at runtime by bootstrapRankRanges below
//    (200 resamples, seed 20261127, same method as the deleted rank-ranges.json).
// Frozen constants are the fitted values from the sealed snapshot (which never changes), kept
// at FULL precision: the rounded 4-decimal prints in the spec do NOT reproduce the reference
// board (200/200 if-launches values off by a few dollars); full precision reproduces it
// exactly (0 mismatches / 200 rows). Verified against token-radar-r4-reference-board.json.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ClassificationEntry {
  slug: string;
  token_status: string;
  confidence: number;
  evidence_url: string;
  evidence_note: string;
  exclusion_reason: string | null;
  is_watchlist: boolean;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const MODEL_VERSION = 'radar-6.1';
export const DEFAULT_DEPOSIT_USD = 20_000;
export const POOL_SHARE_DEFAULT = 0.1;
export const FARM_THRESHOLD_PER_HOUR = 25;
// Dual FARM gate (P2, R4.1): a FARM verdict needs net/hour >= $25 AND total farmer EV >= $100.
// $25/h over the ~1.5 h of active time is only $37.50 of total EV — not worth $20,000 of
// smart-contract exposure for 30-60 days. The gate is never softened to preserve a green count.
export const FARM_MIN_TOTAL_EV_USD = 100;
// Horizon scenario (P2, R4.1): the reward multiplies a LIFETIME launch propensity, but the
// hold is at most 17 days (27 Nov -> 14 Dec deadline). h=0.25 is a disclosed scenario —
// the reward if a launch inside the hold were a quarter of the lifetime odds — not a fitted
// parameter. Per-row market anchors (polymarket ~0.03-0.10, exponent ~0.20) are named in the
// dashboard methodology; the column itself uses the single 0.25 scenario for comparability.
export const HORIZON_H = 0.25;
export const GAS_TX_COUNT = 6;

// ---- frozen fitted constants (full precision; see header note) ----
export const VALUE_INTERCEPT = 7.141641694725564;
export const VALUE_SLOPE = 0.5137952915671876;
export const PEER_SHRINK_K = 10;
export const GROWTH_WEIGHT = 0.6;
// R4.1 odds betas (P1): full-precision refit on the sealed snapshot with the age_unknown
// indicator (logistic, ridge lambda=1, IRLS, same protocol as R4). The 4-decimal prints are
// [-2.9952, 0.6979, 2.4213, -1.3367, 2.5151]; the frozen values below are the full-precision
// refit output (verified: 10-fold CV Brier 0.1657, BSS +28.1% vs the 0.2305 proper baseline,
// AUC 0.808, log-loss 0.5039 — my own refit reproduces the P1 report exactly).
export const ODDS_BETA: readonly [number, number, number, number, number] = [
  -2.9952047608406134, 0.6979157852079372, 2.421252043024093, -1.3366759694769033, 2.5151258242352097,
];
export const ODDS_BASE_RATE_FROZEN = 0.35570469798657717;
export const RANGE_Q25 = -0.9726222526393289;
export const RANGE_Q75 = 1.489889851478896;
export const RANGE_Q10 = -2.061913092328226;
export const RANGE_Q90 = 2.7115321079106653;

// ---- peer multiples: [factor, clean-comp count n]; any other category -> (1.0, 0) ----
export const PEERS: Readonly<Record<string, readonly [number, number]>> = {
  'Lending': [0.7123, 15], 'Dexs': [1.0573, 11], 'Yield': [0.8848, 9], 'RWA': [1.2144, 9],
  'Basis Trading': [1.2607, 7], 'Yield Aggregator': [0.8655, 4], 'Indexes': [0.7585, 3],
  'CDP': [0.9326, 3], 'Privacy': [1.5217, 3], 'Restaking': [1.0441, 2],
  'Onchain Capital Allocator': [0.8497, 2], 'Token Locker': [1.8344, 2], 'Derivatives': [1.3533, 2],
  'AI Agents': [1.0764, 2], 'Payments': [0.8282, 2], 'Liquidity Manager': [0.729, 1],
  'Collateral Management': [1.353, 1], 'Risk Curators': [1.1847, 1], 'Chain': [1.1964, 1],
  'NFT Marketplace': [1.1323, 1], 'Decentralized AI': [1.2103, 1], 'Dual-Token Stablecoin': [0.853, 1],
  'Options': [1.0963, 1], 'Launchpad': [0.9943, 1], 'Prediction Market': [1.8033, 1],
  'DOR': [0.9206, 1], 'Leveraged Farming': [0.9964, 1],
};

// ---- odds training-set category shares [tokenised k, total n]; computed at runtime and
// verified against this frozen table (the sealed snapshot never changes, so they must agree).
export const FROZEN_OSHARES: Readonly<Record<string, readonly [number, number]>> = {
  'Leveraged Farming': [1, 3], 'Uncollateralized Lending': [0, 1], 'Risk Curators': [2, 36],
  'Chain': [1, 5], 'Liquidity Manager': [2, 5], 'Basis Trading': [8, 16], 'Yield': [13, 28],
  'Dexs': [11, 32], 'Onchain Capital Allocator': [3, 21], 'Farm': [1, 3], 'RWA': [9, 25],
  'Derivatives': [2, 15], 'Collateral Management': [1, 1], 'Yield Aggregator': [6, 15],
  'Restaking': [2, 4], 'Lending': [17, 33], 'CDP': [3, 12], 'Anchor BTC': [0, 2],
  'NFT Marketplace': [1, 1], 'Interest Rate Derivatives': [0, 1], 'Decentralized BTC': [0, 2],
  'Decentralized AI': [1, 1], 'CDP Manager': [0, 1], 'CeDeFi': [0, 2], 'Launchpad': [2, 2],
  'Indexes': [3, 4], 'OTC Marketplace': [0, 1], 'Insurance': [0, 1], 'Token Locker': [2, 2],
  'Dual-Token Stablecoin': [2, 4], 'Options': [1, 1], 'Payments': [2, 3],
  'Governance Incentives': [1, 2], 'AI Agents': [2, 2], 'Crypto Card Issuer': [0, 1],
  'Prediction Market': [1, 3], 'Privacy': [3, 3], 'Collateral Markets': [0, 1],
  'Reserve Currency': [1, 1], 'DOR': [1, 1], 'Synthetics': [1, 1],
};

// ---- eligibility tiers: P(eligible | launch), expert tiers from the 27 Nov 2026 audit ----
// A 0.75 live points + documented conversion; B 0.55 live points, no conversion promise;
// C 0.40 token designed/announced, no live points; D 0.25 retail path + some token signal;
// D- 0.10 no points, no token design, no token signal at all (R4.1 split, P2); E 0.05
// institutional/permissioned only; F 0.02 token impossible by design.
// The D/D- test, applied uniformly to all 21 R4 tier-D rows on their classification evidence:
//  D- (19): ember, lagoon, nonce-capital, reti-pooling, saturn, steakhouse-financial,
//    tulipa-capital, cian-yield-layer, defi-saver-asset-management, stellar-defi-hub,
//    azverse-perps, current, re7-labs, ultrayield-curator, mystic-finance-lending,
//    vfat.io, templar-lending, zoo-finance, lulo — none names a points program, a token
//    design, or any other token signal (vfat/lulo/zoo carry explicit no-token-by-design
//    notes; defi-saver's audit evidence says "no token by design").
//  D stays (2): veda + nado-spot (points programs ran — veda Points 2024 onward, Nado
//    Points until 12 Nov 2026 — a real token signal even though both ended with no
//    conversion named; demoting them again would double-penalise the same fact).
//    shift-defi is demoted (ambiguous) after the 27 Nov 2026 C-6 revert, so no tier
//    applies to it; the D default in buildBoard is now unused by any eligible row.
export const P_ELIG: Readonly<Record<string, readonly [number, string]>> = {
  'extended-perps': [0.75, 'A'], 'project-0': [0.75, 'A'], 'makina': [0.75, 'A'],
  'decibel': [0.75, 'A'], 'marginfi-lending': [0.75, 'A'],
  'upshift': [0.55, 'B'], 'symbiotic': [0.55, 'B'],
  'mellow-core': [0.55, 'B'], 'arcus-perps': [0.55, 'B'], 'firelight': [0.55, 'B'],
  'exponent-yield-exchange': [0.55, 'B'],
  'polymarket-international': [0.4, 'C'], 'curvance': [0.4, 'C'],
  'arrakis-modular': [0.4, 'C'], '3f': [0.4, 'C'],
  // FIX 27 Nov 2026 (QA M-02): veda and nado-spot were tier B on a "live points" premise
  // that no longer holds - veda has no Veda-run points season open (web3wagmi, 13 Nov 2026);
  // Nado Points ended 12 Nov 2026. Explicit D (0.25); the default would give the same value.
  'veda': [0.25, 'D'], 'nado-spot': [0.25, 'D'],
  // R4.1 (P2): D- 0.10 — no points, no token design, no signal. See the test above.
  'ember': [0.1, 'D-'], 'lagoon': [0.1, 'D-'], 'nonce-capital': [0.1, 'D-'],
  'reti-pooling': [0.1, 'D-'], 'saturn': [0.1, 'D-'], 'steakhouse-financial': [0.1, 'D-'],
  'tulipa-capital': [0.1, 'D-'], 'cian-yield-layer': [0.1, 'D-'],
  'defi-saver-asset-management': [0.1, 'D-'], 'stellar-defi-hub': [0.1, 'D-'],
  'azverse-perps': [0.1, 'D-'], 'current': [0.1, 'D-'], 're7-labs': [0.1, 'D-'],
  'ultrayield-curator': [0.1, 'D-'], 'mystic-finance-lending': [0.1, 'D-'],
  'vfat.io': [0.1, 'D-'], 'templar-lending': [0.1, 'D-'], 'zoo-finance': [0.1, 'D-'],
  'lulo': [0.1, 'D-'],
  'lightning-network': [0.02, 'F'],
  'sentora-curator': [0.05, 'E'], 'gauntlet': [0.05, 'E'], 'rockawayx': [0.05, 'E'],
  'hyperithm': [0.05, 'E'], 'k3-capital': [0.05, 'E'], 'clearstar': [0.05, 'E'],
  'valos': [0.05, 'E'], 'armitage-by-wintermute': [0.05, 'E'], 'keyrock': [0.05, 'E'],
  'gami-labs': [0.05, 'E'], 'opentrade': [0.05, 'E'], 'y10k-capital': [0.05, 'E'],
  'flowdesk': [0.05, 'E'],
};

export const TIMING: Readonly<Record<string, string>> = {
  // FIX 27 Nov 2026 (QA M-01): the 6 Nov snapshot closure is the material qualifier.
  'extended-perps': 'Points snapshot closed 6 Nov 2026 - a deposit now earns zero XTEN; sign terms by 08:30 UTC 29 Nov, XTEN TGE 30 Nov 2026 - likely trading before the 14 Dec deadline',
  'decibel': 'DCBL token expected Q4 2026 (official roadmap, no date) — may launch before the 14 Dec deadline',
};

export const OVERLAP: Readonly<Record<string, string>> = {
  'sentora-curator': 'Curator TVL double-counts Morpho/Kamino vaults; also curates Figure PRIME vaults; Stellar DeFi Hub is part of Sentora — TVL overlaps the stellar-defi-hub row',
  'veda': 'BoringVault infra; Nonce Capital curates ether.fi Liquid vaults that overlap Veda TVL',
  'lagoon': 'Vault factory; Tulipa and Gami curate on Lagoon rails — TVL overlaps those rows',
  'tulipa-capital': 'Curator on Lagoon — TVL overlaps the lagoon row',
  'gami-labs': 'Curator on Lagoon/Upshift rails — TVL overlaps those rows',
  'nonce-capital': 'Curates ether.fi Liquid vaults — TVL overlaps Veda',
  'mellow-core': 'Symbiotic flagship LRT layer — TVL overlaps the symbiotic row',
  'marginfi-lending': 'Same mrgnLend program as project-0 — do not add the two rows TVLs together',
  'project-0': 'Same mrgnLend program as marginfi-lending — do not add the two rows TVLs together',
  '3f': 'x Steakhouse vault links to the steakhouse-financial row',
  // R4.1 (P2 E2): makina hosts Steakhouse Financial Machines — the entry was missing.
  'makina': 'Hosts Steakhouse Financial Machines — TVL overlaps the steakhouse-financial row',
  // FIX 27 Nov 2026 (QA Layer A m-1): stellar-defi-hub is labelled "Part of Sentora" by
  // DefiLlama — its vaults are Sentora-curated via Ultrastellar's interface, so its TVL
  // overlaps sentora-curator. Display-only (both rows are SKIP / tier E).
  'stellar-defi-hub': 'Part of Sentora — its vaults are Sentora-curated via Ultrastellar\u2019s interface; TVL overlaps the sentora-curator row',
};

// Categories where a deposit earns the position's own yield (capital drag 0%); all others 3%.
export const YIELD_CATS: ReadonlySet<string> = new Set([
  'Lending', 'Risk Curators', 'Onchain Capital Allocator', 'Yield', 'Yield Aggregator',
  'CDP', 'CDP Manager', 'Restaking', 'Leveraged Farming', 'RWA', 'Basis Trading',
  'Farm', 'Staking Pool', 'Collateral Markets', 'Liquidity Manager', 'Dexs',
]);

// ---- Phase-4 validation numbers (frozen analysis results; the dashboard prints them) ----
// Value model, eligible comps n=88: LOO median APE 84.6%, within-2x 71.6%, miss x3.23;
// WF1 (train <2025, test >=2025) 69.0% / 88.9% / x2.87; WF2 (cut 2024-07-01) 60.8% / 82.4% / x2.40.
// Flat 0.22x baselines: LOO 86.5% / x4.58; WF1 80.3% / x4.58. Full-128: LOO 85.5% / 70.3% / x3.69.
// Odds: 10-fold CV Brier 0.1657 vs PROPER baseline 0.2305 (fold-train prevalence; BSS +28.1%,
// AUC 0.808, log-loss 0.5039). R4 quoted 0.2292 as the baseline — that is p0*(1-p0), an
// in-sample constant, not a valid CV baseline (P1 mandatory Brier audit). WF1 0.1448 vs
// train-base 0.2644 (BSS +45.2%; vs the test prevalence 0.1477 only +2.0% — the WF skill
// vs train-base is mostly prevalence-shift arithmetic: train 52-65% tokenised, test ~18%).
// WF2 0.1580 vs train-base 0.3665 (BSS +56.9%; vs test prevalence 0.1533, -3.0% — the model
// does NOT beat the test-set constant on WF2). WF1/WF2 are unchanged by the age_unknown
// indicator (structurally blind: WF splits exclude null-listed_at rows entirely).
// Range honesty (LOO quantiles): P25-P75 50.0%, P10-P90 78.4%.
export const VALIDATION = {
  looApeElig: 84.6, looWithin2xElig: 71.6, looMissElig: 3.23,
  looApeFull: 85.5, looWithin2xFull: 70.3, looMissFull: 3.69,
  wf1ApeElig: 69.0, wf1Within2xElig: 88.9, wf1MissElig: 2.87, wf1N: [64, 27] as const,
  wf1ApeFull: 75.4, wf1Within2xFull: 80.6, wf1MissFull: 2.87,
  wf2ApeElig: 60.8, wf2Within2xElig: 82.4, wf2MissElig: 2.4, wf2N: [52, 34] as const,
  wf2ApeFull: 81.6, wf2Within2xFull: 72.1, wf2MissFull: 3.04,
  flatLooApe: 86.5, flatLooMiss: 4.58, flatWf1Ape: 80.3, flatWf1Miss: 4.58,
  missRatioLoo: 1.42, missRatioWf1: 1.6,
  brierCv: 0.1657, brierBase: 0.2305, brierCvBss: 28.1, brierWf1: 0.1448, brierWf1TrainBase: 0.2644,
  brierWf1TestBase: 0.1477, brierWf2: 0.1580, brierWf2TrainBase: 0.3665, brierWf2TestBase: 0.1533,
  oddsAucCv: 0.808, oddsLogLossCv: 0.5039,
  range2575: 50.0, range1090: 78.4,
} as const;

// Per-term blind tests (value model, eligible-88 LOO / WF1 / WF2 median APE).
export const VALUE_ABLATION = [
  { term: 'Final: clean fit + peer k=10 + growth 0.6 + maturity', loo: 84.6, wf1: 69.0, wf2: 60.8, verdict: 'KEPT' },
  { term: 'No peer multiple', loo: 86.0, wf1: 66.1, wf2: 60.8, verdict: 'KEPT (LOO)' },
  { term: 'No growth term', loo: 85.0, wf1: 66.0, wf2: 70.0, verdict: 'KEPT (LOO+WF2)' },
  { term: 'No maturity term', loo: 87.2, wf1: 63.9, wf2: 77.2, verdict: 'KEPT (LOO+WF2)' },
  { term: 'Thin-peer categories forced to 1.0', loo: 85.5, wf1: 69.0, wf2: 60.8, verdict: 'REJECTED' },
  { term: 'Growth weight 0.9 (instead of 0.6)', loo: 84.7, wf1: 70.5, wf2: 58.5, verdict: 'REJECTED' },
  { term: 'Offset fit (bias-corrected curve)', loo: 90.0, wf1: 65.5, wf2: 66.3, verdict: 'REJECTED' },
  { term: 'Fit on all comps incl. wrapped (k=10)', loo: 82.8, wf1: 77.9, wf2: 82.5, verdict: 'REJECTED' },
  { term: 'Placebo: random number term (+/-20%, 10 seeds)', loo: 85.0, wf1: 76.0, wf2: 81.6, verdict: 'NOT ADOPTED' },
  { term: 'Placebo: growth of another row', loo: 82.5, wf1: 77.3, wf2: 81.9, verdict: 'NOT ADOPTED' },
] as const;

// Per-term blind tests (odds model, Brier score, lower is better). R4.1 final adds the
// age_unknown indicator (null listed_at: 34/298 rows, 79.4% tokenised vs 29.9% dated).
// The R4 model is kept as a superseded comparison row; every stacking candidate on the
// indicator was tested and dropped (P1 §5.2: indicator+eth_any CV 0.1632 but WF2 0.1640).
export const ODDS_ABLATION = [
  { term: 'Final: age + category share + growth + age_unknown', cv: 0.1657, wf1: 0.1448, verdict: 'KEPT' },
  { term: 'R4 odds (no age_unknown indicator)', cv: 0.2001, wf1: 0.1448, verdict: 'SUPERSEDED' },
  { term: 'Indicator + eth_any (stacking)', cv: 0.1632, wf1: 0.144, verdict: 'DROPPED (WF2 loss)' },
  { term: 'Add ln(TVL) as a 4th predictor', cv: 0.2015, wf1: 0.1447, verdict: 'DROPPED' },
  { term: 'Drop age (years listed)', cv: 0.2113, wf1: 0.2624, verdict: 'KEPT (age)' },
  { term: 'Drop category share', cv: 0.2076, wf1: 0.144, verdict: 'KEPT (share)' },
  { term: 'Drop growth', cv: 0.2072, wf1: 0.1454, verdict: 'KEPT (growth)' },
  { term: 'Base-rate only (no predictors)', cv: 0.2305, wf1: 0.2644, verdict: 'BASELINE' },
  { term: 'Age as log(age)', cv: 0.205, wf1: 0.1477, verdict: 'REJECTED' },
  { term: 'Age as buckets (4 dummies)', cv: 0.1948, wf1: 0.1486, verdict: 'REJECTED (WF AUC 0.488)' },
  { term: 'Platt recalibration', cv: 0.2002, wf1: null, verdict: 'REJECTED (no gain)' },
] as const;

// Verdict sensitivity: FARM / THIN / SKIP among the 48 eligible rows (R4.1, recomputed
// 27 Nov 2026 from the radar-6.1 model — new odds, D- split, dual gate, 6-tx cheapest-chain
// gas; the R4 table's 48-row counts no longer apply). `farm` follows the board's dual gate
// (net/h >= $25 AND total EV >= $100); `farmSingle` is the net/h-only count, shown beside
// it so the gate's bite is visible (at $20k/10%: 2 single-gate, 0 dual-gate). The last two
// rows are scenarios at $20k/10%: reward x h=0.25 (launch inside the hold is a quarter of
// lifetime odds) and reward at the P25 if-launches value. All counts cross-checked against
// an independent Python re-implementation (0 mismatches on the 48-row board).
// FIX 27 Nov 2026 (QA Layers A B-1 / C B1): C-6 revert removes shift-defi (SKIP in every
// row) — every skip count here is 1 lower than the pre-revert 49-row table.
export const VERDICT_SENSITIVITY = [
  { deposit: 1000, pool: 0.1, farm: 0, thin: 0, skip: 48, farmSingle: 0, scenario: '' },
  { deposit: 5000, pool: 0.1, farm: 0, thin: 5, skip: 43, farmSingle: 0, scenario: '' },
  { deposit: 10000, pool: 0.1, farm: 0, thin: 11, skip: 37, farmSingle: 0, scenario: '' },
  { deposit: 20000, pool: 0.1, farm: 0, thin: 19, skip: 29, farmSingle: 2, scenario: '' },
  { deposit: 20000, pool: 0.07, farm: 0, thin: 14, skip: 34, farmSingle: 0, scenario: '' },
  { deposit: 20000, pool: 0.14, farm: 0, thin: 22, skip: 26, farmSingle: 5, scenario: '' },
  { deposit: 50000, pool: 0.1, farm: 2, thin: 25, skip: 21, farmSingle: 7, scenario: '' },
  { deposit: 20000, pool: 0.1, farm: 0, thin: 4, skip: 44, farmSingle: 0, scenario: 'h=0.25' },
  { deposit: 20000, pool: 0.1, farm: 0, thin: 6, skip: 42, farmSingle: 0, scenario: 'P25 value' },
] as const;

const DAY_MS = 86_400_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

export function fmtUsd(n: number): string {
  const neg = n < 0 ? '-' : '';
  const a = Math.abs(n);
  const s = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toFixed(2);
  return `${neg}$${s}`;
}

export function fmtDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole days from listed_at to the snapshot date; null when unlisted or malformed. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null || !/^\d{4}-\d{2}-\d{2}$/.test(listedAt)) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

// ---- odds training set (spec section 3.2) ----
// Eligible categories under the house rule, excluding the 258 symbol-only rows (sub-protocols
// of tokenised parents). Label 1 if gecko_id or mcap_usd is non-null, else 0. Base rate 0.3557.

const WRAPPED_CATS: ReadonlySet<string> = new Set([
  'CEX', 'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'Staking Pool', 'Stablecoin Wrapper',
]);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCH_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function oddsEligibleCategory(p: SnapshotProtocol): boolean {
  if (p.category !== null && WRAPPED_CATS.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCH_NAMES.some((n) => p.name.startsWith(n))) return false;
  return true;
}

export function oddsLabel(p: SnapshotProtocol): number | null {
  if (p.gecko_id !== null || p.mcap_usd !== null) return 1;
  if (p.symbol !== null) return null;
  return 0;
}

export interface OddsTraining {
  shares: Map<string, readonly [number, number]>;
  baseRate: number;
  n: number;
}

/** Category token shares (k tokenised / n total) over the 298-row odds training set. */
export function oddsTraining(snapshot: Snapshot): OddsTraining {
  const rows = snapshot.protocols.filter((p) => oddsEligibleCategory(p) && oddsLabel(p) !== null);
  const counts = new Map<string, [number, number]>();
  let tokenised = 0;
  for (const p of rows) {
    const y = oddsLabel(p)!;
    tokenised += y;
    const key = p.category ?? 'Other';
    const c = counts.get(key) ?? [0, 0];
    c[0] += y;
    c[1] += 1;
    counts.set(key, c);
  }
  return { shares: counts, baseRate: tokenised / rows.length, n: rows.length };
}

/** The runtime shares must match the frozen table (sealed snapshot: they cannot differ). */
export function verifyOddsTraining(t: OddsTraining): string | null {
  if (t.n !== 298) return `odds training set has ${t.n} rows, expected 298`;
  if (Math.abs(t.baseRate - ODDS_BASE_RATE_FROZEN) > 1e-12) return `odds base rate ${t.baseRate} != frozen ${ODDS_BASE_RATE_FROZEN}`;
  for (const [cat, frozen] of Object.entries(FROZEN_OSHARES)) {
    const got = t.shares.get(cat);
    if (got === undefined || got[0] !== frozen[0] || got[1] !== frozen[1]) {
      return `odds share mismatch for ${cat}: got ${got === undefined ? 'none' : got.join('/')}, frozen ${frozen.join('/')}`;
    }
  }
  for (const cat of t.shares.keys()) {
    if (!(cat in FROZEN_OSHARES)) return `odds training set has unexpected category ${cat}`;
  }
  return null;
}

// ---- pricing ----

export interface PricedRow {
  sizeMult: number;
  peerMult: number;
  peerN: number;
  growthMult: number;
  maturityMult: number;
  age: number | null;
  ifLaunches: number;
  catShare: number;
  odds: number;
}

export function priceProtocol(p: SnapshotProtocol, asOf: string, oddsT: OddsTraining): PricedRow {
  const age = ageDays(asOf, p.listed_at);
  const growthClamped = clamp(p.change_7d ?? 0, -50, 100);
  const growthMult = 1 + (growthClamped / 100) * GROWTH_WEIGHT;
  const ageForModel = age ?? 180;
  const maturityMult = 0.55 + (Math.min(Math.max(ageForModel, 0), 1460) / 1460) * 0.45;
  const sizeMult = clamp(Math.exp(VALUE_INTERCEPT) * Math.pow(p.tvl_usd, VALUE_SLOPE - 1), 0.01, 1.5);
  const [peerMult, peerN] = PEERS[p.category ?? 'Other'] ?? [1.0, 0];
  const ifLaunches = p.tvl_usd <= 0
    ? 1
    : Math.max(1, Math.round(p.tvl_usd * sizeMult * peerMult * growthMult * maturityMult));
  const kn = oddsT.shares.get(p.category ?? 'Other');
  const catShare = kn === undefined ? oddsT.baseRate : (kn[0] + 10 * oddsT.baseRate) / (kn[1] + 10);
  const ageYears = Math.min(ageForModel, 1825) / 365;
  const oddsGrowth = growthClamped / 100;
  // R4.1 (P1): the age_unknown indicator. A null listed_at is not "180 days old" for odds
  // purposes — undated protocols record a token 79% of the time (27/34) vs 30% for dated
  // rows, so the missingness itself carries the signal (exp(2.5151) ~= 12.4x odds). The
  // value model's 180-day maturity stand-in is untouched (tested separately, rejected).
  const ageUnknown = age === null ? 1 : 0;
  const logit = ODDS_BETA[0] + ODDS_BETA[1] * ageYears + ODDS_BETA[2] * catShare + ODDS_BETA[3] * oddsGrowth + ODDS_BETA[4] * ageUnknown;
  const odds = 1 / (1 + Math.exp(-clamp(logit, -30, 30)));
  return { sizeMult, peerMult, peerN, growthMult, maturityMult, age, ifLaunches, catShare, odds };
}

// ---- farmer economics (spec section 5) ----

export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export function farmHours(holdDays: number): number {
  const weeks = Math.max(1, Math.round(holdDays / 7));
  return (50 + 10 * weeks) / 60;
}

/**
 * The chain the plan actually deposits on (R4.1, P2 E4): the farmer chooses the cheapest
 * chain the protocol runs on, not DefiLlama's list order. Any non-Ethereum chain prices at
 * $1/tx; Ethereum-only protocols price at $8/tx. R4 priced gas on chains[0], which charged
 * e.g. saturn $32 (Ethereum first of 3 chains) although it also runs on Monad/Binance.
 */
export function depositChain(p: SnapshotProtocol): string {
  for (const c of p.chains) {
    if (!c.toLowerCase().includes('ethereum')) return c;
  }
  return p.chains.length > 0 ? p.chains[0]! : '';
}

export function gasPerTx(p: SnapshotProtocol): number {
  return depositChain(p).toLowerCase().includes('ethereum') ? 8 : 1;
}

export interface FarmEcon {
  holdDays: number;
  hours: number;
  gasUsd: number;
  dragUsd: number;
  costUsd: number;
  rewardUsd: number;
  farmerEv: number;
  netPerHour: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
  // Horizon scenario (P2): the reward at h=0.25 — a launch inside the hold worth a quarter
  // of the lifetime odds — and its net/hour. The headline EV is lifetime-odds EV, not
  // hold-window EV; the hold is at most 17 days (27 Nov -> 14 Dec deadline).
  horizonEv: number;
  horizonNetPerHour: number;
  // Value-uncertainty scenario (P2): the reward at the P25 if-launches value (x0.378) and
  // its net/hour. Every FARM verdict is point-estimate-fragile if it disappears at its P25.
  p25Ev: number;
  p25NetPerHour: number;
  // Extended-perps claim-only line (P2 E1): existing points holders only (6 Nov snapshot).
  // Null on every other row. The claim costs one transaction's gas; the new-farmer econ
  // above it is $0 / SKIP (a deposit now earns zero XTEN).
  claimEvUsd: number | null;
  claimNetPerHourUsd: number | null;
}

export function farmEcon(p: SnapshotProtocol, asOf: string, ifLaunches: number, odds: number, pElig: number, deposit: number, poolShare: number): FarmEcon {
  const holdDays = holdDaysFor(ageDays(asOf, p.listed_at));
  const hours = farmHours(holdDays);
  // R4.1 (P2 E4): 6 transactions (approval + deposit + claim + exit + at least one
  // swap/bridge/compound), priced on the plan's deposit chain — not 4 tx on chains[0].
  const gasUsd = GAS_TX_COUNT * gasPerTx(p);
  const drag = YIELD_CATS.has(p.category ?? '') ? 0 : 0.03;
  const dragUsd = deposit * drag * holdDays / 365;
  const costUsd = gasUsd + dragUsd;
  const share = Math.min(deposit / p.tvl_usd, 0.005);
  const rewardUsd = odds * pElig * (ifLaunches * poolShare * share);
  const farmerEv = rewardUsd - costUsd;
  const netPerHour = farmerEv / hours;
  const horizonEv = rewardUsd * HORIZON_H - costUsd;
  const p25Ev = rewardUsd * Math.exp(RANGE_Q25) - costUsd;
  // R4.1 (P2 E1): extended-perps conflated two different people in one row. A new farmer's
  // true EV is $0 - $0 = $0 (the points snapshot closed 6 Nov 2026; a deposit earns zero
  // XTEN), so the row is SKIP. The existing-holder claim survives as a separate line below.
  if (p.slug === 'extended-perps') {
    const claimEv = rewardUsd - gasPerTx(p);
    // FIX 27 Nov 2026 (QA Layer A m-4): a claim is one transaction (~10 min of work),
    // not the 1.5 h active time of a 30-day hold that no longer applies. Dividing the
    // one-tx claim by 1.5 h understated its hourly rate ~9x and mixed two time bases.
    // The /h figure below is per hour of claim work (10 min), and every rendering of
    // it must say "~10 min, one transaction" — never "over 1.50 h active".
    const claimHours = 10 / 60;
    return {
      holdDays, hours, gasUsd: 0, dragUsd: 0, costUsd: 0, rewardUsd: 0,
      farmerEv: 0, netPerHour: 0, verdict: 'SKIP',
      horizonEv: 0, horizonNetPerHour: 0, p25Ev: 0, p25NetPerHour: 0,
      claimEvUsd: round2(claimEv), claimNetPerHourUsd: round2(claimEv / claimHours),
    };
  }
  // R4.1 (P2): dual FARM gate — net/hour >= $25 AND total EV >= $100. At $20,000/10% no
  // row clears $100 (best is exponent, $52.32), so FARM is 0 there; the count is reported
  // honestly with the single-gate count (2) beside it. Never soften the gate to keep a
  // green number.
  const verdict = netPerHour >= FARM_THRESHOLD_PER_HOUR && farmerEv >= FARM_MIN_TOTAL_EV_USD ? 'FARM' : farmerEv > 0 ? 'THIN' : 'SKIP';
  return {
    holdDays, hours, gasUsd, dragUsd, costUsd, rewardUsd, farmerEv, netPerHour, verdict,
    horizonEv, horizonNetPerHour: horizonEv / hours,
    p25Ev, p25NetPerHour: p25Ev / hours,
    claimEvUsd: null, claimNetPerHourUsd: null,
  };
}

// ---- farm plans ----
// A plan is 8 dated steps for eligible rows (a monitoring plan, not a deposit plan, where the
// row has no retail path), and 4 steps for demoted rows explaining why the premise is closed.
// Every step carries WHEN + action + $ cost + time. No wash trading, no sybil, no spam, no
// unsafe approvals, no promised airdrop: the plan nets to dollars per hour or says why not.

export interface PlanStep {
  when: string;
  step: string;
  cost: string;
  time: string;
}

function stepText(s: PlanStep): string {
  let out = `${s.when} — ${s.step} Cost: ${s.cost}. Time: ${s.time}.`;
  if (out.length > 600) out = `${out.slice(0, 597)}...`;
  if (out.length < 20) out = `${out} Keep a written log of the wallet, dates and transactions.`;
  return out;
}

function actionFor(p: SnapshotProtocol, deposit: number): string {
  const c = (p.category ?? '').toLowerCase();
  const dep = `$${deposit.toLocaleString('en-US')}`;
  // R4.1 (P2 E4): the plan deposits on the cheapest chain (depositChain), not chains[0].
  const chain = depositChain(p) === '' ? 'its main chain' : depositChain(p);
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Lend ${dep} USDC in ${p.name}'s main market on ${chain} and keep the loan position open`;
  if (c.includes('dex')) return `Provide ${dep} of liquidity in ${p.name}'s main pool on ${chain} and keep the position open`;
  if (c.includes('yield') || c.includes('leveraged farm') || c.includes('farm')) return `Deposit ${dep} USDC into ${p.name}'s main vault on ${chain} and hold the vault shares`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit ${dep} USDC into a ${p.name} vault on ${chain} and hold the vault shares`;
  if (c.includes('basis')) return `Deposit ${dep} USDC into ${p.name}'s basis vault on ${chain} and hold the position`;
  if (c.includes('derivative') || c.includes('perpetual')) return `Deposit ${dep} USDC as margin on ${p.name} and open one small hedged position`;
  if (c.includes('prediction')) return `Fund ${dep} on ${p.name} and take one small market position`;
  if (c.includes('rwa')) return `Mint ${dep} of ${p.name}'s yield-bearing asset on ${chain} and hold it`;
  if (c.includes('restak')) return `Restake ${dep} of the liquid staking token through ${p.name} on ${chain}`;
  if (c.includes('insurance')) return `Buy ${dep} of cover from ${p.name} on ${chain} and keep the policy`;
  return `Deposit ${dep} USDC into ${p.name}'s main product on ${chain} and keep the position open`;
}


// Plan dates are anchored to the 27 Nov 2026 retrieval, not the 14 Nov snapshot:
// Day 0 is the retrieval date, and every exit is capped at the 14 Dec 2026 deadline
// (a hold that would end past the deadline exits by the deadline instead).
const PLAN_DAY0 = '27 Nov 2026';
const PLAN_DAY1 = '28 Nov 2026';
const PLAN_DEADLINE = '14 Dec 2026';
const PLAN_DAY0_MS = Date.parse('2026-11-27T00:00:00Z');
const PLAN_DEADLINE_MS = Date.parse('2026-12-14T00:00:00Z');

// Per-row monitoring facts for SKIP rows whose points premise changed after the audit
// (QA M-02): the generic monitoring template cannot state them.
const MONITOR_NOTE: Readonly<Record<string, string>> = {
  'veda': 'No Veda-run points season is open as of 13 Nov 2026 (web3wagmi guide): Veda Points ran in seasons from 2024, and the live incentives sit with partners - ether.fi membership points on Liquid vaults, Kraken/MetaMask yield - not with Veda.',
  'nado-spot': 'Nado Points ended 12 Nov 2026 - balances are final and nothing more accrues; weekly cash rewards continue but name no token conversion.',
};

// Per-row deposit facts for FARM/THIN rows (QA M-03): the surviving row of a
// same-program pair must say so in its own plan, not only in the overlap note.
const DEPOSIT_NOTE: Readonly<Record<string, string>> = {
  'project-0': ' This is the same mrgnLend points program as the marginfi-lending row: one deposit, one points balance - do not farm both rows.',
};

// Per-row lockup facts (R4.1, P2 E3): firelight unstaking takes 30-60 days, so a deposit
// made 27 Nov cannot exit before ~27 Dec 2026-26 Jan 2027 — past the 14 Dec deadline.
const LOCKUP_NOTE: Readonly<Record<string, string>> = {
  'firelight': ' Unstaking takes 30–60 days (cover launched 6 Oct 2026): a deposit made 27 Nov cannot exit before ~27 Dec 2026–26 Jan 2027, past the 14 Dec deadline — any deposit here is locked past the deadline.',
};

// Do-not-farm-both-legs lines (R4.1, P2 E5): the same underlying capital / points pool
// counted twice. Same pattern as project-0's DEPOSIT_NOTE above — farm at most one leg.
// Applied to the deposit step of FARM/THIN rows and to step 1 of SKIP / tier-E plans.
const BOTH_LEGS_NOTE: Readonly<Record<string, string>> = {
  'symbiotic': ' Mellow Core is Symbiotic\u2019s flagship LRT layer — farming both symbiotic and mellow-core is one exposure twice; farm at most one leg.',
  'mellow-core': ' Mellow Core is Symbiotic\u2019s flagship LRT layer — farming both mellow-core and symbiotic is one exposure twice; farm at most one leg.',
  'lagoon': ' Tulipa and Gami curate on Lagoon rails — farming lagoon plus tulipa-capital or gami-labs double-counts the same vaults; farm at most one leg.',
  'tulipa-capital': ' Tulipa curates on Lagoon — do not farm both tulipa-capital and lagoon on the same capital.',
  'gami-labs': ' Gami curates on Lagoon/Upshift rails — do not farm both gami-labs and lagoon on the same capital.',
  'veda': ' Nonce Capital curates ether.fi Liquid vaults on Veda infrastructure — do not farm both veda and nonce-capital on the same capital.',
  'nonce-capital': ' Nonce Capital curates ether.fi Liquid vaults on Veda infrastructure — do not farm both nonce-capital and veda on the same capital.',
  'steakhouse-financial': ' Makina hosts Steakhouse Financial Machines and 3f runs an x Steakhouse vault — do not farm steakhouse-financial plus makina or 3f on the same capital.',
  'makina': ' Makina hosts Steakhouse Financial Machines — do not farm both makina and steakhouse-financial on the same capital.',
  '3f': ' 3f runs an x Steakhouse vault — do not farm both 3f and steakhouse-financial on the same capital.',
  // FIX 27 Nov 2026 (QA Layer A m-1): stellar-defi-hub is part of Sentora — one exposure.
  'stellar-defi-hub': ' Stellar DeFi Hub is part of Sentora — do not farm both stellar-defi-hub and sentora-curator on the same capital.',
  'sentora-curator': ' Stellar DeFi Hub is part of Sentora — do not farm both sentora-curator and stellar-defi-hub on the same capital.',
};

export function farmPlan(p: SnapshotProtocol, asOf: string, econ: FarmEcon, verdict: string, tier: string, eligible: boolean, exclusionReason: string | null): PlanStep[] {
  const gas = `$${gasPerTx(p).toFixed(0)}`;
  const dep = DEFAULT_DEPOSIT_USD;
  const hold = econ.holdDays;
  const weeks = Math.max(1, Math.round(hold / 7));
  const uncappedExitMs = PLAN_DAY0_MS + hold * DAY_MS;
  const exitMs = Math.min(uncappedExitMs, PLAN_DEADLINE_MS);
  const fmtHuman = (ms: number): string => {
    const d = new Date(ms);
    return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  };
  const exitDate = fmtHuman(exitMs);
  const capped = exitMs < uncappedExitMs;
  const uncappedDate = fmtHuman(uncappedExitMs);
  const exitWhen = capped ? `Exit by ${PLAN_DEADLINE}` : `Day ${hold} · ${exitDate}`;
  const exitTvl = fmtUsd(p.tvl_usd * 0.75);
  const budget = `gas ${fmtUsd(econ.gasUsd)} + capital drag ${fmtUsd(econ.dragUsd)} = ${fmtUsd(econ.costUsd)}; expected drop ${fmtUsd(econ.rewardUsd)}, net ${fmtUsd(econ.farmerEv)} (${fmtUsd(econ.netPerHour)}/h)`;
  if (!eligible) {
    const fact = exclusionReason !== null && exclusionReason.includes(':') ? exclusionReason.slice(exclusionReason.indexOf(':') + 1).trim() : (exclusionReason ?? 'a token already trades');
    return [
      { when: 'Day 0', step: `Do not farm ${p.name} for a first token: ${fact}. The premise is closed, not pending.`, cost: '$0', time: '10 min' },
      { when: 'Day 0', step: `What already trades: ${fact}. Any message promising a first ${p.name} token is a wrong thesis, not an opportunity.`, cost: '$0', time: '10 min' },
      { when: 'Ongoing', step: `Do not connect a wallet to any link claiming a ${p.name} airdrop; verify only on the protocol's own channels.`, cost: '$0', time: '5 min' },
      { when: 'Before 14 Dec 2026', step: `Re-check ${p.name}'s own token page once before the deadline; this row stays demoted unless the token fact itself changes.`, cost: '$0', time: '10 min' },
    ];
  }
  if (tier === 'E') {
    return [
      { when: 'Day 0', step: `Do not deposit into ${p.name}: it is institutional / permissioned only, with no retail farm path. This row is priced for its token value, not farmed.${BOTH_LEGS_NOTE[p.slug] ?? ''}`, cost: '$0', time: '10 min' },
      { when: 'Day 0', step: `Read ${p.name}'s own docs and points page; if no public program exists, there is no position to take.`, cost: '$0', time: '15 min' },
      { when: 'Weekly', step: `Check once a week whether ${p.name} opened a public program or a permissionless vault; log the date of each check.`, cost: '$0', time: '10 min / week' },
      { when: 'Any day', step: `Leave it alone if nothing public opens: a private fund does not become farmable by waiting. Expected drop ${fmtUsd(econ.rewardUsd)}, net ${fmtUsd(econ.farmerEv)} at a $${dep.toLocaleString('en-US')} deposit.`, cost: '$0', time: '5 min' },
      { when: 'Day 30', step: `Re-price ${p.name}: if a public program opens, re-run the farm math before depositing anything.`, cost: '$0', time: '10 min' },
      { when: 'Day 30', step: `Budget if a path ever opens: ${budget}. No airdrop is promised.`, cost: '$0', time: '5 min' },
      { when: 'Ongoing', step: `Never pay to claim and never approve an unlimited spend for ${p.name}; only the protocol's own published contract counts.`, cost: '$0', time: '5 min' },
      { when: 'After exit', step: `Log the wallet, dates and checks for ${p.name}. If no token launches, the return on a position like this is the position's own yield minus cost.`, cost: '$0', time: '5 min' },
    ];
  }
  if (tier === 'F') {
    return [
      { when: 'Day 0', step: `Do not farm ${p.name} for a token: it has no token by design and never will be one. The network is the product.`, cost: '$0', time: '10 min' },
      { when: 'Day 0', step: `Use ${p.name} only for what it is built for; a token thesis here is vacuous, not early.`, cost: '$0', time: '10 min' },
      { when: 'Weekly', step: `No points program exists to check. Any "Lightning token" claim is false on its face.`, cost: '$0', time: '5 min / week' },
      { when: 'Any day', step: `Do not send funds to any contract claiming to be a ${p.name} token sale or airdrop.`, cost: '$0', time: '5 min' },
      { when: 'Day 30', step: `Nothing to re-price: expected drop ${fmtUsd(econ.rewardUsd)}, net ${fmtUsd(econ.farmerEv)}. The row stays SKIP.`, cost: '$0', time: '5 min' },
      { when: 'Day 30', step: `Budget for reference only: ${budget}.`, cost: '$0', time: '5 min' },
      { when: 'Ongoing', step: `Keep a written log of the checks so the decision is auditable.`, cost: '$0', time: '5 min' },
      { when: 'After exit', step: `Close the file: no token can ever launch, so no farm plan can ever apply.`, cost: '$0', time: '5 min' },
    ];
  }
  // QA M-01: extended-perps is a claim/signing plan, not a deposit plan. Extended Points
  // were counted in a final snapshot taken 6 Nov 2026, so a deposit now earns zero XTEN;
  // the only live action is signing the Community Distribution Terms by 08:30 UTC 29 Nov
  // (first batch; window closes 31 Dec 2026) and claiming from 29 Nov.
  if (p.slug === 'extended-perps') {
    return [
      { when: `Day 0 · ${PLAN_DAY0}`, step: `Do not deposit for XTEN: Extended Points were counted in a final snapshot taken 6 Nov 2026, so a deposit now earns zero XTEN. Only a positive points balance in that snapshot qualifies.`, cost: '$0', time: '10 min' },
      { when: `Day 0 · ${PLAN_DAY0}`, step: `Open the Extended app and check whether your wallet held a positive points balance in the 6 Nov snapshot; if the balance is zero, there is nothing to claim.`, cost: '$0', time: '10 min' },
      { when: 'By 08:30 UTC 29 Nov 2026', step: `Sign the Community Distribution Terms inside the Extended app (Agree & Continue, sign with your wallet) before 08:30 UTC 29 Nov to join the first XTEN transfer batch.`, cost: '$0', time: '10 min' },
      { when: '29 Nov 2026', step: `First XTEN batch distributes from 29 Nov; check the app for the transfer. Unsigned allocations move to the Ecosystem Fund after the signing window closes 31 Dec 2026.`, cost: '$0', time: '10 min' },
      { when: '30 Nov 2026', step: `XTEN TGE 30 Nov; XTEN/USDC spot opens 15:00 UTC. Do not pay anyone to claim - any message asking you to send funds to receive XTEN is a scam.`, cost: '$0', time: '10 min' },
      { when: `Exit by ${PLAN_DEADLINE}`, step: `Close out by the 14 Dec 2026 deadline: sell or hold the claimed XTEN on your own thesis. The position's Day ${hold} exit (${uncappedDate}) falls past the deadline.`, cost: `gas ${gas}`, time: '20 min' },
      { when: `Exit by ${PLAN_DEADLINE}`, step: `Budget: claiming costs one transaction's gas only - no deposit, no capital drag. Existing points holders only (6 Nov snapshot): expected claim ${fmtUsd(econ.claimEvUsd ?? 0)} for one transaction, ~10 min of work (net ${fmtUsd(econ.claimNetPerHourUsd ?? 0)}/h of claim time — not over the 1.50 h farm active time, which does not apply to a claim). A new deposit earns zero XTEN — new-farmer EV $0 — so do not deposit to chase it.`, cost: `gas ${gas}`, time: `~10 min (one transaction)` },
      { when: 'After exit', step: `Log the wallet, dates and every transaction for ${p.name}. No airdrop is promised beyond the signed terms: if the terms were never signed, there is nothing to receive.`, cost: '$0', time: '5 min' },
    ];
  }
  // QA M-05: SKIP rows (tiers A-D) get a monitoring plan, not a deposit plan with its
  // deposit step negated - no deposit, no "confirm accruing", no "withdraw the deposit".
  if (verdict === 'SKIP') {
    return [
      { when: `Day 0 · ${PLAN_DAY0}`, step: `Do not deposit $${dep.toLocaleString('en-US')} into ${p.name} at the stated terms: the expected drop ${fmtUsd(econ.rewardUsd)} is below the ${fmtUsd(econ.costUsd)} cost, net ${fmtUsd(econ.farmerEv)} (${fmtUsd(econ.netPerHour)}/h). This row is SKIP - monitor it instead of farming it.${LOCKUP_NOTE[p.slug] ?? ''}${BOTH_LEGS_NOTE[p.slug] ?? ''}`, cost: '$0', time: '10 min' },
      { when: `Day 0 · ${PLAN_DAY0}`, step: MONITOR_NOTE[p.slug] ?? `Read ${p.name}'s own docs and points page; if no public points program exists, there is no position to take and nothing accrues.`, cost: '$0', time: '15 min' },
      { when: `Day 1 · ${PLAN_DAY1}`, step: `Confirm ${p.name}'s own app shows the program status you expect; save the page or announcement link with its date.`, cost: '$0', time: '10 min' },
      { when: `Weekly ×${weeks}`, step: `Check once a week whether ${p.name} opened or changed a points program or announced a token; log the date of each check.`, cost: '$0', time: '10 min / week' },
      { when: 'Any day', step: `Leave it alone if nothing changes: a row that does not pay at $20,000 does not become farmable by waiting. Re-price before acting if the program or the deposit changes.`, cost: '$0', time: '5 min' },
      { when: `Exit by ${PLAN_DEADLINE}`, step: `Close the watch by the 14 Dec 2026 deadline: if no program opened, there is no position to withdraw and nothing to claim.`, cost: '$0', time: '10 min' },
      { when: `Exit by ${PLAN_DEADLINE}`, step: `Budget: ${budget}. Verdict SKIP at a $${dep.toLocaleString('en-US')} deposit and a 10% pool share; re-price before acting if either changes.`, cost: fmtUsd(econ.costUsd), time: `${econ.hours.toFixed(2)} h active` },
      { when: 'After exit', step: `Log the dates and checks for ${p.name}. No airdrop is promised and no deposit was made, so there is nothing to unwind.`, cost: '$0', time: '5 min' },
    ];
  }
  // FARM / THIN deposit plan (tiers A-D). QA M-06: the Day-1 "points accruing" step and
  // the weekly / exit-trigger points clauses apply only to tiers A/B, which have a live
  // points program by definition; tiers C/D have none to accrue.
  const hasLivePoints = tier === 'A' || tier === 'B';
  const depositAction = actionFor(p, dep);
  const depositStep: PlanStep = { when: `Day 0 · ${PLAN_DAY0}`, step: `${depositAction}.${DEPOSIT_NOTE[p.slug] ?? ''}${LOCKUP_NOTE[p.slug] ?? ''}${BOTH_LEGS_NOTE[p.slug] ?? ''}`, cost: `gas ${gas} + $${dep.toLocaleString('en-US')} capital (returned at exit)`, time: '15 min' };
  const day1Step: PlanStep = hasLivePoints
    ? { when: `Day 1 · ${PLAN_DAY1}`, step: `Confirm the position shows in ${p.name}'s own app and points or rewards are accruing; save the transaction hash.`, cost: '$0', time: '10 min' }
    : { when: `Day 1 · ${PLAN_DAY1}`, step: `Confirm the position shows in ${p.name}'s own app; note there is no points program to accrue - the position earns its own yield only. Save the transaction hash.`, cost: '$0', time: '10 min' };
  const weeklyStep: PlanStep = hasLivePoints
    ? { when: `Weekly ×${weeks}`, step: `Check the position and points once a week; compound or top up only if ${p.name}'s own page shows the action earns points.`, cost: '$0', time: '10 min / week' }
    : { when: `Weekly ×${weeks}`, step: `Check the position once a week; there is no points program to track, so judge the position on its own yield.`, cost: '$0', time: '10 min / week' };
  // FIX 27 Nov 2026 (QA Layer A M-1): Exponent has announced no token, no TGE date and
  // no claim page (MEXC blog 18 Nov 2026). The live return is PARTNER incentives, not
  // Exponent-native points: OnRe Growth Vault $10k + 2.5x OnRe Points, onycSOL $20k/month
  // SOL + 4x OnRe Points (the $200k+ v2 campaign ended Jun 2026). The generic "points
  // are accruing" steps above would mislead a reader into expecting Exponent points.
  if (p.slug === 'exponent-yield-exchange') {
    day1Step.step = `Confirm the position shows in Exponent Yield Exchange's own app. Do NOT expect Exponent-native points: Exponent has announced no token, no TGE date and no claim page — the live return is partner OnRe incentives (OnRe Growth Vault $10k + 2.5x OnRe Points; onycSOL $20k/month SOL + 4x OnRe Points). The token EV is speculative and unconfirmed; only the partner incentives are evidenced. Save the transaction hash.`;
    weeklyStep.step = `Check the position and the OnRe partner incentives once a week; compound or top up only if Exponent's own page or the OnRe program shows the action still earns partner incentives. Do not top up on the expectation of Exponent-native points — none are evidenced.`;
  }
  // FIX 27 Nov 2026 (QA Layer A M-2): a prediction-market position earns NO yield — the
  // generic "the position earns its own yield only" line was template text pasted onto a
  // market position. This is a trading position, not a passive deposit, and no points
  // program exists to accrue. Anchors: predict.fun prices a Polymarket token at 2% by
  // 31 Dec 2026 / 7% by 30 Jun 2027, far below the 79.5% lifetime model odds; Bloomberg
  // (Oct 2026) reports an IPO as the alternative to a token.
  if (p.slug === 'polymarket-international') {
    day1Step.step = `Confirm the position shows in Polymarket's own app. There is no points program to accrue, and a prediction-market position earns no yield — this is a trading position with market risk, not a passive deposit. Save the transaction hash.`;
    weeklyStep.step = `Check the position once a week; judge it as a trade, not a yield farm. Anchors: predict.fun prices a Polymarket token at 2% by 31 Dec 2026 and 7% by 30 Jun 2027, far below this board's 79.5% lifetime model odds; Bloomberg (Oct 2026) reports an IPO as the alternative to a token launch. Most of the $20,000 stays undeployed unless you size a further position deliberately.`;
  }
  const exitTrigger = p.slug === 'exponent-yield-exchange'
    ? `Leave early if ${p.name} TVL falls 25% below ${exitTvl}, if the OnRe partner incentives end, or if an exploit is reported: withdraw in one transaction.`
    : hasLivePoints
    ? `Leave early if ${p.name} TVL falls 25% below ${exitTvl}, if the points program ends, or if an exploit is reported: withdraw in one transaction.`
    : `Leave early if ${p.name} TVL falls 25% below ${exitTvl} or if an exploit is reported: withdraw in one transaction.`;
  const cappedNote = capped ? ` The Day ${hold} exit (${uncappedDate}) falls past the 14 Dec 2026 deadline, so exit by the deadline instead.` : '';
  return [
    { when: `Day 0 · ${PLAN_DAY0}`, step: `Open a fresh wallet holding only the farm funds; keep the seed phrase offline and never share it.`, cost: '$0', time: '10 min' },
    depositStep,
    day1Step,
    weeklyStep,
    { when: 'Any day', step: exitTrigger, cost: `gas ${gas}`, time: '20 min' },
    { when: exitWhen, step: `Withdraw the full deposit and claim any reward only from the link ${p.name} itself publishes; never pay to claim.${cappedNote}`, cost: `gas ${gas}`, time: '20 min' },
    { when: exitWhen, step: `Budget: ${budget}. Verdict ${verdict} at a $${dep.toLocaleString('en-US')} deposit and a 10% pool share; re-price before acting if either changes.`, cost: fmtUsd(econ.costUsd), time: `${econ.hours.toFixed(2)} h active` },
    { when: 'After exit', step: p.slug === 'polymarket-international' ? `Log the wallet, dates and every transaction for ${p.name}. No airdrop is promised: if no token launches, a prediction-market position earns no yield — the return is only what the market position itself pays out, minus the ${fmtUsd(econ.costUsd)} cost.` : `Log the wallet, dates and every transaction for ${p.name}. No airdrop is promised: if no token launches, the return is the position's own yield minus the ${fmtUsd(econ.costUsd)} cost.`, cost: '$0', time: '5 min' },
  ];
}


// ---- board ----

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  is_watchlist: boolean;
  token_status: string;
  confidence: number;
  exclusion_reason: string | null;
  implied_if_launches_usd: number;
  token_odds: number;
  implied_expected_usd: number;
  // Gate field (RULES.txt / competition.yaml / starter): the ranked value, always equal
  // to implied_expected_usd. The board carries both names so the gate reads its own field
  // and the model keeps its own (FIX 27 Nov 2026, QA Layer C BLOCKER F1).
  implied_value_usd: number;
  p25_usd: number;
  p75_usd: number;
  farmer_ev_usd: number;
  net_per_hour_usd: number;
  // R4.1 (P2): P25 net/h and EV (reward at the P25 if-launches value), horizon net/h and EV
  // (reward x h=0.25 — the launch-inside-the-hold scenario), and the extended-perps
  // existing-holder claim-only line (null on every other row; the board EV there is $0).
  p25_net_per_hour_usd: number;
  p25_ev_usd: number;
  horizon_net_per_hour_usd: number;
  horizon_ev_usd: number;
  claim_only_ev_usd: number | null;
  claim_only_net_per_hour_usd: number | null;
  verdict: string;
  eligibility_tier: string;
  p_elig: number;
  farm_cost_usd: number;
  farm_hours: number;
  expected_reward_usd: number;
  thin_peer: boolean;
  peer_n: number;
  rank_lo: number;
  rank_hi: number;
  rank_median: number;
  timing_flag: string | null;
  overlap_note: string | null;
  multipliers: { size: number; peer: number; growth: number; maturity: number; odds: number };
  farm_steps: string[];
  plan: PlanStep[];
}

export interface BuildInput {
  snapshot: Snapshot;
  classification: ClassificationEntry[];
  rankRanges: Record<string, readonly [number, number, number]>;
}

export function buildBoard(input: BuildInput): BoardRow[] {
  const { snapshot, classification, rankRanges } = input;
  const oddsT = oddsTraining(snapshot);
  const verify = verifyOddsTraining(oddsT);
  if (verify !== null) throw new SnapshotError(`odds training verification failed: ${verify}`);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const rows: BoardRow[] = [];
  for (const entry of classification) {
    const p = bySlug.get(entry.slug);
    if (p === undefined) throw new SnapshotError(`classification slug ${entry.slug} is not in the snapshot`);
    const priced = priceProtocol(p, snapshot.as_of, oddsT);
    const eligible = entry.exclusion_reason === null;
    const [pElig, tier] = eligible ? (P_ELIG[entry.slug] ?? [0.25, 'D']) : [0, '-'];
    // No eligible slug is missing from P_ELIG after the 27 Nov 2026 C-6 revert
    // (shift-defi, the one default-D row, is demoted again); the default stays only
    // as a guard for a future classification edit.
    let tokenOdds = 0;
    let expected = 1;
    let p25 = 1;
    let p75 = 1;
    let econ: FarmEcon;
    if (eligible) {
      tokenOdds = priced.odds;
      expected = Math.max(1, Math.round(priced.ifLaunches * priced.odds));
      p25 = Math.max(1, Math.round(priced.ifLaunches * Math.exp(RANGE_Q25) * priced.odds));
      p75 = Math.max(1, Math.round(priced.ifLaunches * Math.exp(RANGE_Q75) * priced.odds));
      econ = farmEcon(p, snapshot.as_of, priced.ifLaunches, priced.odds, pElig, DEFAULT_DEPOSIT_USD, POOL_SHARE_DEFAULT);
    } else {
      econ = {
        holdDays: 0, hours: 0,
        gasUsd: 0, dragUsd: 0, costUsd: 0, rewardUsd: 0, farmerEv: 0, netPerHour: 0, verdict: 'SKIP',
        horizonEv: 0, horizonNetPerHour: 0, p25Ev: 0, p25NetPerHour: 0,
        claimEvUsd: null, claimNetPerHourUsd: null,
      };
    }
    const [rankLo, rankHi, rankMed] = rankRanges[entry.slug] ?? [0, 0, 0];
    const plan = farmPlan(p, snapshot.as_of, econ, econ.verdict, tier, eligible, entry.exclusion_reason);
    rows.push({
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: priced.age,
      is_watchlist: entry.is_watchlist,
      token_status: entry.token_status,
      confidence: entry.confidence,
      exclusion_reason: entry.exclusion_reason,
      implied_if_launches_usd: priced.ifLaunches,
      token_odds: round4(tokenOdds),
      implied_expected_usd: expected,
      implied_value_usd: expected,
      p25_usd: p25,
      p75_usd: p75,
      farmer_ev_usd: round2(econ.farmerEv),
      net_per_hour_usd: round2(econ.netPerHour),
      p25_net_per_hour_usd: round2(econ.p25NetPerHour),
      p25_ev_usd: round2(econ.p25Ev),
      horizon_net_per_hour_usd: round2(econ.horizonNetPerHour),
      horizon_ev_usd: round2(econ.horizonEv),
      claim_only_ev_usd: econ.claimEvUsd,
      claim_only_net_per_hour_usd: econ.claimNetPerHourUsd,
      verdict: econ.verdict,
      eligibility_tier: tier,
      p_elig: pElig,
      farm_cost_usd: round2(econ.costUsd),
      farm_hours: round2(econ.hours),
      expected_reward_usd: round2(econ.rewardUsd),
      thin_peer: priced.peerN < 5,
      peer_n: priced.peerN,
      rank_lo: rankLo,
      rank_hi: rankHi,
      rank_median: rankMed,
      timing_flag: TIMING[entry.slug] ?? null,
      overlap_note: OVERLAP[entry.slug] ?? null,
      multipliers: {
        size: round4(priced.sizeMult), peer: round4(priced.peerMult),
        growth: round4(priced.growthMult), maturity: round4(priced.maturityMult),
        odds: round4(tokenOdds),
      },
      farm_steps: plan.map(stepText),
      plan,
    });
  }
  const bySlugCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const eligRows = rows.filter((r) => r.exclusion_reason === null)
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.implied_if_launches_usd - a.implied_if_launches_usd || bySlugCmp(a.slug, b.slug));
  const demRows = rows.filter((r) => r.exclusion_reason !== null)
    .sort((a, b) => b.implied_if_launches_usd - a.implied_if_launches_usd || bySlugCmp(a.slug, b.slug));
  const ordered = [...eligRows, ...demRows];
  ordered.forEach((r, i) => { r.rank = i + 1; });
  return ordered;
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses ${missing.length} watchlist slug(s): ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value`;
  }
  const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!snapSlugs.has(r.slug)) return `${r.slug} is not in the snapshot`;
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has no name`;
    // The gate reads implied_value_usd, so the gate field is what gets validated here
    // (FIX 27 Nov 2026, QA Layer C BLOCKER F1): it must be a positive whole dollar amount
    // and must equal the model's own implied_expected_usd on every row.
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.implied_value_usd !== r.implied_expected_usd) {
      return `${r.slug} has implied_value_usd ${r.implied_value_usd} but implied_expected_usd ${r.implied_expected_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/**
 * Independent re-derivation: re-price every row from its stored inputs (TVL, growth, age,
 * category) using only the frozen constants, and compare whole-dollar expected values with
 * the board. The dashboard runs the same check in the page (see app.js recomputeBoard).
 */
export function recomputeMismatches(board: BoardRow[], snapshot: Snapshot): number {
  const oddsT = oddsTraining(snapshot);
  let bad = 0;
  for (const row of board) {
    // Age is re-derived from the stored age_days (the snapshot date is fixed); growth and
    // category come from the row itself, so this checks the arithmetic, not the inputs.
    const growthClamped = clamp(row.change_7d ?? 0, -50, 100);
    const growthMult = 1 + (growthClamped / 100) * GROWTH_WEIGHT;
    const ageForModel = row.age_days ?? 180;
    const maturityMult = 0.55 + (Math.min(Math.max(ageForModel, 0), 1460) / 1460) * 0.45;
    const sizeMult = clamp(Math.exp(VALUE_INTERCEPT) * Math.pow(row.tvl_usd, VALUE_SLOPE - 1), 0.01, 1.5);
    const [peerMult] = PEERS[row.category ?? 'Other'] ?? [1.0, 0];
    const ifl = row.tvl_usd <= 0 ? 1 : Math.max(1, Math.round(row.tvl_usd * sizeMult * peerMult * growthMult * maturityMult));
    if (ifl !== row.implied_if_launches_usd) { bad++; continue; }
    if (row.exclusion_reason === null) {
      const kn = oddsT.shares.get(row.category ?? 'Other');
      const catShare = kn === undefined ? oddsT.baseRate : (kn[0] + 10 * oddsT.baseRate) / (kn[1] + 10);
      const ageYears = Math.min(ageForModel, 1825) / 365;
      const ageUnknown = row.age_days === null ? 1 : 0;
      const logit = ODDS_BETA[0] + ODDS_BETA[1] * ageYears + ODDS_BETA[2] * catShare + ODDS_BETA[3] * (growthClamped / 100) + ODDS_BETA[4] * ageUnknown;
      const odds = 1 / (1 + Math.exp(-clamp(logit, -30, 30)));
      if (Math.max(1, Math.round(ifl * odds)) !== row.implied_expected_usd) bad++;
    } else if (row.implied_expected_usd !== 1) {
      bad++;
    }
    // Gate-field parity: implied_value_usd must equal implied_expected_usd on every row.
    if (row.implied_value_usd !== row.implied_expected_usd) bad++;
  }
  return bad;
}

// ---- runtime bootstrap rank ranges (R4.1, P0) ----
// R4 shipped lib/data/rank-ranges.json — 200 bootstrap resamples, seed 20261127, script-
// generated, 0% authored, 499 counted lines. R4.1 computes the same ranges at runtime in
// this file and the JSON is deleted. Same method as the deleted file: per resample, resample
// the 88 clean value comps with replacement and refit the size curve + peers; resample the
// 298 odds rows with replacement and refit the logistic (fold-internal shares, ridge 1);
// rebuild the rank-only board; record every slug's rank. Ranges are the q05 / q95 / median
// of the 200 recorded ranks (linear-interpolation quantiles, as in numpy). The resampling
// RNG is mulberry32 seeded 20261127 — a different stream from the numpy PCG64 that made the
// deleted file, so the ranges agree with it within bootstrap sampling noise (a few places
// on stable rows), not bit-for-bit; the build report records the measured max deviation.
// The bootstrap is deterministic (seeded RNG, no clock, no I/O) and runs in ~1 s.

/** Deterministic seeded PRNG (mulberry32). Same stream in the Python cross-check. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** R4's median convention: the UPPER median, sorted[n//2] — not the averaged median. */
export function upperMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}

/** Linear-interpolation quantile over an already-sorted array (numpy's method). */
export function quantileSorted(sorted: number[], p: number): number {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

export interface ValueFit {
  intercept: number;
  slope: number;
  peers: Map<string, readonly [number, number]>;
}

/** The clean value comps: mcap > 0, TVL > 0, non-wrapped category (same filter as R4). */
export function cleanComps(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && !(p.category !== null && WRAPPED_CATS.has(p.category)),
  );
}

/** OLS log(mcap) ~ log(TVL) + per-category peer multiples on a comp list. */
export function fitValueComps(comps: SnapshotProtocol[]): ValueFit {
  const xs = comps.map((p) => Math.log(p.tvl_usd));
  const ys = comps.map((p) => Math.log(p.mcap_usd!));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    sxx += (xs[i]! - mx) * (xs[i]! - mx);
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = my - slope * mx;
  const byCat = new Map<string, number[]>();
  for (const p of comps) {
    const r = Math.log(p.mcap_usd!) - (intercept + slope * Math.log(p.tvl_usd));
    const key = p.category ?? 'Other';
    const arr = byCat.get(key) ?? [];
    arr.push(r);
    byCat.set(key, arr);
  }
  const peers = new Map<string, readonly [number, number]>();
  for (const [cat, rs] of byCat) {
    const f = clamp(Math.exp((rs.length / (rs.length + PEER_SHRINK_K)) * upperMedian(rs)), 0.3, 2.5);
    peers.set(cat, [Math.round(f * 1e4) / 1e4, rs.length]);
  }
  return { intercept, slope, peers };
}

/** Solve A x = b by Gaussian elimination with partial pivoting (small dense system). */
export function solveLinear(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[piv]![col]!)) piv = r;
    if (piv !== col) {
      [a[col], a[piv]] = [a[piv]!, a[col]!];
      [b[col], b[piv]] = [b[piv]!, b[col]!];
    }
    const diag = a[col]![col]!;
    if (diag === 0) continue;
    for (let r = col + 1; r < n; r++) {
      const f = a[r]![col]! / diag;
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r]![c] = a[r]![c]! - f * a[col]![c]!;
      b[r] = b[r]! - f * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]!;
    for (let c = r + 1; c < n; c++) s -= a[r]![c]! * x[c]!;
    x[r] = a[r]![r]! === 0 ? 0 : s / a[r]![r]!;
  }
  return x;
}

/**
 * Ridge logistic IRLS, lambda=1, <=60 iterations, tol 1e-8 — the same fitting protocol as
 * the Python reference (r4-build.py). The intercept is unpenalised (H[0][0] -= lambda).
 */
export function irlsFit(xRows: readonly (readonly number[])[], y: readonly number[], lam = 1): number[] {
  const k = xRows[0]!.length;
  let beta = new Array<number>(k).fill(0);
  for (let iter = 0; iter < 60; iter++) {
    const mu = xRows.map((row) => {
      let z = 0;
      for (let j = 0; j < k; j++) z += row[j]! * beta[j]!;
      return 1 / (1 + Math.exp(-clamp(z, -30, 30)));
    });
    const h: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const g = new Array<number>(k).fill(0);
    for (let i = 0; i < xRows.length; i++) {
      const w = mu[i]! * (1 - mu[i]!) + 1e-9;
      const row = xRows[i]!;
      for (let a = 0; a < k; a++) {
        g[a] = g[a]! + row[a]! * (y[i]! - mu[i]!);
        for (let b = 0; b < k; b++) h[a]![b] = h[a]![b]! + w * row[a]! * row[b]!;
      }
    }
    for (let j = 0; j < k; j++) {
      h[j]![j] = h[j]![j]! + lam;
      g[j] = g[j]! - lam * beta[j]!;
    }
    h[0]![0] = h[0]![0]! - lam;
    g[0] = g[0]! + lam * beta[0]!;
    const step = solveLinear(h, g);
    let maxStep = 0;
    for (let j = 0; j < k; j++) {
      beta[j] = beta[j]! + step[j]!;
      maxStep = Math.max(maxStep, Math.abs(step[j]!));
    }
    if (maxStep < 1e-8) break;
  }
  return beta;
}

/** The 5 odds features for one protocol under a given share table / base rate. */
export function oddsFeatures(p: SnapshotProtocol, asOf: string, shares: Map<string, readonly [number, number]>, baseRate: number): readonly [number, number, number, number, number] {
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? 180;
  const kn = shares.get(p.category ?? 'Other');
  const catShare = kn === undefined ? baseRate : (kn[0] + 10 * baseRate) / (kn[1] + 10);
  const growth = clamp(p.change_7d ?? 0, -50, 100) / 100;
  return [1, Math.min(ageForModel, 1825) / 365, catShare, growth, age === null ? 1 : 0];
}

/** Category token shares + base rate over an odds-row pool. */
export function oddsShares(rows: readonly (readonly [SnapshotProtocol, number])[]): { shares: Map<string, readonly [number, number]>; baseRate: number } {
  const counts = new Map<string, [number, number]>();
  let tokenised = 0;
  for (const [p, y] of rows) {
    tokenised += y;
    const key = p.category ?? 'Other';
    const c = counts.get(key) ?? [0, 0];
    c[0] += y;
    c[1] += 1;
    counts.set(key, c);
  }
  return { shares: counts, baseRate: rows.length === 0 ? 0 : tokenised / rows.length };
}

/**
 * Bootstrap rank ranges, computed at runtime. Returns [rank_lo, rank_hi, rank_median]
 * (q05, q95, q50 of the recorded ranks) per slug. Deterministic for a fixed seed.
 */
export function bootstrapRankRanges(
  snapshot: Snapshot,
  classification: ClassificationEntry[],
  bootN = 200,
  seed = 20261127,
): Record<string, readonly [number, number, number]> {
  const comps = cleanComps(snapshot);
  const oddsRows: (readonly [SnapshotProtocol, number])[] = snapshot.protocols
    .filter((p) => oddsEligibleCategory(p) && oddsLabel(p) !== null)
    .map((p) => [p, oddsLabel(p)!] as const);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const ranks = new Map<string, number[]>();
  for (const e of classification) ranks.set(e.slug, []);
  const rng = mulberry32(seed);
  const bySlugCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  for (let b = 0; b < bootN; b++) {
    // Resample clean comps -> refit the size curve + peers.
    const compsB: SnapshotProtocol[] = [];
    for (let i = 0; i < comps.length; i++) compsB.push(comps[Math.floor(rng() * comps.length)]!);
    const vfit = fitValueComps(compsB);
    // Resample odds rows -> refit the logistic (shares + base rate from the resample).
    const rowsB: (readonly [SnapshotProtocol, number])[] = [];
    for (let i = 0; i < oddsRows.length; i++) rowsB.push(oddsRows[Math.floor(rng() * oddsRows.length)]!);
    const { shares, baseRate } = oddsShares(rowsB);
    const beta = irlsFit(rowsB.map(([p]) => oddsFeatures(p, snapshot.as_of, shares, baseRate)), rowsB.map(([, y]) => y));
    // Rank-only board under the refits.
    const scored: { slug: string; exp: number; ifl: number; elig: boolean }[] = [];
    for (const e of classification) {
      const p = bySlug.get(e.slug)!;
      const age = ageDays(snapshot.as_of, p.listed_at);
      const growthClamped = clamp(p.change_7d ?? 0, -50, 100);
      const growthMult = 1 + (growthClamped / 100) * GROWTH_WEIGHT;
      const ageForModel = age ?? 180;
      const maturityMult = 0.55 + (Math.min(Math.max(ageForModel, 0), 1460) / 1460) * 0.45;
      const sizeMult = clamp(Math.exp(vfit.intercept) * Math.pow(p.tvl_usd, vfit.slope - 1), 0.01, 1.5);
      const [peerMult] = vfit.peers.get(p.category ?? 'Other') ?? [1.0, 0];
      const ifl = p.tvl_usd <= 0 ? 1 : Math.max(1, Math.round(p.tvl_usd * sizeMult * peerMult * growthMult * maturityMult));
      let exp = 1;
      if (e.exclusion_reason === null) {
        const feats = oddsFeatures(p, snapshot.as_of, shares, baseRate);
        let z = 0;
        for (let j = 0; j < 5; j++) z += feats[j]! * beta[j]!;
        const odds = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
        exp = Math.max(1, Math.round(ifl * odds));
      }
      scored.push({ slug: p.slug, exp, ifl, elig: e.exclusion_reason === null });
    }
    const eligRows = scored.filter((r) => r.elig)
      .sort((a, b) => b.exp - a.exp || b.ifl - a.ifl || bySlugCmp(a.slug, b.slug));
    const demRows = scored.filter((r) => !r.elig)
      .sort((a, b) => b.ifl - a.ifl || bySlugCmp(a.slug, b.slug));
    [...eligRows, ...demRows].forEach((r, i) => ranks.get(r.slug)!.push(i + 1));
  }
  const out: Record<string, readonly [number, number, number]> = {};
  for (const [slug, rs] of ranks) {
    const s = [...rs].sort((a, b) => a - b);
    out[slug] = [
      Math.floor(quantileSorted(s, 0.05)),
      Math.floor(quantileSorted(s, 0.95)),
      Math.floor(quantileSorted(s, 0.5)),
    ];
  }
  return out;
}

/**
 * FARM / THIN / SKIP counts among the ELIGIBLE rows at one deposit / pool setting,
 * recomputed from the snapshot with the model's own priceProtocol + farmEcon (dual gate
 * included; the extended-perps new-farmer $0 rule applies at every deposit). Used by
 * main.ts for the dashboard's multi-deposit strip; the frozen VERDICT_SENSITIVITY table
 * must agree with these counts at the shared settings.
 */
export function tierVerdictCounts(snapshot: Snapshot, classification: ClassificationEntry[], deposit: number, poolShare: number): { farm: number; thin: number; skip: number } {
  const oddsT = oddsTraining(snapshot);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  let farm = 0;
  let thin = 0;
  let skip = 0;
  for (const entry of classification) {
    if (entry.exclusion_reason !== null) continue;
    const p = bySlug.get(entry.slug)!;
    const priced = priceProtocol(p, snapshot.as_of, oddsT);
    const [pElig] = P_ELIG[entry.slug] ?? [0.25, 'D'];
    const econ = farmEcon(p, snapshot.as_of, priced.ifLaunches, priced.odds, pElig, deposit, poolShare);
    if (econ.verdict === 'FARM') farm++;
    else if (econ.verdict === 'THIN') thin++;
    else skip++;
  }
  return { farm, thin, skip };
}

/** The 758-protocol ledger: every protocol in exactly one group. */
export function ledger(snapshot: Snapshot, board: BoardRow[]): { label: string; count: number }[] {
  const ranked = new Set(board.map((r) => r.slug));
  const rest = snapshot.protocols.filter((p) => !ranked.has(p.slug));
  const state = (p: SnapshotProtocol): string => {
    if (p.mcap_usd !== null) return 'records a market cap';
    if (p.gecko_id !== null) return 'records a Gecko id, no market cap';
    if (p.symbol !== null) return 'records a symbol only';
    return 'fully pre-token';
  };
  const counts = new Map<string, number>();
  for (const p of rest) counts.set(state(p), (counts.get(state(p)) ?? 0) + 1);
  const rankedWatchlist = board.filter((r) => r.is_watchlist).length;
  const rankedEarly = board.length - rankedWatchlist;
  return [
    { label: 'Ranked · watchlist', count: rankedWatchlist },
    { label: 'Ranked · early (below floor / off-watchlist)', count: rankedEarly },
    { label: 'Unranked · records a market cap', count: counts.get('records a market cap') ?? 0 },
    { label: 'Unranked · Gecko id, no market cap', count: counts.get('records a Gecko id, no market cap') ?? 0 },
    { label: 'Unranked · symbol only', count: counts.get('records a symbol only') ?? 0 },
    { label: 'Unranked · fully pre-token', count: counts.get('fully pre-token') ?? 0 },
  ];
}

/** The dashboard's whole dataset as one script: window.RADAR = {...}; no fetch, no network. */
export function dataScript(data: unknown): string {
  return `window.RADAR=${JSON.stringify(data)};\n`;
}
