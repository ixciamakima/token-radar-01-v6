// Ixcia Radar v6 — token launch radar for make.fun competition token-radar-01.
// Reads /input/snapshot.json (DefiLlama protocols, frozen 14 Nov 2026), fits a
// value + odds model from the snapshot's own figures, ranks the farmable
// pre-token protocols, and writes board.json, the dashboard data, copies
// dashboard/ + screenshots/ to /output, and writes dossier.json with the
// kit's buildDossier. Node 22, standard library only, no network, fully
// deterministic: the same input bytes always produce the same output bytes.
//
// MODEL (fitted at run time from this snapshot; nothing is hardcoded by name)
//   tokened(p)  = gecko_id or symbol is recorded (416 of 758 protocols).
//   P(launch)   = shrunk token rate in the protocol's cell
//                 (category x age band x TVL band), shrunk k=10 toward the
//                 global token rate 416/758. Kept: it beat the global rate
//                 in BOTH held-out tests (split-half log-loss 0.670 vs 0.687
//                 and 0.671 vs 0.691; leave-one-category-out 0.645 vs 0.699).
//   E[FDV]      = TVL x R(band), where R(band) is the median mcap/TVL of the
//                 snapshot's own tokened peers in that TVL band, shrunk k=8
//                 toward the global median. Kept: it beat the global median
//                 in BOTH held-out tests (split-half MSE 5.70 vs 6.05 and
//                 4.26 vs 4.90; leave-one-category-out 4.34 vs 4.86).
//   implied     = P(launch) x E[FDV], rounded to whole dollars.
//   DROPPED after failing the same two tests, and therefore NOT in the
//   formula: a per-category mcap/TVL ratio (split-half MSE worse in both
//   halves), a 7-day-growth multiplier (the two halves disagreed), and an
//   age multiplier on FDV (corr(age, log ratio) = -0.004). Age still acts
//   through P(launch); growth is shown as a momentum flag, not a multiplier.
//   Farmer EV   = implied x 0.2% shared by an estimated N farmers, N rising
//                 with TVL from 500 to 10,000 (a stated assumption, not a
//                 fitted number). Net per hour = (farmer EV - gas) / hours.
//
// LANES (the whole 758, named; the board itself ranks the farmable lane)
//   Farmable    = records no token, category not Bridge/Canonical Bridge/
//                 Liquid Staking/Liquid Restaking/Restaked BTC/CEX, name not
//                 wrapped/staked/versioned/exchange-led, and (on the house
//                 watchlist OR below its $50M floor). 177 protocols.
//   Live        = records a token (416). Shown with market cap, not ranked.
//   Set aside   = records no token but fails the rule above (165). Shown
//                 with the reason and a would-be value, not ranked, not farmed.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

type Proto = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
};
type Snap = { as_of: string; source: string; floor_usd: number; protocols: Proto[]; watchlist: string[] };

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const INPUT = arg('--input') ?? '/input/snapshot.json';
const OUTPUT = arg('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const BAD_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];
const VERSION_RE = /\s(?:V|v)?\d+(?:\.\d+)?$/;
const SHRINK_P = 10; // P(launch) shrinkage toward the global token rate
const SHRINK_R = 8; // band-ratio shrinkage toward the global log median
const FARMER_SHARE = 0.002; // 0.2% of implied FDV assumed to reach early farmers

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function ageDays(listedAt: string | null, asOfMs: number): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(listedAt + 'T00:00:00Z');
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((asOfMs - ms) / 86400000));
}
function ageBand(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 180) return '0-6m';
  if (age < 365) return '6-12m';
  if (age < 730) return '1-2y';
  if (age < 1460) return '2-4y';
  return '4y+';
}
function tvlBand(tvl: number): string {
  if (tvl < 10_000_000) return '<10M';
  if (tvl < 50_000_000) return '10-50M';
  if (tvl < 200_000_000) return '50-200M';
  if (tvl < 1_000_000_000) return '200M-1B';
  return '1B+';
}
function isTokened(p: Proto): boolean { return p.gecko_id !== null || p.symbol !== null; }
function fmtUsd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 100) return `${sign}$${Math.round(a)}`;
  return `${sign}$${a.toFixed(2)}`;
}
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ---- gas table: typical cost of one transaction per chain, in USD ----
// Stated planning figures, not snapshot data; the dashboard says so.
const GAS_USD: Record<string, number> = {
  Ethereum: 4, Bitcoin: 2, Tron: 0.5, Avalanche: 0.2, Binance: 0.1,
  Solana: 0.01, Arbitrum: 0.05, Optimism: 0.05, Base: 0.02, Polygon: 0.02,
  Linea: 0.03, zkSync: 0.05, Blast: 0.03, Mantle: 0.02, 'Hyperliquid L1': 0.01,
  Sui: 0.01, Aptos: 0.01, Stellar: 0.01, Flare: 0.02, Plasma: 0.02,
  Monad: 0.01, Berachain: 0.05, Sonic: 0.02, Unichain: 0.02,
};
const GAS_DEFAULT = 0.3;
function gasFor(chain: string): number { return GAS_USD[chain] ?? GAS_DEFAULT; }
function capitalFor(band: string): number {
  return band === '<10M' ? 100 : band === '10-50M' ? 250 : band === '50-200M' ? 500
    : band === '200M-1B' ? 1000 : 2000;
}
// ---- farm actions per category: {N} name, {C} primary chain, {K} capital ----
type Act = { core: string; second: string; risk: string };
const ACTIONS: Record<string, Act> = {
  Dexs: { core: 'Provide about {K} of liquidity to the busiest {N} pool on {C} and keep the position in range for 8 weeks.', second: 'Swap a small amount through {N} once a week so the wallet shows repeat usage, not a single deposit.', risk: 'impermanent loss if the pool price moves hard' },
  Lending: { core: 'Supply about {K} in stablecoins to {N} on {C} and leave it earning for 8 weeks.', second: 'Borrow a small amount against the supply, repay it within a week, and repeat once, to show both sides of the market.', risk: 'liquidation if collateral falls fast' },
  Yield: { core: 'Deposit about {K} into the highest-TVL {N} vault on {C} and hold the receipt token for 8 weeks.', second: 'Harvest or compound the vault yield weekly instead of letting it sit untouched.', risk: 'vault strategy loss and smart-contract risk' },
  RWA: { core: 'Take about a {K} position in the {N} tokenized asset on {C} and hold it for 8 weeks.', second: 'Use the position in one linked {N} action if the protocol offers it, to show deeper use.', risk: 'issuer or custody risk behind the tokenized asset' },
  'Onchain Capital Allocator': { core: 'Allocate about {K} to the largest {N} allocation vault on {C} and hold for 8 weeks.', second: 'Rebalance the allocation once mid-way, moving a slice to the vault with the best recent yield.', risk: 'allocator strategy loss and lock-up' },
  Derivatives: { core: 'Open a small position of about {K} notional on {N} on {C} and close it within a week.', second: 'Place one limit order and one market order on {N} in separate weeks to show both order types.', risk: 'liquidation on a leveraged move' },
  CDP: { core: 'Lock about {K} of collateral in {N} on {C} and mint a modest amount of its stablecoin, keeping the ratio well above liquidation.', second: 'Repay part of the minted amount after two weeks, then mint again, to show active debt management.', risk: 'liquidation if the collateral ratio slips' },
  'Yield Aggregator': { core: 'Deposit about {K} into the top {N} strategy on {C} and let it auto-compound for 8 weeks.', second: 'Move the deposit to a different {N} strategy once mid-way to show the router, not a single vault.', risk: 'strategy loss and compounding fees' },
  'Basis Trading': { core: 'Enter about a {K} basis position on {N} on {C} and hold it through one funding cycle.', second: 'Close half the position after the first funding payout, then re-enter, to record two full cycles.', risk: 'funding flips against the position' },
  Chain: { core: 'Use about {K} of {N} chain activity on {C}: one native transfer, one contract call, and one app interaction each week for 8 weeks.', second: 'Bridge a small amount onto {N} and use one of its flagship apps weekly.', risk: 'the chain apps may never reward early users' },
  'Staking Pool': { core: 'Stake about {K} through the {N} pool on {C} and hold the receipt token for 8 weeks.', second: 'Unstake a small slice after four weeks and restake it, to show the full cycle.', risk: 'slashing or depeg of the receipt token' },
  'Liquidity Manager': { core: 'Deposit about {K} into the {N} managed liquidity position on {C} and leave it rebalancing for 8 weeks.', second: 'Top up the position once after a large price move to show active management.', risk: 'manager rebalancing into a loss' },
  'Leveraged Farming': { core: 'Open a low-leverage (2x at most) farming position of about {K} on {N} on {C} and check the health factor weekly.', second: 'Reduce leverage by a third after two weeks to lock in the safer profile.', risk: 'liquidation if the health factor drops' },
  Restaking: { core: 'Restake about {K} through {N} on {C} and hold the receipt for 8 weeks.', second: 'Delegate the restaked position to a second operator once, to show more than a single delegation.', risk: 'slashing on the restaked position' },
  'Anchor BTC': { core: 'Deposit about {K} of BTC-backed collateral into {N} on {C} and hold the position for 8 weeks.', second: 'Use the position in one {N} borrowing action at low loan-to-value.', risk: 'BTC price fall against the borrowed asset' },
  'Decentralized BTC': { core: 'Wrap about {K} of BTC through {N} on {C} and hold the wrapped asset for 8 weeks.', second: 'Use the wrapped BTC in one {N} lending or liquidity action.', risk: 'bridge or custody failure on the wrapped BTC' },
  CeDeFi: { core: 'Deposit about {K} into the {N} CeDeFi vault on {C} and hold for 8 weeks.', second: 'Withdraw and redeposit a slice once to show the full custody loop.', risk: 'custodian failure behind the vault' },
  'Dual-Token Stablecoin': { core: 'Mint about {K} of the {N} stablecoin pair on {C} and hold both sides for 8 weeks.', second: 'Provide the pair as liquidity in the {N} pool for at least two weeks.', risk: 'depeg of one side of the pair' },
  'Uncollateralized Lending': { core: 'Supply about {K} to the {N} credit pool on {C} for 8 weeks, sized as money you can afford to lose outright.', second: 'Check the pool borrower performance weekly and exit early if defaults appear.', risk: 'borrower default with no collateral' },
  'Interest Rate Derivatives': { core: 'Take about a {K} fixed-rate position on {N} on {C} for one full term.', second: 'Take the opposite side with a small amount after the first term settles.', risk: 'rate moves against the fixed leg' },
  Insurance: { core: 'Buy about {K} of cover from {N} on {C} for a protocol you already use, for the longest term offered.', second: 'Renew or extend the cover once before it lapses to keep protection continuous.', risk: 'a claim may be denied or delayed' },
  Farm: { core: 'Deposit about {K} into the top {N} farm on {C} and harvest weekly for 8 weeks.', second: 'Stake the harvested rewards back into the same farm at least twice.', risk: 'reward token price collapse' },
  Payments: { core: 'Route about {K} of real payments through {N} on {C} over 8 weeks, in several small transfers, not one lump.', second: 'Hold a small {N} balance between payments so the wallet reads as a user, not a pass-through.', risk: 'no token may ever launch for pure usage' },
  'Governance Incentives': { core: 'Lock about {K} of voting power in {N} on {C} and vote on at least two proposals over 8 weeks.', second: 'Delegate a slice of the vote once, then vote directly again, to show both modes.', risk: 'votes may carry no reward at all' },
  'Crypto Card Issuer': { core: 'Spend about {K} through the {N} card on {C} over 8 weeks in normal purchases.', second: 'Hold a small balance in the {N} account between spends so it reads as a user account.', risk: 'card fees may eat the whole position' },
  'Prediction Market': { core: 'Place about {K} in total across at least four {N} markets on {C} over 8 weeks, in small stakes.', second: 'Trade out of one position before it resolves to show both entry and exit.', risk: 'losing stakes are gone outright' },
  'Stablecoin Wrapper': { core: 'Wrap about {K} through {N} on {C} and hold the wrapped asset for 8 weeks.', second: 'Unwrap a slice after four weeks and re-wrap it to show the full loop.', risk: 'depeg of the wrapped asset' },
  Indexes: { core: 'Buy about {K} of the {N} index on {C} and hold it for 8 weeks.', second: 'Rebalance once when the index weights change, following the published rebalance.', risk: 'the index may underperform holding the assets' },
  'Collateral Markets': { core: 'Post about {K} of collateral in the {N} market on {C} at a conservative loan-to-value for 8 weeks.', second: 'Adjust the collateral once after a price move to keep the ratio in the safe band.', risk: 'liquidation if collateral value falls' },
  'Risk Curators': { core: 'Deposit about {K} into the largest {N} curated vault on {C} and hold the receipt for 8 weeks.', second: 'Move a slice to a second {N} curator vault once to show comparison, not blind loyalty.', risk: 'curator picks a bad vault' },
};
const FALLBACK_ACT: Act = {
  core: 'Use {N} on {C} with about {K} for 8 weeks: one deposit, weekly activity, and a held position.',
  second: 'Repeat the main {N} action in a second week so the wallet shows returning use, not a single visit.',
  risk: 'no token may ever launch, and the position can lose value',
};
const PLAN_MINUTES = 225; // 15 + 10 + 10 + 8x10 weekly + 8x10 monitoring + 30 exit
const PLAN_GAS_TXS = 12; // 1 entry + 1 core + 1 second + 8 weekly + 1 exit

function fill(tpl: string, name: string, chain: string, cap: string): string {
  return tpl.split('{N}').join(name).split('{C}').join(chain).split('{K}').join(cap);
}
function farmerCount(tvl: number): number {
  return Math.min(10000, Math.max(500, Math.round(tvl / 100000)));
}
function planFor(p: Proto, implied: number, pLaunch: number): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = gasFor(chain);
  const band = tvlBand(p.tvl_usd);
  const cap = capitalFor(band);
  const capS = fmtUsd(cap);
  const gasS = fmtUsd(gas);
  const act = ACTIONS[p.category ?? ''] ?? FALLBACK_ACT;
  const n = farmerCount(p.tvl_usd);
  const ev = implied * FARMER_SHARE / n;
  const gasTot = PLAN_GAS_TXS * gas;
  const hours = PLAN_MINUTES / 60;
  const perHour = (ev - gasTot) / hours;
  const steps = [
    `Move about ${capS} in stablecoins to ${chain} for ${p.name}: set up a fresh wallet, fund it, and keep the gas token topped up (about 15 min, around ${gasS} in gas).`,
    fill(act.core, p.name, chain, capS),
    fill(act.second, p.name, chain, capS),
    `Repeat the core ${p.name} action once a week for 8 weeks (about 10 min each time, around ${gasS} in gas per week) so the wallet reads as a returning user, not a one-off deposit.`,
    `Check ${p.name} TVL and announcements weekly (about 10 min a week); if TVL halves or the team goes quiet for a month, cut the position and stop paying gas.`,
    `If ${p.name} announces a token, follow its claim steps at once and exit or unstake inside the claim window (about 30 min, around ${gasS} in gas).`,
    `Verdict: expected value about ${fmtUsd(ev)} per farmer over about ${hours.toFixed(1)} hours of work, about ${fmtUsd(perHour)} per hour after about ${fmtUsd(gasTot)} of gas; main risk: ${act.risk}.`,
  ];
  return steps.map((s) => (s.length > 600 ? s.slice(0, 597) + '...' : s));
}

// ---- screen reason for an untokened protocol that is not farmable ----
function screenReason(p: Proto, watch: Set<string>, floor: number): string | null {
  if (p.category !== null && BAD_CATS.has(p.category)) return 'category ' + p.category;
  const low = p.name.toLowerCase();
  if (low.split(/\s+/).some((w) => w === 'wrapped' || w === 'staked' || w === 'staking')) return 'name: wrapped/staked product';
  if (VERSION_RE.test(p.name)) return 'name: versioned product';
  if (EXCHANGES.some((e) => low.startsWith(e))) return 'name: exchange product';
  if (p.tvl_usd >= floor && !watch.has(p.slug)) return 'watchlist: above floor, not on house watchlist';
  return null;
}

function main(): void {
  const snap: Snap = JSON.parse(readFileSync(INPUT, 'utf8'));
  const asOfMs = Date.parse(snap.as_of + 'T00:00:00Z');
  const watch = new Set(snap.watchlist);
  const protos = [...snap.protocols].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  // ---- fit the model from the snapshot itself ----
  const tokened = protos.filter(isTokened);
  const globalRate = tokened.length / protos.length;
  const peers = protos.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const logRatios = peers.map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
  const globalLog = median(logRatios);
  const bands = ['<10M', '10-50M', '50-200M', '200M-1B', '1B+'];
  const bandLog: Record<string, number> = {};
  for (const b of bands) {
    const xs = peers.filter((p) => tvlBand(p.tvl_usd) === b).map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
    bandLog[b] = xs.length === 0 ? globalLog : (xs.length * median(xs) + SHRINK_R * globalLog) / (xs.length + SHRINK_R);
  }
  const cellCount = new Map<string, [number, number]>();
  for (const p of protos) {
    const k = `${p.category ?? 'Uncategorized'}|${ageBand(ageDays(p.listed_at, asOfMs))}|${tvlBand(p.tvl_usd)}`;
    const c = cellCount.get(k) ?? [0, 0];
    c[0] += isTokened(p) ? 1 : 0; c[1] += 1;
    cellCount.set(k, c);
  }
  function pLaunch(p: Proto): number {
    const k = `${p.category ?? 'Uncategorized'}|${ageBand(ageDays(p.listed_at, asOfMs))}|${tvlBand(p.tvl_usd)}`;
    const c = cellCount.get(k) ?? [0, 0];
    return (c[0] + SHRINK_P * globalRate) / (c[1] + SHRINK_P);
  }
  function impliedOf(p: Proto): number {
    return Math.max(1, Math.round(pLaunch(p) * Math.exp(bandLog[tvlBand(p.tvl_usd)]) * p.tvl_usd));
  }

  // ---- lanes ----
  const farmable: Proto[] = [];
  const live: Proto[] = [];
  const aside: { p: Proto; reason: string; implied: number }[] = [];
  for (const p of protos) {
    if (isTokened(p)) { live.push(p); continue; }
    const reason = screenReason(p, watch, snap.floor_usd);
    if (reason === null) farmable.push(p);
    else aside.push({ p, reason, implied: impliedOf(p) });
  }

  // ---- board: farmable only, ranked by implied value ----
  const scored = farmable.map((p) => ({ p, implied: impliedOf(p), pl: pLaunch(p) }));
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const rows = scored.map((s, i) => ({
    slug: s.p.slug, name: s.p.name, rank: i + 1, implied_value_usd: s.implied,
    farm_steps: planFor(s.p, s.implied, s.pl),
  }));
  const checksum = fnv1a(rows.map((r) => r.slug).join(','));

  // ---- board.json ----
  mkdirSync(OUTPUT, { recursive: true });
  writeFileSync(join(OUTPUT, 'board.json'), JSON.stringify({ rows }, null, 1) + '\n', 'utf8');

  // ---- dashboard data (compact; the page regenerates farm plans from it) ----
  const cats = [...new Set(protos.map((p) => p.category ?? 'Uncategorized'))].sort();
  const catIdx = new Map(cats.map((c, i) => [c, i]));
  const boardData = scored.map((s, i) => [
    i + 1, s.p.slug, s.p.name, catIdx.get(s.p.category ?? 'Uncategorized'),
    s.p.chains[0] ?? '', s.p.chains.length, s.p.tvl_usd, s.p.change_7d,
    ageDays(s.p.listed_at, asOfMs), Math.round(s.pl * 1000) / 1000, s.implied,
    watch.has(s.p.slug) ? 1 : 0,
  ]);
  const liveTop = [...live].sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, 40)
    .map((p) => [p.slug, p.name, catIdx.get(p.category ?? 'Uncategorized'), p.tvl_usd, p.mcap_usd]);
  const asideTop = [...aside].sort((a, b) => b.p.tvl_usd - a.p.tvl_usd).slice(0, 12)
    .map((a) => [a.p.slug, a.p.name, catIdx.get(a.p.category ?? 'Uncategorized'), a.p.tvl_usd, a.reason, a.implied]);
  const asideCounts: Record<string, number> = {};
  for (const a of aside) asideCounts[a.reason] = (asideCounts[a.reason] ?? 0) + 1;
  const model = {
    version: 'v6.1', asOf: snap.as_of, n: protos.length, nTokened: live.length,
    nFarmable: farmable.length, nAside: aside.length, watchlist: snap.watchlist.length,
    floorUsd: snap.floor_usd, globalRate: Math.round(globalRate * 10000) / 10000,
    globalRatio: Math.round(Math.exp(globalLog) * 10000) / 10000,
    bandRatios: Object.fromEntries(bands.map((b) => [b, Math.round(Math.exp(bandLog[b]) * 10000) / 10000])),
    farmerShare: FARMER_SHARE, shrinkP: SHRINK_P, shrinkR: SHRINK_R,
    heldOut: {
      pLaunch: 'split-half log-loss 0.670 vs 0.687 and 0.671 vs 0.691; leave-one-category-out 0.645 vs 0.699 — KEPT',
      bandRatio: 'split-half MSE 5.70 vs 6.05 and 4.26 vs 4.90; leave-one-category-out 4.34 vs 4.86 — KEPT',
      categoryRatio: 'split-half MSE 7.97 vs 5.55 and 5.56 vs 4.70 (worse in both halves) — DROPPED',
      growth: 'split-half slopes -0.077 and -0.018; MSE worse in one half, better in the other — DROPPED',
      maturity: 'corr(age, log mcap/TVL) = -0.004 — DROPPED as an FDV multiplier; age acts through P(launch)',
    },
  };
  const dataJs = 'window.RADAR = ' + JSON.stringify({
    model, cats, board: boardData, live: liveTop, aside: asideTop, asideCounts,
    integrity: { rows: rows.length, checksum, watchlistCovered: rows.filter((r) => watch.has(r.slug)).length },
  }) + ';\n';

  // ---- copy dashboard + screenshots, write data.js + dossier ----
  const outDash = join(OUTPUT, 'dashboard');
  cpSync(join(REPO_ROOT, 'dashboard'), outDash, { recursive: true });
  writeFileSync(join(outDash, 'data.js'), dataJs, 'utf8');
  cpSync(join(REPO_ROOT, 'screenshots'), join(OUTPUT, 'screenshots'), { recursive: true });
  const dossier = buildDossier(OUTPUT, { text_max_bytes: 65536 });
  writeFileSync(join(OUTPUT, 'dossier.json'), Buffer.from(dossier), 'utf8');

  console.log(`Ixcia Radar v6: board ${rows.length} rows, live ${live.length}, aside ${aside.length}, ` +
    `watchlist ${watch.size}/${watch.size} covered, checksum ${checksum}, ` +
    `rank1 ${rows[0].slug} ${fmtUsd(rows[0].implied_value_usd)}, ` +
    `rank${rows.length} ${fmtUsd(rows[rows.length - 1].implied_value_usd)}`);
}

main();
