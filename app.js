// Registrazione Service Worker per PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js');
}

let supabaseClient = null;
let currentSort = 'expiry_asc'; // Default: crescente per scadenza (giorni più bassi in alto)
let wakeLock = null;
let currentItemsMap = {};
let activeTakeItem = null;
let activeDetailItem = null;
let editComputedExpiryISO = '';

// Durata in mesi per il calcolo automatico della scadenza
const CATEGORY_MONTHS = {
  carne_macinata: 3,
  carne_bianca: 6,
  carne_rossa: 10,
  pesce_magro: 6,
  pesce_grasso: 3,
  verdura: 10,
  pane: 3,
  piatto_pronto: 3,
  formaggi: 2,
  altro: 6
};

const CATEGORY_LABELS = {
  carne_macinata: 'Carne macinata / Salsicce',
  carne_bianca: 'Carne bianca / Pollo / Maiale',
  carne_rossa: 'Carne rossa / Manzo',
  pesce_magro: 'Pesce magro',
  pesce_grasso: 'Pesce grasso',
  verdura: 'Verdura / Frutta',
  pane: 'Pane / Prodotti da forno',
  piatto_pronto: 'Piatti pronti / Sughi / Ragù',
  formaggi: 'Formaggi / Latticini',
  altro: 'Altro'
};

function formatCategoryLabel(category) {
  if (!category) return 'Non specificata';
  return CATEGORY_LABELS[category] || String(category).replace(/_/g, ' ');
}

function formatDateIT(dateStr) {
  if (!dateStr) return 'Non disponibile';
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('it-IT');
}

function computeExpiryISO(addedDateStr, category) {
  const baseDateStr = addedDateStr || new Date().toISOString().split('T')[0];
  const monthsToAdd = CATEGORY_MONTHS[category] || 6;
  const parts = baseDateStr.split('-').map(Number);
  const year = parts[0];
  const month = parts[1] - 1; // 0-11
  const day = parts[2];

  const target = new Date(year, month + monthsToAdd, 1);
  const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, maxDay));

  const yyyy = target.getFullYear();
  const mm = String(target.getMonth() + 1).padStart(2, '0');
  const dd = String(target.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function computeExpiryDaysInfo(expiryISO) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expDate = new Date(expiryISO + 'T00:00:00');
  const diffDays = Math.ceil((expDate - today) / (1000 * 60 * 60 * 24));
  const isExpiringSoon = diffDays < 10;
  const statusText = diffDays < 0
    ? `Scaduto da ${Math.abs(diffDays)} gg`
    : `Scade tra ${diffDays} gg`;
  return { diffDays, isExpiringSoon, statusText };
}

// Mantiene lo schermo sempre acceso (Screen Wake Lock API)
async function requestWakeLock() {
  const statusEl = document.getElementById('wake-status');
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    if (statusEl) statusEl.textContent = '• Schermo attivo';
    wakeLock.addEventListener('release', () => {
      if (statusEl) statusEl.textContent = '';
    });
  } catch (err) {
    console.warn('Wake Lock non disponibile:', err.message);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
  }
});

// Mostra / nasconde la sezione di inserimento dati
function toggleAddSection() {
  const section = document.getElementById('add-section');
  const btn = document.getElementById('toggle-add-btn');
  const isHidden = section.classList.toggle('hidden');
  btn.textContent = isHidden ? '➕ Aggiungi prodotto' : '✖ Chiudi inserimento';
}

// Calcolo automatico della data di scadenza nel form manuale
function updateAutoExpiry() {
  const addedInput = document.getElementById('item-added');
  const categoryInput = document.getElementById('item-category');
  const expiryInput = document.getElementById('item-expiry');
  if (!addedInput || !categoryInput || !expiryInput) return;

  if (!addedInput.value) {
    addedInput.value = new Date().toISOString().split('T')[0];
  }

  expiryInput.value = computeExpiryISO(addedInput.value, categoryInput.value);
}

// Estrae valore numerico e unità dalla stringa quantità (es. "500g" -> {value: 500, unit: "g"})
function parseQuantity(qtyStr) {
  const match = String(qtyStr || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!match) return null;
  const value = parseFloat(match[1].replace(',', '.'));
  if (isNaN(value) || value <= 0) return null;
  const unit = match[2].trim();
  return { value, unit };
}

function formatNumber(num) {
  return Number(num.toFixed(2)).toString().replace('.', ',');
}

// Modal Dettaglio & Modifica Prodotto
function populateDetailView(item) {
  const { isExpiringSoon, statusText } = computeExpiryDaysInfo(item.expiry_date);

  document.getElementById('detail-name').textContent = item.name || '-';
  document.getElementById('detail-qty').textContent = item.quantity || '-';
  document.getElementById('detail-category').textContent = formatCategoryLabel(item.category);
  document.getElementById('detail-added').textContent = formatDateIT(item.added_date);
  document.getElementById('detail-expiry').textContent = formatDateIT(item.expiry_date);

  const daysEl = document.getElementById('detail-days');
  daysEl.textContent = statusText;
  daysEl.className = `detail-value ${isExpiringSoon ? 'expiring-soon' : ''}`;
}

function openDetailModal(id) {
  const item = currentItemsMap[id];
  if (!item) return;
  activeDetailItem = item;

  populateDetailView(item);
  document.getElementById('detail-view-mode').classList.remove('hidden');
  document.getElementById('detail-edit-mode').classList.add('hidden');
  document.getElementById('edit-error').textContent = '';
  document.getElementById('detail-modal').classList.remove('hidden');
}

function closeDetailModal() {
  activeDetailItem = null;
  document.getElementById('detail-view-mode').classList.remove('hidden');
  document.getElementById('detail-edit-mode').classList.add('hidden');
  document.getElementById('edit-error').textContent = '';
  document.getElementById('detail-modal').classList.add('hidden');
}

function openEditMode() {
  if (!activeDetailItem) return;
  const item = activeDetailItem;

  document.getElementById('edit-name').value = item.name || '';
  document.getElementById('edit-qty').value = item.quantity || '';

  const catSelect = document.getElementById('edit-category');
  const validCats = Array.from(catSelect.options).map(o => o.value);
  catSelect.value = validCats.includes(item.category) ? item.category : 'altro';

  const todayStr = new Date().toISOString().split('T')[0];
  document.getElementById('edit-added').value = item.added_date || todayStr;
  document.getElementById('edit-error').textContent = '';

  updateEditAutoExpiry();

  document.getElementById('detail-view-mode').classList.add('hidden');
  document.getElementById('detail-edit-mode').classList.remove('hidden');
}

function cancelEditMode() {
  document.getElementById('edit-error').textContent = '';
  document.getElementById('detail-edit-mode').classList.add('hidden');
  document.getElementById('detail-view-mode').classList.remove('hidden');
}

function updateEditAutoExpiry() {
  const addedInput = document.getElementById('edit-added');
  const catInput = document.getElementById('edit-category');
  if (!addedInput || !catInput || !addedInput.value) return;

  editComputedExpiryISO = computeExpiryISO(addedInput.value, catInput.value);
  const { isExpiringSoon, statusText } = computeExpiryDaysInfo(editComputedExpiryISO);

  document.getElementById('edit-calc-expiry').textContent = formatDateIT(editComputedExpiryISO);
  const daysEl = document.getElementById('edit-calc-days');
  daysEl.textContent = statusText;
  daysEl.className = `detail-value ${isExpiringSoon ? 'expiring-soon' : ''}`;
}

async function saveProductEdit(e) {
  e.preventDefault();
  if (!activeDetailItem || !supabaseClient) return;

  const errEl = document.getElementById('edit-error');
  errEl.textContent = '';

  const name = document.getElementById('edit-name').value.trim();
  const quantity = document.getElementById('edit-qty').value.trim();
  const category = document.getElementById('edit-category').value;
  const added_date = document.getElementById('edit-added').value;
  const expiry_date = computeExpiryISO(added_date, category);

  if (!name || !quantity || !added_date) {
    errEl.textContent = 'Compila tutti i campi obbligatori.';
    return;
  }

  const { error } = await supabaseClient
    .from('freezer_items')
    .update({ name, quantity, category, added_date, expiry_date })
    .eq('id', activeDetailItem.id);

  if (error) {
    errEl.textContent = `Errore salvataggio: ${error.message}`;
    return;
  }

  activeDetailItem = { ...activeDetailItem, name, quantity, category, added_date, expiry_date };
  currentItemsMap[activeDetailItem.id] = activeDetailItem;
  populateDetailView(activeDetailItem);
  cancelEditMode();
  loadItems();
}

async function deleteFromDetail() {
  if (!activeDetailItem || !supabaseClient) return;
  const id = activeDetailItem.id;
  if (!confirm("Rimuovere questo prodotto dal freezer?")) return;
  const { error } = await supabaseClient.from('freezer_items').delete().eq('id', id);
  if (!error) {
    closeDetailModal();
    loadItems();
  }
}

// Gestione Modal Prelievo
function openTakeModal(id) {
  const item = currentItemsMap[id];
  if (!item) return;
  activeTakeItem = item;

  const parsed = parseQuantity(item.quantity);
  const titleEl = document.getElementById('take-modal-title');
  const subEl = document.getElementById('take-modal-sub');
  const partialArea = document.getElementById('take-partial-area');
  const partialBtn = document.getElementById('take-partial-btn');
  const qtyLabel = document.getElementById('take-qty-label');
  const qtyInput = document.getElementById('take-qty-input');
  const errEl = document.getElementById('take-error');
  const confirmArea = document.getElementById('take-confirm-area');
  const mainActions = document.getElementById('take-main-actions');

  titleEl.textContent = `Preleva: ${item.name}`;
  errEl.textContent = '';
  confirmArea.classList.add('hidden');
  mainActions.classList.remove('hidden');

  if (parsed) {
    subEl.textContent = `Disponibile: ${item.quantity}. Vuoi prelevare tutto o solo una parte?`;
    qtyLabel.textContent = parsed.unit
      ? `Quantità da prelevare (disponibile: ${item.quantity})`
      : `Quantità da prelevare (disponibile: ${item.quantity})`;
    qtyInput.value = String(parsed.value);
    qtyInput.max = parsed.value;
    qtyInput.placeholder = String(parsed.value);
    partialArea.classList.remove('hidden');
    partialBtn.classList.remove('hidden');
  } else {
    subEl.textContent = `Disponibile: "${item.quantity}". Vuoi prelevare tutto il prodotto e rimuovere la riga?`;
    partialArea.classList.add('hidden');
    partialBtn.classList.add('hidden');
  }

  document.getElementById('take-modal').classList.remove('hidden');
  if (parsed) {
    setTimeout(() => {
      qtyInput.focus();
      qtyInput.select();
    }, 50);
  }
}

function closeTakeModal() {
  activeTakeItem = null;
  document.getElementById('take-confirm-area').classList.add('hidden');
  document.getElementById('take-main-actions').classList.remove('hidden');
  document.getElementById('take-modal').classList.add('hidden');
}

function showFullTakeConfirm(message) {
  document.getElementById('take-confirm-text').textContent = message;
  document.getElementById('take-confirm-area').classList.remove('hidden');
  document.getElementById('take-main-actions').classList.add('hidden');
}

function cancelConfirmFullTake() {
  document.getElementById('take-confirm-area').classList.add('hidden');
  document.getElementById('take-main-actions').classList.remove('hidden');
}

function requestFullTakeConfirm() {
  if (!activeTakeItem) return;
  showFullTakeConfirm('stai eliminando tutto il prodotto proseguo');
}

async function confirmPartialTake() {
  if (!activeTakeItem || !supabaseClient) return;
  const parsed = parseQuantity(activeTakeItem.quantity);
  const qtyInput = document.getElementById('take-qty-input');
  const errEl = document.getElementById('take-error');

  if (!parsed) return;

  const taken = parseFloat(String(qtyInput.value).replace(',', '.'));
  if (isNaN(taken) || taken <= 0) {
    errEl.textContent = 'Inserisci una quantità valida maggiore di zero.';
    return;
  }

  const remaining = parsed.value - taken;

  if (remaining <= 0) {
    showFullTakeConfirm('stai esaurendo tutto il prodotto proseguo');
    return;
  }

  const newQtyStr = parsed.unit
    ? `${formatNumber(remaining)}${parsed.unit.length <= 2 ? '' : ' '}${parsed.unit}`
    : formatNumber(remaining);

  const { error } = await supabaseClient
    .from('freezer_items')
    .update({ quantity: newQtyStr })
    .eq('id', activeTakeItem.id);

  if (error) {
    errEl.textContent = `Errore aggiornamento: ${error.message}`;
    return;
  }

  closeTakeModal();
  loadItems();
}

async function executeConfirmedFullTake() {
  if (!activeTakeItem || !supabaseClient) return;
  const errEl = document.getElementById('take-error');
  const { error } = await supabaseClient.from('freezer_items').delete().eq('id', activeTakeItem.id);
  if (error) {
    errEl.textContent = `Errore eliminazione: ${error.message}`;
    cancelConfirmFullTake();
    return;
  }
  closeTakeModal();
  loadItems();
}

// Inizializzazione
window.addEventListener('DOMContentLoaded', () => {
  const todayStr = new Date().toISOString().split('T')[0];
  const addedInput = document.getElementById('item-added');
  const categoryInput = document.getElementById('item-category');

  if (addedInput) {
    addedInput.value = todayStr;
    addedInput.addEventListener('change', updateAutoExpiry);
    addedInput.addEventListener('input', updateAutoExpiry);
  }
  if (categoryInput) {
    categoryInput.addEventListener('change', updateAutoExpiry);
  }

  updateAutoExpiry();
  requestWakeLock();

  const sbUrl = localStorage.getItem('sb_url') || '';
  const sbKey = localStorage.getItem('sb_key') || '';
  const gemKey = localStorage.getItem('gemini_key') || '';
  const aiLimit = localStorage.getItem('ai_limit') || '15';

  document.getElementById('cfg-sb-url').value = sbUrl;
  document.getElementById('cfg-sb-key').value = sbKey;
  document.getElementById('cfg-gemini-key').value = gemKey;
  document.getElementById('cfg-ai-limit').value = aiLimit;

  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) sortSelect.value = currentSort;

  if (!sbUrl || !sbKey) {
    document.getElementById('settings-panel').classList.remove('hidden');
  } else {
    initSupabase(sbUrl, sbKey);
  }
  updateAiStatusUI();
});

function toggleSettings() {
  document.getElementById('settings-panel').classList.toggle('hidden');
}

function saveSettings() {
  const sbUrl = document.getElementById('cfg-sb-url').value.trim();
  const sbKey = document.getElementById('cfg-sb-key').value.trim();
  const gemKey = document.getElementById('cfg-gemini-key').value.trim();
  const aiLimit = document.getElementById('cfg-ai-limit').value.trim();

  localStorage.setItem('sb_url', sbUrl);
  localStorage.setItem('sb_key', sbKey);
  localStorage.setItem('gemini_key', gemKey);
  localStorage.setItem('ai_limit', aiLimit);

  document.getElementById('settings-panel').classList.add('hidden');
  initSupabase(sbUrl, sbKey);
  updateAiStatusUI();
}

function initSupabase(url, key) {
  supabaseClient = supabase.createClient(url, key);
  loadItems();
}

// Gestione Limite Giornaliero AI
function getDailyUsage() {
  const today = new Date().toISOString().split('T')[0];
  const savedDate = localStorage.getItem('ai_usage_date');
  if (savedDate !== today) {
    localStorage.setItem('ai_usage_date', today);
    localStorage.setItem('ai_usage_count', '0');
    return 0;
  }
  return parseInt(localStorage.getItem('ai_usage_count') || '0', 10);
}

function incrementUsage() {
  const count = getDailyUsage() + 1;
  localStorage.setItem('ai_usage_count', count.toString());
  updateAiStatusUI();
}

function updateAiStatusUI() {
  const gemKey = localStorage.getItem('gemini_key');
  const limit = parseInt(localStorage.getItem('ai_limit') || '15', 10);
  const used = getDailyUsage();
  const btn = document.getElementById('btn-voice');
  const status = document.getElementById('ai-status');

  if (!gemKey) {
    btn.disabled = true;
    status.textContent = "Inserisci la Gemini API Key nelle impostazioni (⚙️) per usare la voce.";
  } else if (used >= limit) {
    btn.disabled = true;
    status.textContent = `Limite giornaliero AI raggiunto (${used}/${limit}). Usa l'inserimento manuale.`;
  } else {
    btn.disabled = false;
    status.textContent = `Chiamate vocali AI usate oggi: ${used} / ${limit}`;
  }
}

// Riconoscimento Vocale (Web Speech API)
function startVoiceInput() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert("Il tuo browser non supporta la dettatura vocale.");
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.lang = 'it-IT';
  recognition.interimResults = false;

  const feedback = document.getElementById('voice-feedback');
  feedback.style.color = '#38bdf8';
  feedback.textContent = "In ascolto... parla ora.";

  recognition.onresult = async (event) => {
    const transcript = event.results[0][0].transcript;
    feedback.textContent = `Hai detto: "${transcript}". Analisi in corso...`;
    await parseWithGemini(transcript);
  };

  recognition.onerror = (event) => {
    feedback.style.color = '#f87171';
    feedback.textContent = `Errore microfono: ${event.error}`;
  };

  recognition.start();
}

// Chiamata a Gemini API per estrarre i dati e calcolare la scadenza
async function parseWithGemini(text) {
  const gemKey = (localStorage.getItem('gemini_key') || '').trim();
  const today = new Date().toISOString().split('T')[0];
  const feedback = document.getElementById('voice-feedback');

  const prompt = `Sei un assistente per la gestione di un congelatore. Oggi è il ${today}.
Analizza questa frase dell'utente: "${text}".
Estrai tutti i prodotti alimentari citati, stima la data di scadenza sicura di conservazione in freezer (-18°C) a partire da oggi (es. macinato/salsicce/piatti pronti 3 mesi, pollo/maiale/pesce magro 6 mesi, manzo/verdure/frutta 10 mesi, pane 3 mesi, formaggi 2 mesi).
Rispondi SOLO con un array JSON valido, senza markdown e senza altro testo, seguendo esattamente questa struttura:
[{"name": "Nome prodotto", "quantity": "Quantità", "category": "categoria", "expiry_date": "YYYY-MM-DD"}]`;

  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(gemKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });

    const data = await response.json();

    if (!response.ok || data.error) {
      const msg = data.error ? `${data.error.status || ''} - ${data.error.message}` : `HTTP ${response.status}`;
      throw new Error(`Errore Gemini: ${msg}`);
    }

    incrementUsage();

    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleanJson = rawText.replace(/```json|```/g, '').trim();
    const items = JSON.parse(cleanJson);

    if (Array.isArray(items) && items.length > 0 && supabaseClient) {
      const payload = items.map(it => ({ ...it, added_date: it.added_date || today }));
      const { error } = await supabaseClient.from('freezer_items').insert(payload);
      if (error) throw new Error(`Errore Supabase: ${error.message}`);
      feedback.style.color = '#4ade80';
      feedback.textContent = `Aggiunti ${items.length} prodotti!`;
      loadItems();
    } else {
      feedback.style.color = '#fbbf24';
      feedback.textContent = "Nessun prodotto riconosciuto nella frase.";
    }
  } catch (err) {
    console.error(err);
    feedback.style.color = '#f87171';
    feedback.textContent = `Dettaglio errore: ${err.message}`;
  }
}

// Inserimento Manuale
async function addManualItem(e) {
  e.preventDefault();
  if (!supabaseClient) return alert("Configura prima Supabase nelle impostazioni.");

  const name = document.getElementById('item-name').value.trim();
  const quantity = document.getElementById('item-qty').value.trim();
  const category = document.getElementById('item-category').value;
  const added_date = document.getElementById('item-added').value;
  const expiry_date = document.getElementById('item-expiry').value;

  const { error } = await supabaseClient
    .from('freezer_items')
    .insert([{ name, quantity, category, added_date, expiry_date }]);

  if (error) {
    alert("Errore salvataggio: " + error.message);
  } else {
    document.getElementById('manual-form').reset();
    document.getElementById('item-added').value = new Date().toISOString().split('T')[0];
    updateAutoExpiry();
    loadItems();
    const section = document.getElementById('add-section');
    const btn = document.getElementById('toggle-add-btn');
    section.classList.add('hidden');
    btn.textContent = '➕ Aggiungi prodotto';
  }
}

// Caricamento e Ordinamento Prodotti
function changeSortOrder(value) {
  currentSort = value;
  loadItems();
}

function sortItemsData(items) {
  const arr = [...items];
  switch (currentSort) {
    case 'expiry_desc':
      return arr.sort((a, b) => String(b.expiry_date || '').localeCompare(String(a.expiry_date || '')));
    case 'name_asc':
      return arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'it', { sensitivity: 'base' }));
    case 'name_desc':
      return arr.sort((a, b) => String(b.name || '').localeCompare(String(a.name || ''), 'it', { sensitivity: 'base' }));
    case 'expiry_asc':
    default:
      return arr.sort((a, b) => String(a.expiry_date || '').localeCompare(String(b.expiry_date || '')));
  }
}

async function loadItems() {
  if (!supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('freezer_items')
    .select('*');

  if (error) {
    console.error(error);
    return;
  }

  const sortedData = sortItemsData(data || []);
  currentItemsMap = {};
  document.getElementById('items-count').textContent = `${sortedData.length} prodotti nel freezer`;
  const list = document.getElementById('items-list');
  list.innerHTML = '';

  sortedData.forEach(item => {
    currentItemsMap[item.id] = item;

    const { isExpiringSoon, statusText } = computeExpiryDaysInfo(item.expiry_date);

    const div = document.createElement('div');
    div.className = `item ${isExpiringSoon ? 'expiring-soon' : ''}`;

    div.innerHTML = `
      <div class="item-info">
        <h3>${item.name}</h3>
        <div class="item-meta">${item.quantity} • ${statusText}</div>
      </div>
      <div class="item-actions">
        <button class="btn-take" onclick="openTakeModal('${item.id}')" title="Preleva">📤</button>
        <button class="btn-detail" onclick="openDetailModal('${item.id}')" title="Dettagli">ℹ️</button>
      </div>
    `;
    list.appendChild(div);
  });
}