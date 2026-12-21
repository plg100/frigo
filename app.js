// Registrazione Service Worker per PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js');
}

let supabaseClient = null;
let sortAscending = false; // false = decrescente (data più lontana in alto), true = crescente
let wakeLock = null;

// Durata in mesi per il calcolo automatico della scadenza manuale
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

  const monthsToAdd = CATEGORY_MONTHS[categoryInput.value] || 6;
  const parts = addedInput.value.split('-').map(Number);
  const year = parts[0];
  const month = parts[1] - 1; // 0-11
  const day = parts[2];

  // Calcolo sicuro che evita slittamenti sui mesi da 28/30 giorni
  const target = new Date(year, month + monthsToAdd, 1);
  const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, maxDay));

  const yyyy = target.getFullYear();
  const mm = String(target.getMonth() + 1).padStart(2, '0');
  const dd = String(target.getDate()).padStart(2, '0');
  expiryInput.value = `${yyyy}-${mm}-${dd}`;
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
      const { error } = await supabaseClient.from('freezer_items').insert(items);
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
    // Chiude automaticamente la sezione dopo il salvataggio manuale
    const section = document.getElementById('add-section');
    const btn = document.getElementById('toggle-add-btn');
    section.classList.add('hidden');
    btn.textContent = '➕ Aggiungi prodotto';
  }
}

// Caricamento e Ordinamento Prodotti
function toggleSortOrder() {
  sortAscending = !sortAscending;
  document.getElementById('sort-btn').textContent = sortAscending ? "Ordine: Crescente ↑" : "Ordine: Decrescente ↓";
  loadItems();
}

async function loadItems() {
  if (!supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('freezer_items')
    .select('*')
    .order('expiry_date', { ascending: sortAscending });

  if (error) {
    console.error(error);
    return;
  }

  document.getElementById('items-count').textContent = `${data.length} prodotti nel freezer`;
  const list = document.getElementById('items-list');
  list.innerHTML = '';

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  data.forEach(item => {
    const expDate = new Date(item.expiry_date + 'T00:00:00');
    const diffDays = Math.ceil((expDate - today) / (1000 * 60 * 60 * 24));
    const isExpiringSoon = diffDays < 10;

    const div = document.createElement('div');
    div.className = `item ${isExpiringSoon ? 'expiring-soon' : ''}`;

    const formattedDate = expDate.toLocaleDateString('it-IT');
    const statusText = diffDays < 0 
      ? `Scaduto da ${Math.abs(diffDays)} gg` 
      : `Scade tra ${diffDays} gg`;

    div.innerHTML = `
      <div class="item-info">
        <h3>${item.name}</h3>
        <div class="item-meta">${item.quantity} • Scad: ${formattedDate} (${statusText})</div>
      </div>
      <button class="btn-del" onclick="deleteItem('${item.id}')" title="Rimuovi">🗑️</button>
    `;
    list.appendChild(div);
  });
}

// Eliminazione Prodotto
async function deleteItem(id) {
  if (!confirm("Rimuovere questo prodotto dal freezer?")) return;
  const { error } = await supabaseClient.from('freezer_items').delete().eq('id', id);
  if (!error) loadItems();
}