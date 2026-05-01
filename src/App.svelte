<script>
  import { onMount, onDestroy, afterUpdate } from 'svelte';
  import { SaveManager } from './lib/saveManager.js';

  const BAR_DEFS = [
    { name: "Copper Wire",        color: "#c97832", increment: 0.1,     baseCost: 10,        cpsPerSpeed: 0.06,  costGrowth: 1.18 },
    { name: "Silver Circuit",     color: "#a0a8b8", increment: 0.05,    baseCost: 75,        cpsPerSpeed: 0.05,  costGrowth: 1.22 },
    { name: "Gold Chip",          color: "#f5c518", increment: 0.01,    baseCost: 500,       cpsPerSpeed: 0.04,  costGrowth: 1.28 },
    { name: "Emerald Core",       color: "#3ddc84", increment: 0.005,   baseCost: 8000,      cpsPerSpeed: 0.03,  costGrowth: 1.35 },
    { name: "Sapphire Cell",      color: "#4da6ff", increment: 0.001,   baseCost: 75000,     cpsPerSpeed: 0.02,  costGrowth: 1.42 },
    { name: "Ruby Reactor",       color: "#e84560", increment: 0.0005,  baseCost: 750000,    cpsPerSpeed: 0.015, costGrowth: 1.48 },
    { name: "Amethyst Engine",    color: "#b66aff", increment: 0.0001,  baseCost: 10000000,  cpsPerSpeed: 0.01,  costGrowth: 1.53 },
    { name: "Teal Conduit",       color: "#00d4c8", increment: 0.00005, baseCost: 150000000, cpsPerSpeed: 0.007, costGrowth: 1.57 },
    { name: "Plasma Singularity", color: "#ff6b1a", increment: 0.00001, baseCost: 2000000000,cpsPerSpeed: 0.005, costGrowth: 1.60 },
  ];

  const MAX_UPGRADES        = 100; // upgrade tiers per bar
  const COST_ROLLBACK       = 3;   // cost levels subtracted on upgrade (tiny relief)

  // Max speed purchases allowed at a given upgrade tier
  function maxSpeed(upgradeTier) {
    return (upgradeTier + 1) * 100;
  }

  function freshBars() {
    return BAR_DEFS.map((def, i) => ({
      ...def,
      progress:    0,
      speed:       i === 0 ? 1 : 0,
      speedLevel:  i === 0 ? 1 : 0,
      costLevel:   i === 0 ? 1 : 0,
      upgradeTier: 0,
      value:       1.0,
    }));
  }

  let money              = 0;
  let totalEarned        = 0;
  let rebirthMultiplier  = 1;    // permanent, compounds multiplicatively on each rebirth
  let rebirthExponent    = 1.0;  // permanent, +0.01 per 1M of stored multiplier, only on rebirth
  let ancestryPoints     = 0;
  let ancestryUnlocked   = false;
  let ancestryRawEarned  = 0;     // float accumulator — integer floor is total points ever earned

  let bars = freshBars();

  const saveManager = new SaveManager();

  let useScientific = JSON.parse(localStorage.getItem('bar-rush-scientific') ?? 'true');


  // ── Derived ───────────────────────────────────────────────────────────────────

  $: payout          = bars.reduce((prod, b) => prod * b.value, 1);
  $: totalCps        = bars.reduce((sum, b) => sum + (b.speed > 0 ? b.speed * b.cpsPerSpeed : 0), 0);
  // effectivePayout matches the displayed formula: (payout × multiplier)^exponent
  $: effectivePayout = Math.pow(payout * rebirthMultiplier, rebirthExponent);
  $: earningPs       = totalCps * effectivePayout;
  // Live rebirth bonus: based on effectivePayout, preview only until rebirth is performed
  $: liveMultiplier  = Math.max(1, Math.pow(effectivePayout / 1_000_000, 0.4));
  // Preview: what multiplier and exponent will be locked in after next rebirth
  $: nextRebirthM    = rebirthMultiplier + liveMultiplier;
  $: nextRebirthExp  = 1.0 + Math.floor(Math.log10(Math.max(1, nextRebirthM)) / 3) * 0.01;

  // ── Helpers ───────────────────────────────────────────────────────────────────

  const SUPS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  function sup(n) {
    return String(n).split('').map(c => SUPS[+c] ?? c).join('');
  }

  function sci(n) {
    if (n === 0) return '0';
    const exp = Math.floor(Math.log10(Math.abs(n)));
    const m   = n / Math.pow(10, exp);
    return m.toFixed(2) + '×10' + sup(exp);
  }

  const SUFFIXES = [
    [1e30, 'No'], [1e27, 'Oc'], [1e24, 'Sp'],
    [1e21, 'Sx'], [1e18, 'Qt'], [1e15, 'Qd'],
    [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K'],
  ];

  function verbal(n) {
    for (const [threshold, label] of SUFFIXES) {
      if (n >= threshold) return (n / threshold).toFixed(2) + ' ' + label;
    }
    return n.toFixed(2);
  }

  function fmt(n) {
    if (useScientific) {
      if (n < 1000) return '$' + n.toFixed(2);
      return '$' + sci(n);
    } else {
      return '$' + verbal(n);
    }
  }

  // Show enough decimal places to reveal the first non-zero fractional digit + 1 more
  function fmtDecimal(v) {
    if (v === 0) return '0';
    const frac = Math.abs(v % 1);
    if (frac === 0 || frac >= 0.01) return v.toFixed(2);
    const places = Math.floor(-Math.log10(frac)) + 1;
    return v.toFixed(places);
  }

  function fmtVal(v) {
    if (useScientific) {
      if (v >= 1000) return sci(v);
      return fmtDecimal(v);
    } else {
      if (v >= 1000) return verbal(v);
      return fmtDecimal(v);
    }
  }

  // Cost uses costLevel, which accumulates across upgrades and only slightly rolls back
  function speedCost(bar) {
    return Math.floor(bar.baseCost * Math.pow(bar.costGrowth, bar.costLevel));
  }

  // Effective increment = base increment × 10^upgradeTier
  function effectiveIncrement(bar) {
    return bar.increment * Math.pow(10, bar.upgradeTier);
  }

  function ratePerSec(bar) {
    if (bar.speed === 0) return null;
    return (bar.speed * bar.cpsPerSpeed) * payout;
  }

  function canUpgrade(bar) {
    return bar.speedLevel >= maxSpeed(bar.upgradeTier) && bar.upgradeTier < MAX_UPGRADES;
  }

  // ── Row-edge separator fix ────────────────────────────────────────────────────

  let statsEl;

  afterUpdate(() => {
    requestAnimationFrame(() => {
      if (!statsEl) return;
      const items = Array.from(statsEl.querySelectorAll('.stat'));
      const rows  = new Map();
      items.forEach(item => {
        const top = item.getBoundingClientRect().top;
        const key = [...rows.keys()].find(k => Math.abs(k - top) < 10);
        if (key !== undefined) rows.get(key).push(item);
        else rows.set(top, [item]);
      });
      const rowFirstSet = new Set();
      rows.forEach(rowItems => {
        const leftmost = rowItems.reduce((min, x) =>
          x.getBoundingClientRect().left < min.getBoundingClientRect().left ? x : min
        );
        rowFirstSet.add(leftmost);
      });
      items.forEach(item => item.classList.toggle('row-first', rowFirstSet.has(item)));
    });
  });

  // ── Actions ───────────────────────────────────────────────────────────────────

  let buyQty = JSON.parse(localStorage.getItem('bar-rush-qty') ?? '1');
  const QTY_OPTIONS = [1, 10, 25, 100, 'max'];

  $: localStorage.setItem('bar-rush-scientific', JSON.stringify(useScientific));
  $: localStorage.setItem('bar-rush-qty', JSON.stringify(buyQty));

  // Calculate the purchase plan for the current buyQty setting.
  // For fixed quantities: requires full amount to be affordable.
  // For 'max': buys as many as possible within funds.
  function calcBulk(bar) {
    const cap       = maxSpeed(bar.upgradeTier);
    const available = cap - bar.speedLevel;
    if (available <= 0) return { qty: 0, total: 0, canAfford: false };

    if (buyQty === 'max') {
      // Greedy — buy as many as funds allow
      const costOf1 = Math.floor(bar.baseCost * Math.pow(bar.costGrowth, bar.costLevel));
      let total = 0, qty = 0, lvl = bar.costLevel;
      for (let j = 0; j < available; j++) {
        const c = Math.floor(bar.baseCost * Math.pow(bar.costGrowth, lvl));
        if (money < total + c) break;
        total += c;
        lvl++;
        qty++;
      }
      // Can't afford even 1 — show the price of 1 so the player knows the target
      if (qty === 0) return { qty: 1, total: costOf1, canAfford: false };
      return { qty, total, canAfford: true };
    } else {
      // Fixed quantity — calculate full cost, only allow if fully affordable
      const qty = Math.min(buyQty, available);
      let total = 0, lvl = bar.costLevel;
      for (let j = 0; j < qty; j++) {
        total += Math.floor(bar.baseCost * Math.pow(bar.costGrowth, lvl));
        lvl++;
      }
      return { qty, total, canAfford: money >= total };
    }
  }

  function buySpeed(i) {
    const bar            = bars[i];
    const { qty, total, canAfford } = calcBulk(bar);
    if (!canAfford || qty === 0) return;
    money          -= total;
    bar.speed      += qty;
    bar.speedLevel += qty;
    bar.costLevel  += qty;
    bars = bars;
    saveManager.markDirty();
    saveManager.saveLocalNow();
  }

  function upgrade(i) {
    const bar = bars[i];
    if (!canUpgrade(bar)) return;
    bar.upgradeTier += 1;
    bar.speed      = 1;  // stays active
    bar.speedLevel = 1;  // reset this-tier counter (1 speed already held)
    // Cost rolls back by a tiny amount — continues near where it left off
    bar.costLevel  = Math.max(0, bar.costLevel - COST_ROLLBACK);
    bars = bars;
    saveManager.markDirty();
    saveManager.saveLocalNow();
  }

  let confirmReset      = false;
  let confirmRebirth    = false;
  let ancestryPanelOpen = true;

  function resetGame() {
    if (!confirmReset) { confirmReset = true; return; }
    money = 0; totalEarned = 0; rebirthMultiplier = 1; rebirthExponent = 1.0; ancestryPoints = 0; ancestryUnlocked = false; ancestryRawEarned = 0;
    bars  = freshBars();
    confirmReset = false;
    localStorage.removeItem('bar-rush-save');
    buyQty = 1; useScientific = true;
    saveManager.markDirty();
  }

  function doRebirth() {
    if (!confirmRebirth) { confirmRebirth = true; return; }
    const gained = liveMultiplier;
    rebirthMultiplier += gained;
    rebirthExponent    = 1.0 + Math.floor(Math.log10(Math.max(1, rebirthMultiplier)) / 3) * 0.01;
    if (rebirthExponent >= 1.06) {
      ancestryUnlocked  = true;
      const prevFloor    = Math.floor(ancestryRawEarned);
      ancestryRawEarned += Math.pow(gained / 1e18, 0.25);
      ancestryPoints   += Math.floor(ancestryRawEarned) - prevFloor;
    }
    money       = 10;
    totalEarned = 0;
    bars        = freshBars();
    confirmRebirth = false;
    saveManager.markDirty();
    saveManager.saveLocalNow();
  }

  // ── Auto-buy ──────────────────────────────────────────────────────────────────

  let autoSpeed   = false;
  let autoUpgrade = false;

  function cost10After(bar, costLevel) {
    let total = 0, lvl = costLevel;
    for (let j = 0; j < 10; j++) {
      total += Math.floor(bar.baseCost * Math.pow(bar.costGrowth, lvl));
      lvl++;
    }
    return total;
  }

  // ── Game loop ─────────────────────────────────────────────────────────────────

  let debugSpeed = 1;

  let last  = null;
  let rafId;

  function tick(ts) {
    if (last === null) last = ts;
    const dt = Math.min((ts - last) / 1000, 0.1) * debugSpeed;
    last = ts;

    let dirty = false;

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.speed === 0) continue;

      b.progress += b.speed * b.cpsPerSpeed * dt * 100;

      while (b.progress >= 100) {
        b.progress -= 100;
        const currentPayout = Math.pow(bars.reduce((prod, bar) => prod * bar.value, 1) * rebirthMultiplier, rebirthExponent);
        money        += currentPayout;
        totalEarned  += currentPayout;
        b.value = Math.round((b.value + effectiveIncrement(b)) * 1e9) / 1e9;
        saveManager.markDirty();
      }
      dirty = true;
    }

    // Auto-buy passes (run after all progress so money is up to date)
    if (autoSpeed || autoUpgrade) {
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];

        // Auto-upgrade: bar must be upgradeable and player can afford 10 speeds post-upgrade
        if (autoUpgrade && canUpgrade(b)) {
          const postCostLevel = Math.max(0, b.costLevel - COST_ROLLBACK);
          if (money >= cost10After(b, postCostLevel)) {
            b.upgradeTier += 1;
            b.speed       = 1;
            b.speedLevel  = 1;
            b.costLevel   = postCostLevel;
            dirty = true;
          }
        }

        // Auto-speed: buy 1 when player can afford 10
        if (autoSpeed && b.speedLevel < maxSpeed(b.upgradeTier)) {
          if (money >= cost10After(b, b.costLevel)) {
            const cost1 = Math.floor(b.baseCost * Math.pow(b.costGrowth, b.costLevel));
            money          -= cost1;
            b.speed        += 1;
            b.speedLevel   += 1;
            b.costLevel    += 1;
            dirty = true;
          }
        }
      }
    }


    if (dirty) {
      bars  = bars;
      money = money;
    }

    rafId = requestAnimationFrame(tick);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  onMount(async () => {
    saveManager.init({
      getState: () => ({ money, bars, totalEarned, rebirthMultiplier, rebirthExponent, ancestryPoints, ancestryUnlocked, ancestryRawEarned }),
      barDefs:  BAR_DEFS,
    });
    const saved = await saveManager.load();
    if (saved) {
      money             = saved.money;
      bars              = saved.bars;
      totalEarned       = saved.totalEarned       ?? 0;
      rebirthMultiplier = saved.rebirthMultiplier ?? 1;
      rebirthExponent   = saved.rebirthExponent   ?? 1.0;
      ancestryPoints    = saved.ancestryPoints    ?? 0;
      ancestryUnlocked  = saved.ancestryUnlocked  ?? false;
      ancestryRawEarned = saved.ancestryRawEarned ?? 0;
    }
    rafId = requestAnimationFrame(tick);
  });

  onDestroy(() => {
    cancelAnimationFrame(rafId);
    saveManager.destroy();
  });
</script>

{#if ancestryUnlocked}
  <aside class="ancestry-panel" class:collapsed={!ancestryPanelOpen}>
    {#if ancestryPanelOpen}
      <button class="ancestry-edge-strip" on:click={() => ancestryPanelOpen = false}>
        <span class="bump-arrow">◀</span>
      </button>
    {:else}
      <button class="ancestry-edge-bump" on:click={() => ancestryPanelOpen = true}>
        <svg viewBox="0 0 14 72" width="14" height="72" xmlns="http://www.w3.org/2000/svg" style="overflow: visible">
          <path d="M 0,0 C 0,22 14,22 14,36 C 14,50 0,50 0,72 Z" fill="#0a120a" stroke="none"/>
          <path d="M 0,0 C 0,22 14,22 14,36 C 14,50 0,50 0,72" fill="none" stroke="#1a4a2a" stroke-width="1"/>
        </svg>
        <span class="bump-arrow">▶</span>
      </button>
    {/if}
    {#if ancestryPanelOpen}
      <div class="ancestry-panel-inner">
        <div class="ancestry-panel-header">
          <span class="ancestry-panel-title">Ancestry</span>
        </div>
        <div class="ancestry-balance">
          <div class="ancestry-pts-value">{Math.floor(ancestryPoints).toLocaleString()}</div>
          <div class="ancestry-pts-label">points</div>
        </div>
        <div class="ancestry-shop-section">
          <div class="ancestry-shop-label">Shop</div>
          <div class="ancestry-shop-empty">No items yet.</div>
        </div>
      </div>
    {/if}
  </aside>
{/if}

<div class="page-layout" style="padding-left: {ancestryUnlocked ? (ancestryPanelOpen ? 220 : 1) : 0}px">

<main>
  <header>
    <div class="header-top">
      <h1>Bar Rush</h1>
      <button class="notation-toggle" on:click={() => useScientific = !useScientific}>
        {useScientific ? '1.23×10⁶' : '1.23M'}
      </button>
      <button
        class="reset-btn"
        class:confirm={confirmReset}
        on:click={resetGame}
        on:mouseleave={() => confirmReset = false}
      >
        {confirmReset ? 'Sure?' : 'Reset'}
      </button>
    </div>
    <div class="header-stats" bind:this={statsEl}>
      <div class="stat">
        <div class="stat-label">Cash</div>
        <div class="stat-value money">{fmt(money)}</div>
      </div>
      {#if rebirthMultiplier > 1}
        <div class="stat">
          <div class="stat-label">Payout</div>
          <div class="stat-value total-payout">{fmt(effectivePayout)}</div>
        </div>
      {/if}
      <div class="stat">
        <div class="stat-label">Payouts/s</div>
        <div class="stat-value cps">{totalCps.toFixed(2)}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Earning/s</div>
        <div class="stat-value earning">{fmt(earningPs)}</div>
      </div>
    </div>
  </header>

  <div class="qty-bar">
    <span class="qty-label">Buy</span>
    {#each QTY_OPTIONS as q}
      <button
        class="qty-btn"
        class:active={buyQty === q}
        on:click={() => buyQty = q}
      >{q === 'max' ? 'Max' : '×' + q}</button>
    {/each}
  </div>

  <div class="auto-bar">
    <span class="qty-label">Auto</span>
    <button class="qty-btn" class:active={autoSpeed} on:click={() => autoSpeed = !autoSpeed}>
      Speed
    </button>
    <button class="qty-btn" class:active={autoUpgrade} on:click={() => autoUpgrade = !autoUpgrade}>
      Upgrade
    </button>
  </div>

  <div class="grid">
    {#each bars as bar, i}
      {@const active      = bar.speed > 0}
      {@const cap         = maxSpeed(bar.upgradeTier)}
      {@const speedCapped = bar.speedLevel >= cap}
      {@const bulk        = calcBulk(bar)}
      {@const canAfford   = bulk.canAfford}
      {@const upgradeable = canUpgrade(bar)}
      {@const maxed       = bar.upgradeTier >= MAX_UPGRADES}
      {@const inc         = effectiveIncrement(bar)}
      {@const cps         = bar.speed * bar.cpsPerSpeed}
      {@const solid       = cps >= 6}

      <div class="card" class:active class:upgradeable style="--color: {bar.color}">

        <!-- Top row: name + tier badge + value -->
        <div class="card-top">
          <div class="bar-name">{bar.name}</div>
          <div class="badges">
            {#if bar.upgradeTier > 0}
              <div class="tier-badge" style="color: {bar.color}">T{bar.upgradeTier}</div>
            {/if}
            <div class="value-badge" style="color: {bar.color}; border-color: {bar.color}22; background: {bar.color}11">
              ×{fmtVal(bar.value)}
            </div>
          </div>
        </div>

        <!-- Progress bar -->
        <div class="track">
          <div
            class="fill"
            class:active
            class:solid
            style="width: {solid ? 100 : bar.progress}%"
          ></div>
          {#if !active}
            <div class="overlay-label">locked</div>
          {:else}
            <div class="pct-label">{fmtDecimal(cps)}/s</div>
          {/if}
        </div>

        <!-- Speed row -->
        <div class="card-footer">
          <div class="speed-info">
            Speed: <span class="speed-val" class:active>{bar.speed}</span>
            <span class="speed-cap"> · {bar.speedLevel}/{cap}</span>
          </div>
          <button
            class="buy-btn"
            class:can-afford={canAfford}
            disabled={!canAfford}
            on:click={() => buySpeed(i)}
          >
            {#if speedCapped}
              Speed Maxed
            {:else}
              +{bulk.qty} · {fmt(bulk.total)}
            {/if}
          </button>
        </div>

        <!-- Upgrade row -->
        <div class="upgrade-row">
          <div class="inc-info">
            +{fmtVal(inc)} per cycle
            {#if bar.upgradeTier > 0}· ×10<sup>{bar.upgradeTier}</sup> efficiency{/if}
          </div>
          {#if !maxed}
            <button
              class="upgrade-btn"
              class:ready={upgradeable}
              disabled={!upgradeable}
              on:click={() => upgrade(i)}
              title="Upgrade: resets speed to 1, efficiency ×10. {bar.upgradeTier}/{MAX_UPGRADES} upgrades used."
            >
              {#if upgradeable}
              ⬆ Upgrade ({bar.upgradeTier}/{MAX_UPGRADES})
            {:else}
              ⬆ {bar.speedLevel}/{cap}
            {/if}
            </button>
          {:else}
            <div class="maxed-label">MAX TIER</div>
          {/if}
        </div>

      </div>
    {/each}
  </div>

  <!-- ── Debug panel ── -->
  <div class="debug-panel">
    <span class="debug-label">DEV</span>
    <button class="debug-btn" class:active={debugSpeed === 100} on:click={() => debugSpeed = debugSpeed === 100 ? 1 : 100}>
      {debugSpeed === 100 ? '⏩ ×100 ON' : '⏩ ×100'}
    </button>
    <button class="debug-btn" class:active={debugSpeed === 10000} on:click={() => debugSpeed = debugSpeed === 10000 ? 1 : 10000}>
      {debugSpeed === 10000 ? '⏭ ×10000 ON' : '⏭ ×10000'}
    </button>
    <button class="debug-btn" on:click={() => { rebirthMultiplier = 1e18; rebirthExponent = 1.06; ancestryUnlocked = true; saveManager.markDirty(); }}>
      ⚗ Set Exp 1.06
    </button>
  </div>

  <!-- ── Rebirth block ── -->
  <div class="rebirth-block">
    <div class="rebirth-header">
      <div class="rebirth-title">Rebirth</div>
    </div>
    <button
      class="rebirth-btn"
      class:confirm={confirmRebirth}
      on:click={doRebirth}
      on:mouseleave={() => confirmRebirth = false}
    >
      {#if confirmRebirth}
        Confirm Rebirth — all progress resets!
      {:else}
        Rebirth → ×{fmtVal(nextRebirthM)}{#if nextRebirthExp > 1.0}<sup>{nextRebirthExp.toFixed(2)}</sup>{/if}
      {/if}
    </button>
  </div>

</main>

</div>

<style>
  :global(*, *::before, *::after) { box-sizing: border-box; margin: 0; padding: 0; }

  :global(body) {
    background: #0a0a14;
    color: #e0e0f0;
    font-family: 'Segoe UI', system-ui, sans-serif;
    min-height: 100vh;
    padding: 24px 0;
  }

  .page-layout {
    display: flex;
    justify-content: center;
    transition: padding-left 0.2s ease;
  }

  main { max-width: 1020px; flex: 1; min-width: 0; padding: 0 16px; }

  /* ── Ancestry panel ── */
  .ancestry-panel {
    position: fixed;
    left: 0;
    top: 0;
    height: 100vh;
    width: 220px;
    background: #0a120a;
    border-right: 1px solid #1a4a2a;
    overflow: visible;
    z-index: 100;
    transition: width 0.2s ease;
  }

  .ancestry-panel.collapsed {
    width: 1px;
  }

  /* Scrollable inner content */
  .ancestry-panel-inner {
    width: 220px;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 24px 16px;
    overflow-y: auto;
  }

  /* Expanded: thin strip on right edge */
  .ancestry-edge-strip {
    position: absolute;
    right: 0;
    top: 0;
    width: 6px;
    height: 100%;
    background: transparent;
    border: none;
    border-left: 1px solid transparent;
    cursor: pointer;
    padding: 0;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.25s, border-color 0.25s;
    z-index: 1;
  }

  .ancestry-edge-strip:hover {
    background: linear-gradient(to right, transparent, rgba(74,222,128,0.10));
    border-left-color: rgba(74,222,128,0.25);
  }

  /* Collapsed: SVG bookmark bump */
  .ancestry-edge-bump {
    position: absolute;
    right: -13px;
    top: 50%;
    transform: translateY(-50%);
    width: 14px;
    height: 72px;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .ancestry-edge-bump svg {
    position: absolute;
    left: 0;
    top: 0;
    transition: filter 0.15s;
  }

  .ancestry-edge-bump:hover svg {
    filter: brightness(1.4);
  }

  .bump-arrow {
    position: relative;
    color: #4ade80;
    font-size: 0.45rem;
    z-index: 1;
  }

  .ancestry-panel-header {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .ancestry-panel-title {
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 3px;
    text-transform: uppercase;
    color: #4ade80;
    text-shadow: 0 0 12px rgba(74,222,128,0.4);
    white-space: nowrap;
  }

  .ancestry-balance {
    text-align: center;
    border-bottom: 1px solid #1a4a2a;
    padding-bottom: 12px;
  }

  .ancestry-pts-value {
    font-size: 1.4rem;
    font-weight: 700;
    color: #4ade80;
    text-shadow: 0 0 10px rgba(74,222,128,0.3);
  }

  .ancestry-pts-label {
    font-size: 0.6rem;
    color: #555;
    letter-spacing: 2px;
    text-transform: uppercase;
    margin-top: 2px;
  }

  .ancestry-shop-section { display: flex; flex-direction: column; gap: 8px; }

  .ancestry-shop-label {
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 2px;
    text-transform: uppercase;
    color: #3a7a4a;
  }

  .ancestry-shop-empty {
    font-size: 0.75rem;
    color: #444;
    font-style: italic;
  }

  /* ── Header ── */
  header { text-align: center; margin-bottom: 32px; }

  .header-top {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 16px;
    margin-bottom: 0;
  }

  .notation-toggle {
    background: #14142a;
    color: #888;
    border: 1px solid #2a2a4a;
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.17s;
    white-space: nowrap;
    font-family: inherit;
  }

  .notation-toggle:hover {
    color: #facc15;
    border-color: #facc15;
  }

  .reset-btn {
    background: #14142a;
    color: #666;
    border: 1px solid #2a2a4a;
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.17s;
    font-family: inherit;
  }

  .reset-btn:hover { color: #f87171; border-color: #f87171; }
  .reset-btn.confirm { color: #f87171; border-color: #f87171; background: rgba(248,113,113,0.1); }

  h1 {
    font-size: 2rem;
    font-weight: 800;
    letter-spacing: 5px;
    text-transform: uppercase;
    color: #fff;
    text-shadow: 0 0 24px rgba(255,255,255,0.12);
    margin-bottom: 16px;
  }

  .header-stats {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 12px 24px;
    background: #111122;
    border: 1px solid #1e1e38;
    border-radius: 16px;
    padding: 12px 32px;
  }

  .stat {
    text-align: center;
    padding-left: 24px;
    border-left: 1px solid #2a2a4a;
  }

  .stat:global(.row-first) { border-left-color: transparent; }

  .stat-label {
    font-size: 0.65rem;
    color: #555;
    letter-spacing: 2px;
    text-transform: uppercase;
    margin-bottom: 2px;
  }

  .stat-value { font-size: 1.7rem; font-weight: 700; letter-spacing: 1px; }
  .stat-value.money   { color: #4ade80; text-shadow: 0 0 16px rgba(74,222,128,0.3); }
  .stat-value.payout  { color: #facc15; text-shadow: 0 0 16px rgba(250,204,21,0.3); }
  .stat-value.formula { font-size: 1.1rem; }
  .stat-value.cps     { color: #60a5fa; text-shadow: 0 0 16px rgba(96,165,250,0.3); }
  .stat-value.earning      { color: #f472b6; text-shadow: 0 0 16px rgba(244,114,182,0.3); }
  .stat-value.total-payout { color: #e879f9; text-shadow: 0 0 16px rgba(232,121,249,0.3); }


  /* ── Qty selector ── */
  .qty-bar, .auto-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-bottom: 16px;
  }

  .qty-label {
    font-size: 0.72rem;
    color: #555;
    letter-spacing: 1px;
    text-transform: uppercase;
    margin-right: 4px;
  }

  .qty-btn {
    background: #14142a;
    color: #666;
    border: 1px solid #252545;
    border-radius: 8px;
    padding: 5px 16px;
    font-size: 0.78rem;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.15s;
    font-family: inherit;
  }

  .qty-btn:hover  { color: #ccc; border-color: #555; }
  .qty-btn.active { color: #facc15; border-color: #facc15; background: rgba(250,204,21,0.08); }

  /* ── Grid ── */
  .grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
  }

  /* ── Card ── */
  .card {
    background: #111122;
    border: 1px solid #1c1c34;
    border-radius: 14px;
    padding: 16px;
    opacity: 0.5;
    transition: border-color 0.4s, box-shadow 0.4s, opacity 0.4s;
  }

  .card.active {
    border-color: var(--color);
    box-shadow: 0 0 22px -6px var(--color);
    opacity: 1;
  }

  /* Pulse the border when upgrade is ready */
  .card.upgradeable {
    animation: upgrade-pulse 1.8s ease-in-out infinite;
  }

  @keyframes upgrade-pulse {
    0%, 100% { box-shadow: 0 0 22px -6px var(--color); }
    50%       { box-shadow: 0 0 32px -2px var(--color), 0 0 60px -10px var(--color); }
  }

  /* ── Card top ── */
  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 11px;
    gap: 8px;
  }

  .bar-name { font-size: 0.87rem; font-weight: 600; color: #aaa; }
  .card.active .bar-name { color: #fff; }

  .badges { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

  .tier-badge {
    font-size: 0.68rem;
    font-weight: 800;
    letter-spacing: 1px;
    opacity: 0.9;
  }

  .value-badge {
    font-size: 0.72rem;
    font-weight: 700;
    border: 1px solid;
    border-radius: 20px;
    padding: 2px 9px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  /* ── Track ── */
  .track {
    position: relative;
    background: #080812;
    border: 1px solid #1a1a2e;
    border-radius: 8px;
    height: 24px;
    overflow: hidden;
    margin-bottom: 12px;
  }

  .fill {
    height: 100%;
    border-radius: 8px;
    background: #252540;
    position: relative;
    overflow: hidden;
    transition: background 0.3s;
  }

  .fill.active { background: var(--color); }

  .fill.solid::after { display: none; }

  .fill.active::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(
      90deg,
      transparent 0%,
      rgba(255,255,255,0.18) 40%,
      rgba(255,255,255,0.28) 50%,
      rgba(255,255,255,0.18) 60%,
      transparent 100%
    );
    background-size: 60% 100%;
    background-repeat: no-repeat;
    animation: shim 1.7s linear infinite;
  }

  @keyframes shim {
    from { background-position: -60% center; }
    to   { background-position: 160% center; }
  }

  .overlay-label, .pct-label {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.62rem;
    font-weight: 700;
    letter-spacing: 2px;
    text-transform: uppercase;
    pointer-events: none;
  }

  .overlay-label { color: #333; }
  .pct-label { color: rgba(255,255,255,0.7); text-shadow: 0 1px 4px rgba(0,0,0,0.9); }

  /* ── Speed row ── */
  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }

  .speed-info { font-size: 0.74rem; color: #555; flex-shrink: 0; }
  .speed-cap  { color: #333; }
  .speed-val  { color: #444; font-weight: 700; }
  .speed-val.active { color: var(--color); }

  .buy-btn {
    background: #14142a;
    color: #666;
    border: 1px solid #252545;
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.17s;
    white-space: nowrap;
  }

  .buy-btn.can-afford { color: var(--color); border-color: var(--color); }

  .buy-btn.can-afford:hover {
    background: var(--color);
    color: #000;
    box-shadow: 0 0 14px -3px var(--color);
  }

  .buy-btn:disabled { opacity: 0.3; cursor: not-allowed; }

  /* ── Upgrade row ── */
  .upgrade-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid #1a1a2e;
  }

  .inc-info {
    font-size: 0.64rem;
    color: #444;
    flex-shrink: 1;
    min-width: 0;
  }

  .card.active .inc-info { color: #666; }

  .upgrade-btn {
    background: #14142a;
    color: #444;
    border: 1px solid #2a2a4a;
    border-radius: 8px;
    padding: 4px 10px;
    font-size: 0.7rem;
    font-weight: 700;
    cursor: not-allowed;
    white-space: nowrap;
    flex-shrink: 0;
    transition: all 0.2s;
  }

  .upgrade-btn.ready {
    color: #facc15;
    border-color: #facc15;
    cursor: pointer;
    text-shadow: 0 0 8px rgba(250,204,21,0.5);
  }

  .upgrade-btn.ready:hover {
    background: #facc15;
    color: #000;
    box-shadow: 0 0 16px -3px #facc15;
  }

  .upgrade-btn:disabled:not(.ready) { opacity: 0.25; }

  .maxed-label {
    font-size: 0.65rem;
    font-weight: 800;
    letter-spacing: 1px;
    color: #facc15;
    opacity: 0.6;
  }

  /* ── Rebirth block ── */
  /* ── Debug panel ── */
  .debug-panel {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 1020px;
    margin: 16px auto 0;
    padding: 8px 14px;
    background: #0d0d0d;
    border: 1px dashed #333;
    border-radius: 10px;
  }

  .debug-label {
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 2px;
    color: #444;
  }

  .debug-btn {
    background: #111;
    color: #555;
    border: 1px solid #333;
    border-radius: 6px;
    padding: 4px 12px;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    font-family: inherit;
    transition: all 0.15s;
  }

  .debug-btn:hover { color: #f59e0b; border-color: #f59e0b; }
  .debug-btn.active { color: #f59e0b; border-color: #f59e0b; background: rgba(245,158,11,0.1); }


  .rebirth-block {
    max-width: 1020px;
    margin: 24px auto 0;
    background: #0e0e20;
    border: 1px solid #2a1a4a;
    border-radius: 16px;
    padding: 20px 24px;
  }

  .rebirth-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
    flex-wrap: wrap;
    gap: 8px;
  }

  .rebirth-title {
    font-size: 1rem;
    font-weight: 800;
    letter-spacing: 3px;
    text-transform: uppercase;
    color: #c084fc;
    text-shadow: 0 0 16px rgba(192,132,252,0.4);
  }

  .rebirth-btn {
    width: 100%;
    background: #14102a;
    color: #888;
    border: 1px solid #2a1a4a;
    border-radius: 10px;
    padding: 10px;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: not-allowed;
    font-family: inherit;
    letter-spacing: 1px;
    transition: all 0.2s;
  }

  .rebirth-btn:not(.confirm) {
    color: #c084fc;
    border-color: #c084fc;
    cursor: pointer;
  }

  .rebirth-btn:not(.confirm):hover {
    background: rgba(192,132,252,0.1);
    box-shadow: 0 0 20px -4px #c084fc;
  }

  .rebirth-btn.confirm {
    color: #f87171;
    border-color: #f87171;
    background: rgba(248,113,113,0.08);
    box-shadow: 0 0 20px -4px #f87171;
  }

</style>
