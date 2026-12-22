(function () {
  'use strict';

  const PANEL_ID = 'cgpt-storage-cleaner-panel';

  function log(...args) {
    console.log('[StorageCleaner]', ...args);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ---- Card discovery (multi-strategy, resilient to ChatGPT UI changes) ----

  function getSelectInputsByAria() {
    return Array.from(
      document.querySelectorAll('input[type="checkbox"][aria-label^="Select "]')
    );
  }

  function getSelectInputsByTestId() {
    const svgs = Array.from(document.querySelectorAll('svg[data-testid*="select-icon"]'));
    const inputs = [];
    for (const svg of svgs) {
      let node = svg.parentElement;
      let input = null;
      for (let i = 0; i < 4 && node && !input; i++) {
        input = node.querySelector('input[type="checkbox"]');
        node = node.parentElement;
      }
      if (input) inputs.push(input);
    }
    return inputs;
  }

  function getSelectInputs() {
    const byAria = getSelectInputsByAria();
    if (byAria.length) return byAria;
    return getSelectInputsByTestId();
  }

  async function ensureSelectModeOn() {
    if (getSelectInputs().length > 0) return true;
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Select'
    );
    if (!btn) return false;
    btn.click();
    await sleep(400);
    return getSelectInputs().length > 0;
  }

  function parseModifiedDate(label) {
    const m = label.match(/modified (.+)$/i);
    if (!m) return new Date(0);
    const text = m[1].trim();
    const now = new Date();

    const timeMatch = text.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (timeMatch) {
      const d = new Date(now);
      let hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2], 10);
      const ampm = timeMatch[3].toUpperCase();
      if (ampm === 'PM' && hours !== 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;
      d.setHours(hours, minutes, 0, 0);
      return d;
    }

    if (/^today$/i.test(text)) return new Date(now);

    if (/^yesterday$/i.test(text)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 1);
      d.setHours(12, 0, 0, 0);
      return d;
    }

    const monthDayYear = text.match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
    if (monthDayYear) {
      const monthName = monthDayYear[1];
      const day = parseInt(monthDayYear[2], 10);
      let year = monthDayYear[3] ? parseInt(monthDayYear[3], 10) : now.getFullYear();
      const d = new Date(`${monthName} ${day}, ${year} 12:00:00`);
      if (!monthDayYear[3] && d.getTime() > now.getTime()) {
        d.setFullYear(year - 1);
      }
      return d;
    }

    const parsed = new Date(text);
    if (!isNaN(parsed.getTime())) return parsed;

    return new Date(0);
  }

  function collectCards() {
    const inputs = getSelectInputs();
    const cards = [];
    const seen = new Set();
    for (const input of inputs) {
      if (seen.has(input)) continue;
      seen.add(input);
      const label = input.getAttribute('aria-label') || '';
      cards.push({ input, label, date: parseModifiedDate(label) });
    }
    return cards;
  }

  async function autoScrollToLoadAll(statusFn, maxWaitMs = 45000) {
    const start = Date.now();
    let lastCount = -1;
    let lastScrollHeight = -1;
    let stableRounds = 0;
    const REQUIRED_STABLE_ROUNDS = 4;

    while (Date.now() - start < maxWaitMs) {
      const scrollEl = document.scrollingElement || document.documentElement;
      window.scrollTo(0, scrollEl.scrollHeight);
      await sleep(700);

      const count = getSelectInputs().length;
      const scrollHeight = scrollEl.scrollHeight;
      if (statusFn) statusFn(`Scroll ho raha hai... ${count} images mili ab tak`);

      if (count === lastCount && scrollHeight === lastScrollHeight) {
        stableRounds++;
        if (stableRounds >= REQUIRED_STABLE_ROUNDS) break;
      } else {
        stableRounds = 0;
      }
      lastCount = count;
      lastScrollHeight = scrollHeight;
    }

    const scrollEl = document.scrollingElement || document.documentElement;
    window.scrollTo(0, scrollEl.scrollHeight);
    await sleep(1200);
  }

  function clickInput(input) {
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    input.click();
  }

  async function waitForChecked(input, expected, timeoutMs = 300) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (input.checked === expected) return true;
      await sleep(10);
    }
    return false;
  }

  function findDeleteToolbarButton() {
    const buttons = Array.from(document.querySelectorAll('button'));
    const byText = buttons.find((b) => b.textContent.trim() === 'Delete');
    if (byText) return byText;
    const use = document.querySelector('svg use[href*="3ee541"]');
    if (use) {
      const btn = use.closest('button');
      if (btn) return btn;
    }
    return null;
  }

  function findConfirmDeleteButton() {
    const byTestId = document.querySelector(
      '[data-testid="confirm-delete-recall-file-button"]'
    );
    if (byTestId) return byTestId;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    for (const dialog of dialogs) {
      const heading = dialog.querySelector('h1, h2');
      if (heading && /delete file/i.test(heading.textContent || '')) {
        const danger = dialog.querySelector('button.btn-danger, button[class*="btn-danger"]');
        if (danger) return danger;
      }
    }
    return null;
  }

  async function waitFor(fn, timeoutMs = 5000, intervalMs = 100) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const result = fn();
      if (result) return result;
      await sleep(intervalMs);
    }
    return null;
  }

  // ---- UI ----

  function injectPanel() {
    if (document.getElementById(PANEL_ID)) return;

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="cgpt-sc-header">🧹 Storage Cleaner</div>
      <div class="cgpt-sc-row">
        <label for="cgpt-sc-count">Kitni oldest images delete karni hain:</label>
        <input id="cgpt-sc-count" type="number" min="1" value="10" />
      </div>
      <div class="cgpt-sc-row cgpt-sc-buttons">
        <button id="cgpt-sc-select-btn">1. Select</button>
      </div>
      <div class="cgpt-sc-row cgpt-sc-buttons">
        <button id="cgpt-sc-delete-btn" disabled>2. Delete Selected</button>
      </div>
      <div id="cgpt-sc-status" class="cgpt-sc-status">Ready.</div>
    `;
    document.body.appendChild(panel);

    const statusEl = panel.querySelector('#cgpt-sc-status');
    const setStatus = (text) => {
      statusEl.textContent = text;
      log(text);
    };

    const countInput = panel.querySelector('#cgpt-sc-count');
    const selectBtn = panel.querySelector('#cgpt-sc-select-btn');
    const deleteBtn = panel.querySelector('#cgpt-sc-delete-btn');
    let selectedCards = [];

    selectBtn.addEventListener('click', async () => {
      selectBtn.disabled = true;
      try {
        const n = parseInt(countInput.value, 10) || 0;
        if (n <= 0) {
          setStatus('⚠️ Valid number daalo.');
          return;
        }

        setStatus('Select-mode check kar raha hoon...');
        await ensureSelectModeOn();

        setStatus('Scroll ho raha hai, saari images load ho rahi hain...');
        await autoScrollToLoadAll(setStatus);
        window.scrollTo(0, 0);
        await sleep(400);

        const cards = collectCards();
        if (cards.length === 0) {
          setStatus('⚠️ Koi image nahi mili. Library > Images tab pe ho na?');
          return;
        }

        cards.sort((a, b) => a.date - b.date);
        selectedCards = cards.slice(0, Math.min(n, cards.length));

        if (selectedCards.length >= cards.length) {
          const ok = window.confirm(`Yeh LIBRARY KI SAARI ${cards.length} images select karega. Pakka?`);
          if (!ok) {
            setStatus('Cancel kar diya.');
            selectedCards = [];
            return;
          }
        }

        setStatus(`${selectedCards.length} images select kar raha hoon...`);
        for (const card of selectedCards) {
          if (!card.input.checked) {
            clickInput(card.input);
            await waitForChecked(card.input, true, 300);
          }
        }

        setStatus(`✅ ${selectedCards.length} images selected (${cards.length} total mili). Ab "Delete Selected" dabao.`);
        deleteBtn.disabled = false;
      } catch (err) {
        setStatus('❌ Error: ' + (err && err.message ? err.message : String(err)));
        console.error('[StorageCleaner] select error', err);
      } finally {
        selectBtn.disabled = false;
      }
    });

    deleteBtn.addEventListener('click', async () => {
      deleteBtn.disabled = true;
      try {
        if (selectedCards.length === 0) {
          setStatus('⚠️ Pehle Select dabao.');
          return;
        }

        setStatus('Delete button dhoondh raha hoon...');
        const delBtn = await waitFor(findDeleteToolbarButton, 5000);
        if (!delBtn) {
          setStatus('❌ Delete button nahi mila. Kya images select hui thi?');
          return;
        }
        delBtn.click();

        setStatus('Confirm dialog ka wait...');
        const confirmBtn = await waitFor(findConfirmDeleteButton, 5000);
        if (!confirmBtn) {
          setStatus('❌ Confirm button nahi mila — manually confirm kar do.');
          return;
        }
        confirmBtn.click();

        setStatus('✅ Delete confirm ho gaya.');
        selectedCards = [];
      } catch (err) {
        setStatus('❌ Error: ' + (err && err.message ? err.message : String(err)));
        console.error('[StorageCleaner] delete error', err);
        deleteBtn.disabled = false;
      }
    });

    // Surface any uncaught error from anywhere on the page into the panel too,
    // so a silent failure never just looks like "nothing happened".
    window.addEventListener('error', (e) => {
      if (e && e.filename && e.filename.includes('content.js')) {
        setStatus('❌ Script error: ' + e.message);
      }
    });
  }

  let shown = false;

  function syncVisibility() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    if (!shown && getSelectInputs().length > 0) {
      shown = true;
      panel.style.display = 'block';
    }
  }

  function init() {
    injectPanel();
    syncVisibility();
    // Poll instead of reacting to every DOM mutation — cheap, and avoids the
    // panel flickering/hiding mid-operation while we scroll and click checkboxes.
    setInterval(syncVisibility, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
