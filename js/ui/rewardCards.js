/**
 * Milestone Reward Card Overlay & SVG Icons.
 */

import { rewardCardInfo, milestoneThreshold } from '../config.js';

export function cardIconSvg(type) {
  switch (type) {
    case 'standard':
      return `<svg viewBox="0 0 64 36" class="card-svg"><rect x="10" y="9" width="44" height="18" rx="6" fill="currentColor"/><circle cx="45" cy="18" r="2.5" fill="#fff"/><rect x="16" y="14" width="18" height="8" rx="2" fill="rgba(255,255,255,0.45)"/></svg>`;
    case 'shinkansen':
      return `<svg viewBox="0 0 64 36" class="card-svg"><path d="M6 10 L40 10 Q58 14 58 18 Q58 22 40 26 L6 26 Z" fill="currentColor"/><rect x="12" y="16" width="32" height="4" rx="2" fill="rgba(255,255,255,0.85)"/></svg>`;
    case 'carriageTrain':
      return `<svg viewBox="0 0 64 36" class="card-svg"><rect x="4" y="9" width="25" height="18" rx="4" fill="currentColor"/><rect x="33" y="9" width="27" height="18" rx="4" fill="currentColor"/><rect x="28" y="16" width="6" height="4" fill="currentColor" opacity="0.6"/></svg>`;
    case 'carriage':
      return `<svg viewBox="0 0 64 36" class="card-svg"><rect x="12" y="9" width="40" height="18" rx="4" fill="currentColor"/><rect x="18" y="14" width="11" height="8" rx="1.5" fill="rgba(255,255,255,0.5)"/><rect x="35" y="14" width="11" height="8" rx="1.5" fill="rgba(255,255,255,0.5)"/></svg>`;
    case 'line':
      return `<svg viewBox="0 0 64 36" class="card-svg"><path d="M8 26 L24 12 L42 22 L56 10" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="8" cy="26" r="4" fill="#fff" stroke="currentColor" stroke-width="3"/><circle cx="56" cy="10" r="4" fill="#fff" stroke="currentColor" stroke-width="3"/></svg>`;
    case 'hub':
      return `<svg viewBox="0 0 64 36" class="card-svg"><circle cx="32" cy="18" r="13" fill="none" stroke="currentColor" stroke-width="4"/><circle cx="32" cy="18" r="6" fill="currentColor"/></svg>`;
    default:
      return '';
  }
}

export function renderRewardModal(container, milestoneIndex, offer, sim, onChoose) {
  const threshold = milestoneThreshold(milestoneIndex);
  container.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-panel reward-panel">
        <div class="reward-header">
          <span class="pill-badge">Milestone #${milestoneIndex + 1} · ${threshold} Passengers Served</span>
          <h2>Select One Network Upgrade</h2>
          <p class="muted">Simulation clock is paused for both you and the AI while you choose.</p>
        </div>
        <div class="reward-grid">
          ${offer.map((type, idx) => {
            const info = rewardCardInfo(type);
            const usable = sim.rewardUsable(type);
            return `
              <button class="reward-card ${usable ? '' : 'disabled'}" data-idx="${idx}" ${usable ? '' : 'disabled'}>
                <div class="reward-icon">${cardIconSvg(type)}</div>
                <h3>${info.name}</h3>
                <p class="reward-desc">${info.description}</p>
                <div class="reward-stats">
                  ${info.stats.map((s) => `<span class="stat-chip">${s}</span>`).join('')}
                </div>
                <ul class="reward-notes">
                  ${info.pros.map((p) => `<li class="pro">+ ${p}</li>`).join('')}
                  ${info.cons.map((c) => `<li class="con">- ${c}</li>`).join('')}
                </ul>
                <span class="reward-cta">${usable ? 'Choose Upgrade' : 'Max Lines Reached'}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    </div>
  `;
  container.classList.remove('hidden');

  container.querySelectorAll('.reward-card:not([disabled])').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      container.classList.add('hidden');
      container.innerHTML = '';
      onChoose(offer[idx]);
    });
  });
}
