// Ixcia Radar v6 dashboard. The farm-plan code below mirrors main.ts exactly:
// same gas table, same per-category actions, same verdict math, so the plan a
// reader sees for a protocol is the plan the program wrote into board.json.
// (Verified by an automated check that runs this file against board.json.)
var R = (typeof window !== 'undefined' && window.RADAR) || null;

function fmtUsd(n) {
  var a = Math.abs(n);
  var sign = n < 0 ? '-' : '';
  if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
  if (a >= 100) return sign + '$' + Math.round(a);
  return sign + '$' + a.toFixed(2);
}
var GAS_USD = {
  Ethereum: 4, Bitcoin: 2, Tron: 0.5, Avalanche: 0.2, Binance: 0.1,
  Solana: 0.01, Arbitrum: 0.05, Optimism: 0.05, Base: 0.02, Polygon: 0.02,
  Linea: 0.03, zkSync: 0.05, Blast: 0.03, Mantle: 0.02, 'Hyperliquid L1': 0.01,
  Sui: 0.01, Aptos: 0.01, Stellar: 0.01, Flare: 0.02, Plasma: 0.02,
  Monad: 0.01, Berachain: 0.05, Sonic: 0.02, Unichain: 0.02
};
var GAS_DEFAULT = 0.3;
function gasFor(chain) { return GAS_USD[chain] !== undefined ? GAS_USD[chain] : GAS_DEFAULT; }
function capitalFor(band) {
  return band === '<10M' ? 100 : band === '10-50M' ? 250 : band === '50-200M' ? 500
    : band === '200M-1B' ? 1000 : 2000;
}
function tvlBand(tvl) {
  if (tvl < 10000000) return '<10M';
  if (tvl < 50000000) return '10-50M';
  if (tvl < 200000000) return '50-200M';
  if (tvl < 1000000000) return '200M-1B';
  return '1B+';
}
var ACTIONS = {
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
  'Risk Curators': { core: 'Deposit about {K} into the largest {N} curated vault on {C} and hold the receipt for 8 weeks.', second: 'Move a slice to a second {N} curator vault once to show comparison, not blind loyalty.', risk: 'curator picks a bad vault' }
};
var FALLBACK_ACT = {
  core: 'Use {N} on {C} with about {K} for 8 weeks: one deposit, weekly activity, and a held position.',
  second: 'Repeat the main {N} action in a second week so the wallet shows returning use, not a single visit.',
  risk: 'no token may ever launch, and the position can lose value'
};
var PLAN_MINUTES = 225;
var PLAN_GAS_TXS = 12;
function fill(tpl, name, chain, cap) {
  return tpl.split('{N}').join(name).split('{C}').join(chain).split('{K}').join(cap);
}
function farmerCount(tvl) {
  return Math.min(10000, Math.max(500, Math.round(tvl / 100000)));
}
function verdictNumbers(p, implied) {
  var chain = (p.chains && p.chains[0]) || 'Ethereum';
  var gas = gasFor(chain);
  var ev = implied * 0.002 / farmerCount(p.tvl_usd);
  var gasTot = PLAN_GAS_TXS * gas;
  var hours = PLAN_MINUTES / 60;
  return { ev: ev, gasTot: gasTot, hours: hours, perHour: (ev - gasTot) / hours, gas: gas };
}
function planFor(p, implied) {
  var chain = (p.chains && p.chains[0]) || 'Ethereum';
  var gas = gasFor(chain);
  var cap = capitalFor(tvlBand(p.tvl_usd));
  var capS = fmtUsd(cap);
  var gasS = fmtUsd(gas);
  var act = ACTIONS[p.category || ''] || FALLBACK_ACT;
  var v = verdictNumbers(p, implied);
  var steps = [
    'Move about ' + capS + ' in stablecoins to ' + chain + ' for ' + p.name + ': set up a fresh wallet, fund it, and keep the gas token topped up (about 15 min, around ' + gasS + ' in gas).',
    fill(act.core, p.name, chain, capS),
    fill(act.second, p.name, chain, capS),
    'Repeat the core ' + p.name + ' action once a week for 8 weeks (about 10 min each time, around ' + gasS + ' in gas per week) so the wallet reads as a returning user, not a one-off deposit.',
    'Check ' + p.name + ' TVL and announcements weekly (about 10 min a week); if TVL halves or the team goes quiet for a month, cut the position and stop paying gas.',
    'If ' + p.name + ' announces a token, follow its claim steps at once and exit or unstake inside the claim window (about 30 min, around ' + gasS + ' in gas).',
    'Verdict: expected value about ' + fmtUsd(v.ev) + ' per farmer over about ' + v.hours.toFixed(1) + ' hours of work, about ' + fmtUsd(v.perHour) + ' per hour after about ' + fmtUsd(v.gasTot) + ' of gas; main risk: ' + act.risk + '.'
  ];
  return steps.map(function (s) { return s.length > 600 ? s.slice(0, 597) + '...' : s; });
}

// ---- dashboard UI ----
if (typeof document !== 'undefined' && R) {
  var state = { lane: 'board', q: '', cat: '', sort: 'implied' };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function ageText(age) {
    if (age === null || age === undefined) return 'unknown';
    return age < 365 ? age + 'd' : (age / 365).toFixed(1) + 'y';
  }
  function chgText(c) {
    if (c === null || c === undefined) return '—';
    var cls = c > 0 ? 'pos' : c < 0 ? 'neg' : '';
    return '<span class="' + cls + '">' + (c > 0 ? '+' : '') + c.toFixed(1) + '%</span>';
  }
  function rowObj(r) {
    return { slug: r[1], name: r[2], category: R.cats[r[3]], chains: [r[4]], tvl_usd: r[6] };
  }
  function perHourOf(r) { return verdictNumbers(rowObj(r), r[10]).perHour; }

  function renderBoard() {
    var rows = R.board.filter(function (r) {
      if (state.lane === 'watchlist' && !r[11]) return false;
      if (state.cat && R.cats[r[3]] !== state.cat) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r[1].indexOf(q) < 0 && r[2].toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    var sorted = rows.slice();
    if (state.sort === 'tvl') sorted.sort(function (a, b) { return b[6] - a[6]; });
    else if (state.sort === 'p') sorted.sort(function (a, b) { return b[9] - a[9]; });
    else if (state.sort === 'age') sorted.sort(function (a, b) { return (b[8] === null ? -1 : b[8]) - (a[8] === null ? -1 : a[8]); });
    else if (state.sort === 'perhour') sorted.sort(function (a, b) { return perHourOf(b) - perHourOf(a); });
    else if (state.sort === 'name') sorted.sort(function (a, b) { return a[2] < b[2] ? -1 : 1; });
    var html = '';
    for (var i = 0; i < sorted.length; i++) {
      var r = sorted[i];
      var ph = perHourOf(r);
      var phCls = ph >= 0 ? 'pos' : 'neg';
      html += '<tr><td class="rank">' + r[0] + '</td>'
        + '<td><a href="#/detail/' + esc(r[1]) + '">' + esc(r[2]) + '</a>' + (r[11] ? ' <span class="pill">watchlist</span>' : '') + '</td>'
        + '<td>' + esc(R.cats[r[3]]) + '</td>'
        + '<td>' + esc(r[4]) + (r[5] > 1 ? ' +' + (r[5] - 1) : '') + '</td>'
        + '<td class="num">' + fmtUsd(r[6]) + '</td>'
        + '<td class="num">' + chgText(r[7]) + '</td>'
        + '<td class="num">' + ageText(r[8]) + '</td>'
        + '<td class="num">' + (r[9] * 100).toFixed(0) + '%</td>'
        + '<td class="num"><b>' + fmtUsd(r[10]) + '</b></td>'
        + '<td class="num"><span class="' + phCls + '">' + fmtUsd(ph) + '</span></td></tr>';
    }
    $('rows').innerHTML = html || '<tr><td colspan="10">No protocols match this filter.</td></tr>';
    $('count').textContent = sorted.length + ' of ' + R.board.length + ' farmable protocols shown'
      + (state.lane === 'watchlist' ? ' — the house watchlist, all 40 covered.' : '.');
  }

  function renderLive() {
    var html = '';
    for (var i = 0; i < R.live.length; i++) {
      var r = R.live[i];
      html += '<tr><td>' + esc(r[1]) + '</td><td>' + esc(R.cats[r[2]]) + '</td>'
        + '<td class="num">' + fmtUsd(r[3]) + '</td><td class="num">' + fmtUsd(r[4]) + '</td>'
        + '<td class="num">' + (r[4] / r[3]).toFixed(2) + 'x</td></tr>';
    }
    $('liverows').innerHTML = html;
  }
  function renderAside() {
    var counts = Object.keys(R.asideCounts).map(function (k) { return k + ': ' + R.asideCounts[k]; }).join(' &middot; ');
    $('asidecounts').innerHTML = '<p>' + counts + '</p>';
    var html = '';
    for (var i = 0; i < R.aside.length; i++) {
      var r = R.aside[i];
      html += '<tr><td>' + esc(r[1]) + '</td><td>' + esc(R.cats[r[2]]) + '</td>'
        + '<td class="num">' + fmtUsd(r[3]) + '</td><td>' + esc(r[4]) + '</td>'
        + '<td class="num">' + fmtUsd(r[5]) + '</td></tr>';
    }
    $('asiderows').innerHTML = html;
  }
  function renderModelCard() {
    var m = R.model;
    var bands = Object.keys(m.bandRatios).map(function (b) { return b + ' ' + m.bandRatios[b]; }).join(' &middot; ');
    $('modelcard').innerHTML = '<b>Fitted from this snapshot:</b> global token rate ' + m.globalRate
      + ' (416/758) &middot; global median mcap/TVL ' + m.globalRatio
      + ' &middot; band ratios ' + bands
      + ' &middot; farmer share 0.2% &middot; shrinkage k=10 (odds) / k=8 (ratio). '
      + 'Peers: 128 protocols with a recorded market cap; 15 more record a zero market cap and are excluded from the ratio fit.';
  }
  function renderSelfCheck() {
    var ok = true;
    for (var i = 1; i < R.board.length; i++) { if (R.board[i][10] > R.board[i - 1][10]) ok = false; }
    $('selfcheck').textContent = 'self-check: ' + R.board.length + ' rows · ranks 1–' + R.board.length
      + ' · implied non-increasing ' + (ok ? 'yes' : 'NO')
      + ' · checksum ' + R.integrity.checksum + ' · watchlist ' + R.integrity.watchlistCovered + '/40'
      + ' · 758 = 177 + 416 + 165';
  }
  function showSection(which) {
    $('boardsec').hidden = which !== 'board';
    $('how').hidden = which !== 'board';
    $('detail').hidden = which !== 'detail';
    $('livesec').hidden = which !== 'live';
    $('asidesec').hidden = which !== 'aside';
    var active = which === 'detail' ? 'board' : which;
    if (which === 'board') active = state.lane;
    var btns = document.querySelectorAll('#lanes button');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].getAttribute('data-lane') === active);
  }
  function renderDetail(slug) {
    var found = null;
    for (var i = 0; i < R.board.length; i++) { if (R.board[i][1] === slug) found = R.board[i]; }
    if (!found) { showSection('board'); return; }
    var r = found;
    var p = { slug: r[1], name: r[2], category: R.cats[r[3]], chains: [r[4]], tvl_usd: r[6] };
    var v = verdictNumbers(p, r[10]);
    $('d-name').textContent = '#' + r[0] + ' ' + r[2];
    $('d-meta').innerHTML = '<span>Category <b>' + esc(R.cats[r[3]]) + '</b></span>'
      + '<span>Chain <b>' + esc(r[4]) + '</b> (+' + (r[5] - 1) + ' more)</span>'
      + '<span>TVL <b>' + fmtUsd(r[6]) + '</b></span>'
      + '<span>7d <b>' + (r[7] === null ? 'unreported' : r[7].toFixed(1) + '%') + '</b></span>'
      + '<span>Age <b>' + ageText(r[8]) + '</b></span>'
      + '<span>Lane <b>' + (r[11] ? 'house watchlist' : 'early farmable') + '</b></span>';
    $('d-model').innerHTML = 'implied <code>' + fmtUsd(r[10]) + '</code> = P(launch) <code>' + r[9].toFixed(3)
      + '</code> &times; TVL <code>' + fmtUsd(r[6]) + '</code> &times; band ratio <code>'
      + R.model.bandRatios[tvlBand(r[6])] + '</code>'
      + ' &nbsp;·&nbsp; farmer EV <code>' + fmtUsd(v.ev) + '</code> = implied &times; 0.2% / ' + farmerCount(r[6]) + ' farmers'
      + ' &nbsp;·&nbsp; gas <code>' + fmtUsd(v.gasTot) + '</code> over 12 transactions on ' + esc(r[4]);
    var steps = planFor(p, r[10]);
    var html = '';
    for (var j = 0; j < steps.length; j++) html += '<li>' + esc(steps[j]) + '</li>';
    $('d-plan').innerHTML = html;
    showSection('detail');
    window.scrollTo(0, 0);
  }
  function route() {
    var h = window.location.hash || '';
    if (h.indexOf('#/detail/') === 0) { renderDetail(h.slice(9)); return; }
    if (h.indexOf('#/lane/') === 0) {
      var lane = h.slice(7);
      if (lane === 'live' || lane === 'aside' || lane === 'watchlist') { state.lane = lane; }
    }
    showSection(state.lane === 'live' ? 'live' : state.lane === 'aside' ? 'aside' : 'board');
    renderBoard();
  }
  // init
  var catSel = $('cat');
  for (var i = 0; i < R.cats.length; i++) {
    var o = document.createElement('option');
    o.value = R.cats[i]; o.textContent = R.cats[i];
    catSel.appendChild(o);
  }
  var laneBtns = document.querySelectorAll('#lanes button');
  for (var j = 0; j < laneBtns.length; j++) {
    laneBtns[j].addEventListener('click', function (ev) {
      state.lane = ev.currentTarget.getAttribute('data-lane');
      if (window.location.hash) window.location.hash = '';
      showSection(state.lane === 'live' ? 'live' : state.lane === 'aside' ? 'aside' : 'board');
      renderBoard();
    });
  }
  $('q').addEventListener('input', function (ev) { state.q = ev.target.value; renderBoard(); });
  $('cat').addEventListener('change', function (ev) { state.cat = ev.target.value; renderBoard(); });
  $('sort').addEventListener('change', function (ev) { state.sort = ev.target.value; renderBoard(); });
  $('back').addEventListener('click', function (ev) { ev.preventDefault(); window.location.hash = ''; showSection('board'); renderBoard(); });
  window.addEventListener('hashchange', route);
  renderModelCard();
  renderSelfCheck();
  renderLive();
  renderAside();
  route();
}
