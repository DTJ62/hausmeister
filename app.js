/* Oberfläche der Hausmeister-App */
{
const DEMO = !SERVER_URL, db = DEMO ? demoDb() : null;
const VERSION = typeof APP_VERSION === 'string' ? APP_VERSION : '';
// Als installierbare App läuft die Seite nur von einer echten Web-Adresse mit Manifest
const ALS_APP = /^https?:$/.test(location.protocol) && !!document.querySelector('link[rel=manifest]');
const $ = (s, w = document) => w.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const lager = {
  hole(k, sonst) { try { return JSON.parse(localStorage.getItem('hm-' + k)) ?? sonst; } catch { return sonst; } },
  setze(k, v) { try { localStorage.setItem('hm-' + k, JSON.stringify(v)); } catch {} },
  weg(k) { try { localStorage.removeItem('hm-' + k); } catch {} }
};
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

let token = lager.hole('token', ''), stand = token ? lager.hole('stand', null) : null;
let filter = lager.hole('filter', 'offen'), nurUngelesen = false, erledigtMax = 40;
let formular = null, entwuerfe = {}, sicht = '', letztesBlatt = '', netzOk = true;
const fotoPuffer = new Map();
const ROLLE = { admin: 'Administrator', hausmeister: 'Hausmeister', mitarbeiter: 'Mitarbeiter' };
const HAKEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M3 8.5l3.4 3.4L13 4.8"/></svg>';

/* ---------- Verbindung ---------- */
async function api(aktion, daten = {}) {
  const req = { ...daten, aktion, token };
  let r;
  if (DEMO) { await new Promise(f => setTimeout(f, 120)); r = verarbeite(req, db); }
  else {
    const ab = new AbortController(), uhr = setTimeout(() => ab.abort(), 45000);
    try {
      // Ohne eigenen Content-Type bleibt es eine "einfache" Anfrage, die Apps Script annimmt
      const a = await fetch(SERVER_URL, { method: 'POST', body: JSON.stringify(req), signal: ab.signal });
      r = await a.json();
      netz(true);
    } catch { netz(false); throw new Error('Keine Verbindung. Bitte erneut versuchen.'); }
    finally { clearTimeout(uhr); }
  }
  if (!r.ok) {
    if (r.code === 'ANMELDEN') abgemeldet(r.fehler);
    if (r.code === 'PIN_NEU') zeigePinPflicht();
    throw new Error(r.fehler);
  }
  if (r.stand && token === req.token) uebernimm(r.stand);
  return r;
}
function netz(ok) {
  if (ok === netzOk) return;
  netzOk = ok; hinweis();
}
function hinweis() {
  const h = $('#hinweis');
  h.hidden = netzOk && !DEMO;
  h.textContent = !netzOk ? 'Keine Verbindung. Du siehst den zuletzt geladenen Stand.' : 'Demo mit Beispieldaten. Änderungen bleiben nur auf diesem Gerät.';
}
function uebernimm(neu) {
  if (stand && stand.ich.id === neu.ich.id && neu.rev < stand.rev) return;
  stand = neu;
  lager.setze('stand', stand);
  if (!lager.hole('gelesen-' + stand.ich.id)) lager.setze('gelesen-' + stand.ich.id, { ab: DEMO ? '' : new Date().toISOString() });
  zeichne();
}
let laeuft = false;
async function abgleich() {
  if (!token || !stand || laeuft || document.hidden) return;
  laeuft = true;
  try { await api('sync', { rev: stand.rev }); } catch {} finally { laeuft = false; }
}
setInterval(abgleich, 45000);
document.addEventListener('visibilitychange', abgleich);
addEventListener('online', abgleich);

/* ---------- Datum und Text ---------- */
const TZ = 'Europe/Berlin';
const heute = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
const tag = s => new Date(s + 'T12:00:00Z').toLocaleDateString('de-DE', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const stempel = iso => {
  const d = new Date(iso), datum = d.toLocaleDateString('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
  return datum + ', ' + d.toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) + ' Uhr';
};
const wer = id => stand.benutzer.find(b => b.id === id)?.name || 'Unbekannt';
function rhythmus(w) {
  if (!w) return '';
  if (w.n === 1) return { tage: 'täglich', wochen: 'wöchentlich', monate: 'monatlich' }[w.einheit];
  return 'alle ' + w.n + ' ' + { tage: 'Tage', wochen: 'Wochen', monate: 'Monate' }[w.einheit];
}
function termin(a) {
  if (!a.faellig) return 'Ohne Termin';
  const h = heute();
  return a.faellig === h ? 'Heute' : a.faellig === terminNr(h, 'tage', 1, 1) ? 'Morgen' : tag(a.faellig);
}
const darfErledigen = () => stand.ich.rolle !== 'mitarbeiter';
const fragenZu = id => stand.nachrichten.filter(n => n.aufgabe === id).sort((a, b) => a.am < b.am ? -1 : 1);
const darfFragen = a => stand.ich.rolle !== 'mitarbeiter' && a.erstelltVon !== stand.ich.id;
const darfSchreiben = a => darfErledigen() || (a.erstelltVon === stand.ich.id && fragenZu(a.id).length > 0);
function neueFragen(a) {
  const ich = stand.ich, g = lager.hole('gelesen-' + ich.id, {}), alle = fragenZu(a.id);
  if (ich.rolle !== 'hausmeister' && a.erstelltVon !== ich.id && !alle.some(n => n.von === ich.id)) return 0;
  return alle.filter(n => n.von !== ich.id && n.am > (g[a.id] || g.ab || '')).length;
}
function alsGelesen(id) {
  const letzte = fragenZu(id).at(-1), k = 'gelesen-' + stand.ich.id, g = lager.hole(k, {});
  if (letzte && g[id] !== letzte.am) { g[id] = letzte.am; lager.setze(k, g); }
}

/* ---------- Meldungen ---------- */
let uhrMeldung;
function melde(text, knopf, tun) {
  const m = $('#meldung'); clearTimeout(uhrMeldung);
  m.innerHTML = '<span></span>' + (knopf ? '<button type="button"></button>' : '');
  m.firstChild.textContent = text; m.hidden = false;
  if (knopf) { m.lastChild.textContent = knopf; m.lastChild.onclick = () => { m.hidden = true; tun(); }; }
  uhrMeldung = setTimeout(() => m.hidden = true, knopf ? 8000 : 4500);
}
function frage(text, ja) {
  const d = $('#frage'); $('p', d).textContent = text; $('.gefahr', d).textContent = ja; d.returnValue = 'nein'; d.showModal();
  return new Promise(f => d.addEventListener('close', () => f(d.returnValue === 'ja'), { once: true }));
}
$('#frage').addEventListener('click', e => { if (e.target.value) $('#frage').close(e.target.value); });
$('#grossbild button').onclick = () => $('#grossbild').close();
async function mitKnopf(knopf, fn) {
  if (knopf?.disabled) return;
  if (knopf) knopf.disabled = true;
  try { await fn(); } catch (e) { melde(e.message); } finally { if (knopf) knopf.disabled = false; }
}

/* ---------- Anmeldung ---------- */
function abgemeldet(text) {
  token = ''; stand = null; formular = null; entwuerfe = {}; sicht = letztesBlatt = ''; fotoPuffer.clear();
  lager.weg('token'); lager.weg('stand');
  document.body.classList.remove('offen'); $('#blatt').innerHTML = '';
  $('#arbeit').hidden = $('#kontoknopf').hidden = true;
  $('#lage').textContent = 'Aufgaben rund ums Gebäude';
  const w = $('#anmeldung'); w.hidden = false;
  w.innerHTML = `<form id="anmeldeform"><h2>Anmelden</h2>
    <label>Name<input id="a-name" autocomplete="username" autocapitalize="words" required></label>
    <label>PIN<input id="a-pin" type="password" inputmode="numeric" autocomplete="current-password" required></label>
    <p class="fehler" role="alert">${esc(text)}</p><button class="knopf">Anmelden</button></form>` +
    (DEMO ? `<div class="demo"><h3>Demo ausprobieren als</h3><div class="reihe">${DEMO_NUTZER.map(n => `<button type="button" class="zweit" data-demo="${n[1]}">${ROLLE[n[0]]}</button>`).join('')}</div></div>`
      : '<p class="klein" style="margin-top:20px">Name und Start-PIN bekommst Du vom Administrator.</p>') + (installKnopf() && `<div class="reihe">${installKnopf()}</div>`);
  $('#anmeldeform').onsubmit = e => { e.preventDefault(); anmelden($('#a-name').value, $('#a-pin').value, e.submitter); };
  w.querySelectorAll('[data-demo]').forEach(k => k.onclick = () => anmelden(k.dataset.demo, DEMO_PIN, k));
}
async function anmelden(name, pin, knopf) {
  const f = $('#anmeldung .fehler'); f.textContent = ''; knopf.disabled = true;
  try {
    token = '';
    const r = await api('anmelden', { name, pin });
    token = r.token; lager.setze('token', token);
    if (r.pinNeu) zeigePinPflicht(); else uebernimm(r.stand);
  } catch (e) { f.textContent = e.message; } finally { knopf.disabled = false; }
}
const pinFelder = (altText) => `<label>${altText}<input id="p-alt" type="password" inputmode="numeric" autocomplete="current-password" required></label>
  <label>Neue PIN<small>6 bis 12 Ziffern</small><input id="p-neu" type="password" inputmode="numeric" autocomplete="new-password" required></label>
  <label>Neue PIN wiederholen<input id="p-zwei" type="password" inputmode="numeric" autocomplete="new-password" required></label><p class="fehler" role="alert"></p>`;
function pinForm(form, fertig) {
  form.onsubmit = async e => {
    e.preventDefault(); const f = $('.fehler', form), k = e.submitter; f.textContent = '';
    if ($('#p-neu').value !== $('#p-zwei').value) { f.textContent = 'Die beiden neuen PINs sind verschieden.'; return; }
    k.disabled = true;
    try { await api('pinAendern', { alt: $('#p-alt').value, neu: $('#p-neu').value }); fertig(); }
    catch (x) { f.textContent = x.message; } finally { k.disabled = false; }
  };
}
function zeigePinPflicht() {
  $('#arbeit').hidden = $('#kontoknopf').hidden = true; document.body.classList.remove('offen');
  $('#lage').textContent = 'Eigene PIN festlegen';
  const w = $('#anmeldung'); w.hidden = false;
  w.innerHTML = `<form id="pinpflicht"><h2>Eigene PIN festlegen</h2><p>Mit Deiner PIN werden Einträge Dir zugeordnet. Gib sie nicht weiter.</p>${pinFelder('Start-PIN')}<button class="knopf">Speichern</button></form>`;
  pinForm($('#pinpflicht'), () => melde('Deine PIN ist gespeichert.'));
}

/* ---------- Liste ---------- */
function zeichne() {
  if (!stand) return;
  $('#anmeldung').hidden = true; $('#anmeldung').innerHTML = '';
  $('#arbeit').hidden = $('#kontoknopf').hidden = false;
  $('#kontoknopf').textContent = stand.ich.name;
  zeichneListe(); zeichneBlatt();
}
function zeichneListe() {
  const h = heute(), offen = stand.aufgaben.filter(a => a.status === 'offen');
  const spaet = offen.filter(a => a.faellig && a.faellig < h).length;
  $('#lage').textContent = `${offen.length} offen` + (spaet ? `, ${spaet} überfällig` : '');
  document.querySelectorAll('[data-filter]').forEach(k => k.setAttribute('aria-pressed', !nurUngelesen && k.dataset.filter === filter));
  const mitNeuen = stand.aufgaben.filter(a => neueFragen(a)), u = $('#ungelesen');
  if (!mitNeuen.length) nurUngelesen = false;
  u.hidden = !mitNeuen.length;
  document.title = (mitNeuen.length ? `(${mitNeuen.length}) ` : '') + 'Hausmeister-Aufgaben';
  if (nurUngelesen) u.textContent = 'Wieder alle Aufgaben anzeigen';
  else if (mitNeuen.length === 1) {
    const a = mitNeuen[0], n = fragenZu(a.id).filter(x => x.von !== stand.ich.id).at(-1);
    u.innerHTML = `<span><strong>${a.erstelltVon === n.von ? 'Antwort' : 'Rückfrage'} von ${esc(wer(n.von))}</strong><br>${esc(a.titel)}: ${esc(n.text)}</span><span class="tu">${a.erstelltVon === stand.ich.id ? 'Antworten' : 'Ansehen'}</span>`;
    u.dataset.id = a.id;
  } else u.textContent = `Neue Nachrichten zu ${mitNeuen.length} Aufgaben anzeigen`;

  const q = $('#suche').value.trim().toLowerCase();
  let l = nurUngelesen ? mitNeuen : filter === 'offen' ? offen : stand.aufgaben;
  if (q) l = l.filter(a => [a.titel, a.ort, a.beschreibung, wer(a.erstelltVon), a.erledigtVon && wer(a.erledigtVon)].join(' ').toLowerCase().includes(q));
  const woche = terminNr(h, 'tage', 1, 7), o = l.filter(a => a.status === 'offen');
  o.sort((a, b) => (a.faellig || '9') < (b.faellig || '9') ? -1 : (a.faellig || '9') > (b.faellig || '9') ? 1 : b.dringend - a.dringend || (a.erstelltAm < b.erstelltAm ? -1 : 1));
  const fertig = l.filter(a => a.status === 'erledigt').sort((a, b) => a.erledigtAm < b.erledigtAm ? 1 : -1);
  const gruppen = [
    ['Überfällig', o.filter(a => a.faellig && a.faellig < h), 'rot'], ['Heute', o.filter(a => a.faellig === h)],
    ['Nächste 7 Tage', o.filter(a => a.faellig > h && a.faellig <= woche)], ['Ohne Termin', o.filter(a => !a.faellig)],
    ['Später', o.filter(a => a.faellig > woche)], ['Erledigt', fertig]
  ].filter(g => g[1].length);
  $('#liste').innerHTML = gruppen.map(([t, x, k]) => `<h2 class="gruppe ${k || ''}"><span>${t}</span><span>${x.length}</span></h2><ul>${(t === 'Erledigt' ? x.slice(0, erledigtMax) : x).map(zeile).join('')}</ul>` +
    (t === 'Erledigt' && x.length > erledigtMax ? '<button type="button" class="zweit" data-mehr style="margin-top:12px">Ältere anzeigen</button>' : '')).join('') ||
    `<p class="leer">${q ? 'Keine Aufgabe passt zur Suche.' : filter === 'offen' ? 'Keine offenen Aufgaben.' : 'Noch keine Aufgaben. Trag die erste ein.'}</p>`;
}
function zeile(a) {
  const neu = neueFragen(a), zu = a.status === 'erledigt', n = fragenZu(a.id).length;
  const infos = [a.ort, zu ? '' : termin(a), rhythmus(a.wiederholung), a.fotos.length ? (a.fotos.length === 1 ? '1 Foto' : a.fotos.length + ' Fotos') : '', n ? (n === 1 ? '1 Rückfrage' : n + ' Rückfragen') : ''].filter(Boolean);
  return `<li class="zeile ${sicht === 'aufgabe-' + a.id ? 'aktiv' : ''}">` +
    (zu ? `<span class="haken zu" style="display:grid;place-items:center"><i>${HAKEN}</i></span>` : darfErledigen() ? `<button type="button" class="haken" data-erledigen="${esc(a.id)}" aria-label="${esc(a.titel)} als erledigt melden"><i></i></button>` : '') +
    `<a href="#aufgabe-${esc(a.id)}"><strong>${esc(a.titel)}</strong><span class="klein">${esc(infos.join(' · '))}</span>` +
    (zu ? `<span class="fertig">Erledigt ${esc(stempel(a.erledigtAm))}, ${esc(wer(a.erledigtVon))}</span>` : `<span class="klein">Von ${esc(wer(a.erstelltVon))}</span>`) +
    ((a.dringend && !zu) || neu ? `<span>${a.dringend && !zu ? '<span class="marke">Dringend</span> ' : ''}${neu ? `<span class="marke">${a.erstelltVon === stand.ich.id ? 'Neue Rückfrage' : 'Neue Nachricht'}</span>` : ''}</span>` : '') + '</a>' + (!zu && darfFragen(a) ? `<button type="button" class="zweit fragen" data-fragen="${esc(a.id)}" aria-label="Rückfrage zu ${esc(a.titel)}">Rückfrage</button>` : '') + '</li>';
}
$('#links').addEventListener('click', e => {
  const f = e.target.closest('[data-filter]'), k = e.target.closest('[data-erledigen]');
  if (f) { filter = f.dataset.filter; nurUngelesen = false; lager.setze('filter', filter); zeichneListe(); }
  if (k) erledige(k.dataset.erledigen, k);
  if (e.target.closest('[data-mehr]')) { erledigtMax += 100; zeichneListe(); }
  const fr = e.target.closest('[data-fragen]'), u = e.target.closest('#ungelesen');
  if (fr) zurFrage(fr.dataset.fragen);
  if (u) { if (u.dataset.id && $('.tu', u)) zurFrage(u.dataset.id); else { nurUngelesen = !nurUngelesen; zeichneListe(); } }
});
$('#suche').addEventListener('input', () => stand && zeichneListe());
const erledige = (id, knopf) => mitKnopf(knopf, async () => {
  await api('erledigen', { id });
  const a = stand.aufgaben.find(x => x.id === id), f = a && stand.aufgaben.find(x => x.id === a.folge);
  melde(f ? `Erledigt. Nächster Termin: ${tag(f.faellig)}` : 'Als erledigt gemeldet.', 'Rückgängig', () => mitKnopf(null, () => api('wiederOeffnen', { id })));
});

/* ---------- Rechtes Blatt: Details, Formular, Konto ---------- */
function zurFrage(id) {
  const da = () => { const t = $('#fragetext'); if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); } };
  if (location.hash === '#aufgabe-' + id) return da();
  location.hash = 'aufgabe-' + id; zeichneBlatt(); zeichneListe(); da();
}
function geheZu(ziel) { location.replace('#' + ziel); }
addEventListener('hashchange', () => stand && (zeichneBlatt(), zeichneListe()));
const zurueck = t => `<div class="oben${t ? '' : ' nurklein'}"><a href="#liste" class="knopf zweit">${t || 'Zur Liste'}</a></div>`;

function zeichneBlatt() {
  let ziel = ''; try { ziel = decodeURIComponent(location.hash.slice(1)); } catch {}
  const b = $('#blatt'), neu = ziel !== sicht;
  sicht = ziel;
  const [art, ...rest] = ziel.split('-'), id = rest.join('-');
  document.body.classList.toggle('offen', ['neu', 'konto', 'aufgabe', 'bearbeiten'].includes(art));
  if (neu) b.scrollTop = 0;
  if (art === 'neu' || art === 'bearbeiten') {
    if (neu || !formular) zeigeFormular(art === 'neu' ? null : stand.aufgaben.find(a => a.id === id), art);
    return; // laufende Eingaben nie überschreiben
  }
  formular = null;
  if (art === 'konto') { if (neu) zeigeKonto(); return; }
  if (art === 'aufgabe') { zeigeAufgabe(stand.aufgaben.find(a => a.id === id), neu); return; }
  b.innerHTML = '<p class="leer">Wähle links eine Aufgabe aus oder trag eine neue ein.</p>'; letztesBlatt = '';
}

function zeigeAufgabe(a, neu) {
  const b = $('#blatt');
  if (!a) { b.innerHTML = zurueck() + '<p class="leer">Diese Aufgabe gibt es nicht mehr.</p>'; letztesBlatt = ''; return; }
  if (!document.hidden) alsGelesen(a.id);
  const ich = stand.ich, zu = a.status === 'erledigt', fr = fragenZu(a.id);
  const eigen = ich.rolle === 'admin' || a.erstelltVon === ich.id;
  const html = zurueck() + `<h2>${esc(a.titel)}</h2>${a.dringend && !zu ? '<p style="margin-top:8px"><span class="marke">Dringend</span></p>' : ''}
    ${zu ? `<p class="erledigt"><strong>Erledigt</strong><br>${esc(stempel(a.erledigtAm))}<br>von ${esc(wer(a.erledigtVon))}</p>` : ''}
    ${a.beschreibung ? `<p class="vor block">${esc(a.beschreibung)}</p>` : ''}
    ${a.fotos.length ? `<div class="fotos block">${a.fotos.map(f => `<button type="button" class="bild" data-foto="${esc(f)}" aria-label="Foto vergrößern">Lädt</button>`).join('')}</div>` : ''}
    <dl>${a.ort ? `<dt>Ort</dt><dd>${esc(a.ort)}</dd>` : ''}<dt>Termin</dt><dd>${esc(termin(a))}</dd>
    ${a.wiederholung ? `<dt>Wiederholung</dt><dd>${esc(rhythmus(a.wiederholung))}</dd>` : ''}
    <dt>Erstellt von</dt><dd>${esc(wer(a.erstelltVon))}, ${esc(stempel(a.erstelltAm))}</dd></dl>
    <div class="reihe">${!zu && darfErledigen() ? '<button type="button" class="knopf" data-tun="erledigen">Als erledigt melden</button>' : ''}
    ${zu && (ich.rolle === 'admin' || a.erledigtVon === ich.id) ? '<button type="button" class="zweit" data-tun="oeffnen">Wieder öffnen</button>' : ''}
    ${!zu && eigen ? `<a class="knopf zweit" href="#bearbeiten-${esc(a.id)}">Bearbeiten</a>` : ''}
    ${ich.rolle === 'admin' || (!zu && eigen) ? '<button type="button" class="zweit" data-tun="loeschen">Löschen</button>' : ''}</div>
    ${!fr.length && !darfSchreiben(a) ? '' : `<section class="block" style="margin-top:36px"><h3 style="margin-bottom:10px">${fr.length ? 'Rückfragen' : 'Rückfrage zur Aufgabe'}</h3>
    <ul class="verlauf">${fr.map(n => `<li class="${n.von === ich.id ? 'ich' : ''}"><strong>${esc(wer(n.von))}</strong> <span class="klein">${esc(stempel(n.am))}</span><p class="vor">${esc(n.text)}</p></li>`).join('')}</ul>
    ${darfSchreiben(a) ? `<form id="frageform" style="gap:10px"><textarea id="fragetext" maxlength="1000" aria-label="Rückfrage oder Antwort" placeholder="${a.erstelltVon === ich.id ? 'Antwort schreiben' : 'Rückfrage an ' + esc(wer(a.erstelltVon))}"></textarea><button class="knopf" style="justify-self:start">${a.erstelltVon === ich.id ? 'Antwort senden' : 'Rückfrage senden'}</button></form>` : ''}</section>`}`;
  if (!neu && html === letztesBlatt) return;
  const hatte = document.activeElement?.id === 'fragetext', y = b.scrollTop;
  b.innerHTML = html; letztesBlatt = html;
  const t = $('#fragetext');
  if (!neu) b.scrollTop = y;
  if (t) {
  t.value = entwuerfe[a.id]?.text || '';
  t.oninput = () => entwuerfe[a.id] = { id: entwuerfe[a.id]?.id || uuid(), text: t.value };
  if (!neu && hatte) t.focus();
  $('#frageform').onsubmit = e => {
    e.preventDefault(); const w = entwuerfe[a.id];
    if (!w?.text.trim()) { t.focus(); return; }
    mitKnopf(e.submitter, async () => {
      const gesendet = w.text;
      t.readOnly = true;
      try { delete entwuerfe[a.id]; await api('rueckfrage', { aufgabe: a.id, id: w.id, text: gesendet }); melde(a.erstelltVon === stand.ich.id ? 'Antwort gesendet.' : `Rückfrage an ${wer(a.erstelltVon)} gesendet.`); }
      catch (x) { entwuerfe[a.id] = w; throw x; } finally { t.readOnly = false; }
    });
  };
  }
  b.querySelectorAll('[data-foto]').forEach(k => ladeFoto(k.dataset.foto).then(src => {
    k.innerHTML = '<img alt="Foto zur Aufgabe">'; k.firstChild.src = src;
    k.onclick = () => { $('#grossbild img').src = src; $('#grossbild').showModal(); };
  }).catch(() => k.textContent = 'Nicht geladen'));
  b.querySelectorAll('[data-tun]').forEach(k => k.onclick = async () => {
    if (k.dataset.tun === 'erledigen') return erledige(a.id, k);
    if (k.dataset.tun === 'oeffnen') return mitKnopf(k, () => api('wiederOeffnen', { id: a.id }));
    const text = a.wiederholung && !zu ? 'Diese Aufgabe und alle künftigen Termine löschen? Rückfragen und Fotos werden mitgelöscht.' : 'Diese Aufgabe mit Rückfragen und Fotos endgültig löschen?';
    if (await frage(text, 'Löschen')) mitKnopf(k, async () => { await api('aufgabeLoeschen', { id: a.id }); geheZu('liste'); melde('Aufgabe gelöscht.'); });
  });
}
function ladeFoto(id) {
  if (!fotoPuffer.has(id)) {
    const p = api('foto', { id }).then(r => 'data:image/jpeg;base64,' + r.jpeg);
    fotoPuffer.set(id, p); p.catch(() => fotoPuffer.delete(id));
  }
  return fotoPuffer.get(id);
}

/* ---------- Formular ---------- */
function zeigeFormular(a, art) {
  const b = $('#blatt'); letztesBlatt = '';
  if (art !== 'neu' && !a) { b.innerHTML = zurueck() + '<p class="leer">Diese Aufgabe gibt es nicht mehr.</p>'; return; }
  const f = formular = { id: a?.id || uuid(), neu: !a, basis: a?.geaendertAm, fotos: (a?.fotos || []).map(id => ({ id })) };
  const w = a?.wiederholung, wahl = !w ? '' : w.n === 1 && w.einheit !== 'tage' ? w.einheit : 'frei';
  const orte = [...new Set(stand.aufgaben.map(x => x.ort).filter(Boolean))].sort();
  b.innerHTML = zurueck('Abbrechen') + `<form id="aufgabenform"><h2>${a ? 'Aufgabe bearbeiten' : 'Aufgabe eintragen'}</h2>
    <label>Was ist zu tun?<input id="f-titel" maxlength="120" required value="${esc(a?.titel)}"></label>
    <label>Ort<input id="f-ort" maxlength="120" list="orte" value="${esc(a?.ort)}"><datalist id="orte">${orte.map(o => `<option value="${esc(o)}">`).join('')}</datalist></label>
    <label>Beschreibung<textarea id="f-text" maxlength="2000">${esc(a?.beschreibung)}</textarea></label>
    <div class="feld"><span>Fotos</span><div class="fotos" id="f-fotos"></div>
      <div class="reihe" style="margin-top:4px"><button type="button" class="zweit" id="nurhandy">Foto aufnehmen</button><button type="button" class="zweit" id="f-waehlen">Bild auswählen</button></div>
      <input type="file" id="f-kamera" accept="image/*" capture="environment" hidden><input type="file" id="f-datei" accept="image/*" multiple hidden></div>
    <div class="zwei"><label><span id="f-datumtext">Termin</span><input id="f-datum" type="date" value="${esc(a?.faellig)}"></label>
    <label>Wiederholung<select id="f-wdh"><option value="">Einmalig</option><option value="wochen">Wöchentlich</option><option value="monate">Monatlich</option><option value="frei">Eigener Zeitraum</option></select></label></div>
    <div class="serie" id="f-frei"><span>Alle</span><input id="f-n" type="number" inputmode="numeric" min="1" max="365" aria-label="Anzahl" value="${w?.n || 2}"><select id="f-einheit" aria-label="Einheit"><option value="tage">Tage</option><option value="wochen">Wochen</option><option value="monate">Monate</option></select></div>
    <label class="schalter"><input type="checkbox" id="f-dringend" ${a?.dringend ? 'checked' : ''}>Dringend</label>
    <p class="fehler" role="alert"></p><p class="klein">Ersteller: ${esc(a ? wer(a.erstelltVon) : stand.ich.name)}</p>
    <button class="knopf">${a ? 'Änderungen speichern' : 'Aufgabe speichern'}</button></form>`;
  $('#f-wdh').value = wahl; $('#f-einheit').value = w?.einheit || 'wochen';
  const serie = () => {
    const v = $('#f-wdh').value;
    $('#f-frei').hidden = v !== 'frei'; $('#f-datumtext').textContent = v ? 'Erster Termin' : 'Termin (optional)';
    $('#f-datum').required = !!v; if (v && !$('#f-datum').value) $('#f-datum').value = heute();
  };
  $('#f-wdh').onchange = serie; serie(); zeigeFotos();
  $('#nurhandy').onclick = () => $('#f-kamera').click(); $('#f-waehlen').onclick = () => $('#f-datei').click();
  $('#f-kamera').onchange = $('#f-datei').onchange = async e => {
    const dateien = [...e.target.files]; e.target.value = '';
    f.arbeitet = (f.arbeitet || 0) + 1;
    try { for (const d of dateien) {
      if (f.fotos.length >= MAX_FOTOS) { melde(`Höchstens ${MAX_FOTOS} Fotos je Aufgabe.`); break; }
      try { const jpeg = await verkleinere(d); if (f.fotos.length < MAX_FOTOS) f.fotos.push({ jpeg }); }
      catch { melde('Dieses Bild kann nicht gelesen werden.'); }
    } } finally { f.arbeitet--; }
    if (formular === f) zeigeFotos();
  };
  $('#aufgabenform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, fe = $('#aufgabenform .fehler'), v = $('#f-wdh').value;
    if (f.arbeitet) { fe.textContent = 'Bitte einen Moment, ein Foto wird noch verarbeitet.'; return; }
    fe.textContent = ''; k.disabled = true; const t = k.textContent; k.textContent = 'Wird gespeichert';
    try {
      await api('aufgabeSpeichern', { neu: f.neu, basis: f.basis, aufgabe: {
        id: f.id, titel: $('#f-titel').value, ort: $('#f-ort').value, beschreibung: $('#f-text').value, faellig: $('#f-datum').value,
        dringend: $('#f-dringend').checked, fotos: f.fotos, wiederholung: !v ? null : v === 'frei' ? { n: +$('#f-n').value, einheit: $('#f-einheit').value } : { n: 1, einheit: v } } });
      melde('Aufgabe gespeichert.');
      if (formular === f) geheZu('aufgabe-' + f.id);
    } catch (x) { fe.textContent = x.message; } finally { k.disabled = false; k.textContent = t; }
  };
}
function zeigeFotos() {
  const w = $('#f-fotos'), f = formular; w.innerHTML = '';
  w.hidden = !f.fotos.length;
  f.fotos.forEach((x, i) => {
    const d = document.createElement('div'); d.className = 'bild';
    d.innerHTML = '<img alt="Ausgewähltes Foto"><button type="button" class="weg" aria-label="Foto entfernen">✕</button>';
    (x.id ? ladeFoto(x.id) : Promise.resolve('data:image/jpeg;base64,' + x.jpeg)).then(s => d.firstChild.src = s, () => {});
    d.lastChild.onclick = () => { f.fotos.splice(i, 1); zeigeFotos(); };
    w.append(d);
  });
}
/* Verkleinert auf höchstens 1600 Pixel; entfernt dabei auch Standortdaten aus dem Bild */
async function verkleinere(datei) {
  const url = URL.createObjectURL(datei);
  try {
    const i = new Image(); i.src = url; await i.decode();
    const s = Math.min(1, 1600 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(i.naturalWidth * s); c.height = Math.round(i.naturalHeight * s);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(i, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .78).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Konto und Benutzer ---------- */
function zeigeKonto() {
  const b = $('#blatt'), ich = stand.ich; letztesBlatt = '';
  b.innerHTML = zurueck() + `<h2>${esc(ich.name)}</h2><p class="klein">${ROLLE[ich.rolle]}</p><div class="reihe"><button type="button" class="zweit" id="k-ab">Abmelden</button></div>
    ${ich.rolle === 'admin' ? '<section class="block" style="margin-top:36px"><div class="oben"><h3>Benutzer</h3><button type="button" class="knopf" id="k-neu">Benutzer anlegen</button></div><div id="k-form"></div><ul class="nutzer" id="k-liste"></ul></section>' : ''}
    <section class="block" style="margin-top:36px"><h3 style="margin-bottom:12px">Hinweis per E-Mail</h3><form id="k-mail"><label>E-Mail-Adresse<small>Du bekommst eine Nachricht, sobald eine Rückfrage oder Antwort für Dich eingeht. Leer lassen für keine Hinweise.</small><input id="k-email" type="email" maxlength="120" autocomplete="email" value="${esc(ich.email)}"></label><button class="knopf" style="justify-self:start">E-Mail speichern</button></form></section>
    <section class="block" style="margin-top:36px"><h3 style="margin-bottom:12px">PIN ändern</h3><form id="k-pin">${pinFelder('Bisherige PIN')}<button class="knopf" style="justify-self:start">PIN speichern</button></form></section>
    ${VERSION ? `<section class="block" style="margin-top:36px"><h3 style="margin-bottom:6px">App</h3><p class="klein">Version ${esc(VERSION)}${DEMO ? ', Demo' : ''}</p><div class="reihe" style="margin-top:10px">${installKnopf()}${ALS_APP ? '<button type="button" class="zweit" id="k-update">Nach Updates suchen</button>' : ''}</div></section>` : ''}`;
  if ($('#k-update')) $('#k-update').onclick = e => mitKnopf(e.target, () => pruefeUpdate('manuell'));
  $('#k-ab').onclick = e => mitKnopf(e.target, async () => { try { await api('abmelden'); } finally { geheZu('liste'); abgemeldet(''); } });
  $('#k-mail').onsubmit = e => { e.preventDefault(); mitKnopf(e.submitter, async () => { await api('mailAendern', { email: $('#k-email').value }); melde('E-Mail-Einstellung gespeichert.'); }); };
  pinForm($('#k-pin'), () => { $('#k-pin').reset(); melde('Deine PIN ist geändert.'); });
  if (ich.rolle === 'admin') { $('#k-neu').onclick = () => nutzerForm(null); nutzerListe(); }
}
function nutzerListe() {
  const l = $('#k-liste');
  l.innerHTML = [...stand.benutzer].sort((a, b) => b.aktiv - a.aktiv || a.name.localeCompare(b.name, 'de')).map(n =>
    `<li><span class="${n.aktiv ? '' : 'aus'}">${esc(n.name)}<br><span class="klein">${ROLLE[n.rolle]}${n.aktiv ? '' : ', gesperrt'}</span></span><button type="button" class="zweit" data-nutzer="${esc(n.id)}">Ändern</button></li>`).join('');
  l.onclick = e => { const id = e.target.dataset.nutzer; if (id) nutzerForm(stand.benutzer.find(n => n.id === id)); };
}
function nutzerForm(n) {
  const w = $('#k-form');
  w.innerHTML = `<form style="background:var(--flaeche);padding:18px;border-radius:8px;margin-bottom:14px"><h3>${n ? 'Benutzer ändern' : 'Neuer Benutzer'}</h3>
    <label>Name<input id="n-name" maxlength="80" required autocomplete="off" value="${esc(n?.name)}"></label>
    <label>Rolle<select id="n-rolle"><option value="mitarbeiter">Mitarbeiter: eintragen und rückfragen</option><option value="hausmeister">Hausmeister: zusätzlich erledigt melden</option><option value="admin">Administrator: alles und Benutzer verwalten</option></select></label>
    <label>E-Mail (optional)<small>Für Hinweise auf Rückfragen</small><input id="n-mail" type="email" maxlength="120" autocomplete="off" value="${esc(n?.email)}"></label>
    <label>${n ? 'Neue Start-PIN' : 'Start-PIN'}<small>${n ? 'Leer lassen, wenn die PIN bleiben soll' : '6 bis 12 Ziffern; wird bei der ersten Anmeldung geändert'}</small><input id="n-pin" inputmode="numeric" autocomplete="off" ${n ? '' : 'required'}></label>
    ${n ? `<label class="schalter"><input type="checkbox" id="n-aktiv" ${n.aktiv ? 'checked' : ''}>Darf sich anmelden</label>` : ''}
    <p class="fehler" role="alert"></p><div class="reihe" style="margin:0"><button class="knopf">Speichern</button><button type="button" class="zweit" id="n-ab">Abbrechen</button></div></form>`;
  if (n) $('#n-rolle').value = n.rolle;
  $('#n-ab').onclick = () => w.innerHTML = '';
  $('form', w).onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('.fehler', w); f.textContent = ''; k.disabled = true;
    try {
      await api('benutzerSpeichern', { benutzer: { id: n?.id, name: $('#n-name').value, rolle: $('#n-rolle').value, email: $('#n-mail').value, pin: $('#n-pin').value.trim(), aktiv: n ? $('#n-aktiv').checked : true } });
      zeigeKonto(); melde('Benutzer gespeichert.');
    } catch (x) { f.textContent = x.message; k.disabled = false; }
  };
  $('#n-name').focus();
}

/* ---------- Installation als App ---------- */
let installFrage = null;
const istInstalliert = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installKnopf() { return ALS_APP && !istInstalliert() ? '<button type="button" class="zweit" data-install>Als App installieren</button>' : ''; }
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installFrage = e; });
addEventListener('appinstalled', () => {
  installFrage = null;
  document.querySelectorAll('[data-install]').forEach(k => k.hidden = true);
  melde('Die App ist installiert.');
});
document.addEventListener('click', async e => {
  if (!e.target.closest('[data-install]')) return;
  if (!installFrage) return zeigeInstallHilfe();
  const f = installFrage; installFrage = null; // Der Browser erlaubt jede Abfrage nur einmal
  try { await f.prompt(); await f.userChoice; } catch {}
});
function zeigeInstallHilfe() {
  const ua = navigator.userAgent, ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), android = /Android/.test(ua);
  const wege = [
    ['iPhone und iPad', ios, ['Diese Seite in Safari öffnen.', 'Auf das Teilen-Symbol tippen (Quadrat mit Pfeil nach oben).', '„Zum Home-Bildschirm“ wählen und mit „Hinzufügen“ bestätigen.']],
    ['Android', android, ['Diese Seite in Chrome öffnen.', 'Oben rechts das Menü mit den drei Punkten öffnen.', '„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.']],
    ['PC und Mac', !ios && !android, ['Diese Seite in Chrome oder Edge öffnen.', 'Rechts in der Adressleiste auf das Installationssymbol klicken oder im Browser-Menü „App installieren“ wählen.', 'Mit „Installieren“ bestätigen. In Safari am Mac: Menü „Ablage“, dann „Zum Dock hinzufügen“.']]
  ].sort((a, b) => b[1] - a[1]);
  const block = w => `<h3>${w[0]}</h3><ol>${w[2].map(s => `<li>${s}</li>`).join('')}</ol>`;
  $('#info div').innerHTML = '<h2>Als App installieren</h2>' + block(wege[0]) + '<details><summary>Andere Geräte</summary>' + wege.slice(1).map(block).join('') + '</details>';
  $('#info').showModal();
}
$('#info button').onclick = () => $('#info').close();

/* ---------- Automatische Update-Prüfung ---------- */
const APP_DATEIEN = ['./', 'index.html', 'style.css', 'version.js', 'config.js', 'kern.js', 'demo.js', 'app.js', 'sw.js', 'manifest.webmanifest'];
let neueVersion = '', letztePruefung = 0;
// Niemals mitten in einer Eingabe neu laden
const tipptGerade = () => !!formular || !!document.querySelector('dialog[open], #k-form form') || Object.values(entwuerfe).some(w => w.text.trim()) ||
  /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || [...document.querySelectorAll('#anmeldung input')].some(i => i.value);
async function pruefeUpdate(art) {
  if (!ALS_APP || !VERSION) return;
  letztePruefung = Date.now();
  let gefunden = '';
  try {
    const t = await fetch('version.js?t=' + letztePruefung, { cache: 'no-store' }).then(r => r.ok ? r.text() : '');
    gefunden = (/APP_VERSION\s*=\s*'([^']+)'/.exec(t) || [])[1] || '';
  } catch {}
  if (!gefunden) { if (art === 'manuell') melde('Die Prüfung ist gerade nicht möglich.'); return; }
  if (gefunden === VERSION) {
    neueVersion = ''; $('#update').hidden = true;
    if (art === 'manuell') melde(`Die App ist aktuell (${VERSION}).`);
    return;
  }
  neueVersion = gefunden;
  let versucht = ''; try { versucht = sessionStorage.getItem('hm-update'); } catch {}
  // Beim Start sofort laden, sonst nur anbieten. Jede Version höchstens einmal automatisch, damit nie eine Schleife entsteht.
  if (art === 'manuell' || (art === 'start' && versucht !== gefunden && !tipptGerade())) return aktualisiere();
  $('#update span').textContent = `Eine neue Version ist verfügbar (${gefunden}).`;
  $('#update').hidden = false;
}
async function aktualisiere() {
  $('#update button').disabled = true;
  try { sessionStorage.setItem('hm-update', neueVersion); } catch {}
  try {
    await Promise.all(APP_DATEIEN.map(d => fetch(d, { cache: 'reload' }))); // frische Dateien am Browser-Zwischenspeicher vorbei holen
    if ('caches' in self) for (const n of await caches.keys()) if (n.startsWith('hausmeister-')) await caches.delete(n);
    const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
    if (reg) await reg.update();
  } catch {}
  location.reload();
}
if (ALS_APP) {
  $('#update button').onclick = aktualisiere;
  setInterval(() => pruefeUpdate(), 30 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - letztePruefung > 10 * 60000) pruefeUpdate(); });
}

/* ---------- Start ---------- */
hinweis();
if (token && stand) { zeichne(); abgleich(); }
else if (token) api('sync', {}).catch(e => { if (token && !$('#pinpflicht')) abgemeldet(e.message); });
else abgemeldet('');
if (ALS_APP && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
pruefeUpdate('start');
}
