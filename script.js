document.addEventListener('DOMContentLoaded', () => {
    fetchStatus();
    const el = document.getElementById('last-updated');
    if (el) {
        const now = new Date();
        el.innerHTML = `Aktualizováno: <strong>${now.toLocaleTimeString('cs-CZ', {hour:'2-digit',minute:'2-digit'})}</strong>`;
    }
});

async function fetchStatus() {
    const container = document.getElementById('resorts-container');
    const aiInfo    = document.getElementById('ai-info');
    const aiReasons = document.getElementById('ai-reasons');
    const apiUrl    = 'https://www.cyklotrasy.info/fushift/api.php';

    try {
        const response = await fetch(apiUrl);
        const data = await response.json();
        if (data.error) throw new Error(data.error);

        container.innerHTML = '';
        data.resorts.forEach(resort => container.appendChild(createResortCard(resort)));

        if (data.resorts.length > 0 && aiInfo && aiReasons) {
            aiInfo.classList.add('visible');
            aiReasons.innerHTML = data.resorts.map(r =>
                `<p style="margin-bottom:8px;"><strong style="color:#e8e8f0">${r.name}:</strong> ${r.reason || 'Žádné detaily'}</p>`
            ).join('');
        }
    } catch (error) {
        container.innerHTML = `
            <div class="resort-card" style="padding:32px;text-align:center;grid-column:1/-1;">
                <div style="font-size:2rem;margin-bottom:12px;">⚠️</div>
                <div style="font-weight:700;margin-bottom:8px;">Nepodařilo se načíst data</div>
                <div style="font-size:13px;color:#7878a0;">${error.message}</div>
            </div>`;
    }
}

function createResortCard(resort) {
    const card = document.createElement('div');
    card.className = 'resort-card';
    const s = resort.status;
    const badgeClass = s==='open' ? 'badge-open' : s==='closed' ? 'badge-closed' : 'badge-unknown';
    const badgeText  = s==='open' ? 'Otevřeno' : s==='closed' ? 'Uzavřeno' : 'Neznámý';
    const snowDepth  = resort.snow_depth || resort.snowDepth || null;
    const slopes     = resort.open_slopes || resort.openSlopes || null;
    const totalSlopes= resort.total_slopes || resort.totalSlopes || null;
    const temp       = resort.temperature || null;

    let statsHtml = '';
    if (snowDepth || slopes || temp) {
        statsHtml = '<div class="stat-row">';
        if (snowDepth) statsHtml += `<div class="stat-chip"><span class="sc-val">${snowDepth}</span><span class="sc-lbl">Sníh</span></div>`;
        if (slopes !== null && totalSlopes) statsHtml += `<div class="stat-chip"><span class="sc-val">${slopes}/${totalSlopes}</span><span class="sc-lbl">Sjezdovky</span></div>`;
        else if (slopes !== null) statsHtml += `<div class="stat-chip"><span class="sc-val">${slopes}</span><span class="sc-lbl">Otevřeno</span></div>`;
        if (temp) statsHtml += `<div class="stat-chip"><span class="sc-val">${temp}</span><span class="sc-lbl">Teplota</span></div>`;
        statsHtml += '</div>';
    }

    const linkHtml = resort.link
        ? `<a href="${resort.link}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#06b6d4;text-decoration:none;margin-top:12px;font-family:'JetBrains Mono',monospace;">Navštívit web →</a>`
        : '';

    card.innerHTML = `
        <div class="resort-header">
            <div>
                <div class="resort-name">${resort.name}</div>
                <div class="resort-location">${resort.location||'Beskydy, CZ'}</div>
            </div>
            <span class="status-badge ${badgeClass}">${badgeText}</span>
        </div>
        <div class="resort-body">
            ${statsHtml}
            ${resort.hours?`<div style="font-size:12px;color:#7878a0;margin-top:8px;">🕐 ${resort.hours}</div>`:''}
            ${resort.message?`<div style="font-size:13px;color:#7878a0;margin-top:8px;line-height:1.6;">${resort.message}</div>`:''}
            ${linkHtml}
        </div>`;
    return card;
}
