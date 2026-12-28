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
// Ein Server-Stand aus einer älteren Fassung kennt die neuen Listen noch nicht
const ergaenze = s => { if (s) { s.orte ||= []; s.anlagen ||= []; s.einstellungen ||= { bereiche: [], schnell: [] }; } return s; };

let token = lager.hole('token', ''), stand = token ? ergaenze(lager.hole('stand', null)) : null;
let filter = lager.hole('filter', ''), bereich = lager.hole('bereich', ''), nurUngelesen = false;
let archiv = [], archivFragen = [], archivWeiter = true;
let formular = null, vorgabe = null, entwuerfe = {}, sicht = '', letztesBlatt = '', netzOk = true, ortInArbeit = '';
let schlange = [];
const merk = {}, pruefung = {}, abschluss = {}; // Eingaben, die ein Neuzeichnen überleben müssen
const fotoPuffer = new Map();
const ROLLE = { admin: 'Administrator', hausmeister: 'Hausmeister', mitarbeiter: 'Mitarbeiter' };
const HAKEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M3 8.5l3.4 3.4L13 4.8"/></svg>';
const RUNDGAENGE = {
  'Feuerlöscher (Sichtprüfung)': ['Feuerlöscher am Platz und frei zugänglich', 'Plombe und Sicherung unbeschädigt', 'Prüfplakette gültig', 'Hinweisschild vorhanden'],
  'Notbeleuchtung und Fluchtwege': ['Rettungszeichen leuchten', 'Notleuchten beim Test in Ordnung', 'Fluchtwege frei', 'Notausgänge lassen sich öffnen'],
  'Winterdienst': ['Eingänge geräumt und gestreut', 'Parkplatz geräumt', 'Streugut ausreichend vorhanden'],
  'Außenanlage': ['Wege sauber', 'Mülltonnen in Ordnung', 'Außenbeleuchtung funktioniert', 'Keine Schäden an Fassade und Zaun']
};
const Sprache = window.SpeechRecognition || window.webkitSpeechRecognition;
const istIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const istExtern = () => location.hash.startsWith('#extern-');

/* ---------- Verbindung ---------- */
async function ruf(req, sekunden = 45) {
  if (DEMO) { await new Promise(f => setTimeout(f, 120)); return verarbeite(JSON.parse(JSON.stringify(req)), db); }
  const ab = new AbortController(), uhr = setTimeout(() => ab.abort(), sekunden * 1000);
  try {
    // Ohne eigenen Content-Type bleibt es eine "einfache" Anfrage, die Apps Script annimmt
    const a = await fetch(SERVER_URL, { method: 'POST', body: JSON.stringify(req), signal: ab.signal });
    const r = await a.json();
    netz(true);
    return r;
  } catch { netz(false); throw Object.assign(new Error('Keine Verbindung. Bitte erneut versuchen.'), { netz: true }); }
  finally { clearTimeout(uhr); }
}
async function api(aktion, daten = {}, sekunden) {
  const req = { ...daten, aktion, token }, r = await ruf(req, sekunden);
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
  stand = ergaenze(neu);
  lager.setze('stand', stand);
  if (!lager.hole('gelesen-' + stand.ich.id)) lager.setze('gelesen-' + stand.ich.id, { ab: DEMO ? '' : new Date().toISOString() });
  zeichne();
}
let laeuft = false;
async function abgleich() {
  if (!token || !stand || laeuft || document.hidden) return;
  laeuft = true;
  try { await api('sync', { rev: stand.rev }); sendeSchlange(); } catch {} finally { laeuft = false; }
}
setInterval(abgleich, 45000);
document.addEventListener('visibilitychange', abgleich);
addEventListener('online', abgleich);

/* ---------- Warteschlange für Meldungen ohne Netz ---------- */
const speicher = {
  p: null,
  oeffne() {
    return this.p ||= new Promise((ok, nein) => {
      const r = indexedDB.open('hausmeister', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ok(r.result); r.onerror = () => nein(r.error);
    });
  },
  async hole(k) {
    try {
      const d = await this.oeffne();
      return await new Promise((ok, nein) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => nein(r.error); });
    } catch { return undefined; }
  },
  async setze(k, v) {
    try {
      const d = await this.oeffne();
      await new Promise((ok, nein) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = ok; t.onerror = () => nein(t.error); });
    } catch {}
  }
};
async function inSchlange(eintrag) { schlange.push(eintrag); await speicher.setze('schlange', schlange); }
async function ausSchlange(id) { schlange = schlange.filter(x => x.id !== id); await speicher.setze('schlange', schlange); if (stand) zeichneListe(); }
let sendet = false;
async function sendeSchlange() {
  if (sendet || !token || !stand) return;
  sendet = true;
  try {
    for (const x of schlange.filter(y => y.benutzer === stand.ich.id)) {
      try { await api('aufgabeSpeichern', x.req, 90); }
      catch (e) {
        if (e.netz || !token) break; // später noch einmal versuchen
        melde(`„${x.titel}“ konnte nicht übertragen werden: ${e.message}`);
      }
      await ausSchlange(x.id);
    }
  } finally { sendet = false; }
}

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
const intern = () => stand.ich.rolle !== 'mitarbeiter';
const finde = id => stand.aufgaben.find(a => a.id === id) || archiv.find(a => a.id === id);
const alleAufgaben = () => stand.aufgaben.concat(archiv.filter(a => !stand.aufgaben.some(b => b.id === a.id)));
const ortVon = a => stand.orte.find(o => o.id === a.ortId) || (a.ort ? stand.orte.find(o => o.name.toLowerCase() === a.ort.toLowerCase()) : undefined);
const etageVon = a => ortVon(a)?.etage || '';
const zustandText = a => a.zustand === 'arbeit' ? 'In Arbeit' : a.zustand === 'wartet' ? 'Wartet' + (a.zustandText ? ': ' + a.zustandText : '') : a.zustand === 'extern' ? 'Firma meldet fertig' : '';
const fragenZu = id => stand.nachrichten.concat(archivFragen).filter(n => n.aufgabe === id).sort((a, b) => a.am < b.am ? -1 : 1);
const darfFragen = a => intern() && a.erstelltVon !== stand.ich.id;
const darfSchreiben = a => intern() || (a.erstelltVon === stand.ich.id && fragenZu(a.id).length > 0);
function neueFragen(a) {
  const ich = stand.ich, g = lager.hole('gelesen-' + ich.id, {}), alle = fragenZu(a.id);
  if (ich.rolle !== 'hausmeister' && a.erstelltVon !== ich.id && !alle.some(n => n.von === ich.id)) return 0;
  return alle.filter(n => n.von !== ich.id && n.am > (g[a.id] || g.ab || '')).length;
}
function alsGelesen(id) {
  const letzte = fragenZu(id).at(-1), k = 'gelesen-' + stand.ich.id, g = lager.hole(k, {});
  if (letzte && g[id] !== letzte.am) { g[id] = letzte.am; lager.setze(k, g); }
}
function ampel(x) {
  if (!x.naechste) return ['', 'Kein Termin eingetragen'];
  const t = Math.round((Date.parse(x.naechste) - Date.parse(heute())) / 864e5);
  if (t < 0) return ['rot', `Überfällig seit ${-t} ${t === -1 ? 'Tag' : 'Tagen'}`];
  if (t <= 30) return ['gelb', t === 0 ? 'Heute fällig' : `Fällig in ${t} ${t === 1 ? 'Tag' : 'Tagen'}`];
  return ['gut', 'Nächste Wartung ' + tag(x.naechste)];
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
$('#info button').onclick = () => $('#info').close();
async function mitKnopf(knopf, fn) {
  if (knopf?.disabled) return;
  if (knopf) knopf.disabled = true;
  try { await fn(); } catch (e) { melde(e.message); } finally { if (knopf) knopf.disabled = false; }
}

/* ---------- Fotos ---------- */
function ladeFoto(id, link) {
  if (!fotoPuffer.has(id)) {
    const p = (link ? ruf({ aktion: 'externFoto', link, id }).then(r => { if (!r.ok) throw new Error(r.fehler); return r; }) : api('foto', { id }))
      .then(r => 'data:image/jpeg;base64,' + r.jpeg);
    fotoPuffer.set(id, p); p.catch(() => fotoPuffer.delete(id));
  }
  return fotoPuffer.get(id);
}
const bilder = (ids, was) => (ids || []).length ? `<div class="fotos block">${ids.map(f => `<button type="button" class="bild" data-foto="${esc(f)}" aria-label="${was} vergrößern">Lädt</button>`).join('')}</div>` : '';
function fuelleBilder(w, link) {
  w.querySelectorAll('[data-foto]').forEach(k => ladeFoto(k.dataset.foto, link).then(src => {
    k.innerHTML = '<img alt="Foto zur Aufgabe">'; k.firstChild.src = src;
    k.onclick = () => { $('#grossbild img').src = src; $('#grossbild').showModal(); };
  }).catch(() => k.textContent = 'Nicht geladen'));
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
async function nimmFotos(input, liste, max) {
  const dateien = [...input.files]; input.value = '';
  for (const d of dateien) {
    if (liste.length >= max) { melde(`Höchstens ${max} Fotos.`); break; }
    try { const jpeg = await verkleinere(d); if (liste.length < max) liste.push({ jpeg }); }
    catch { melde('Dieses Bild kann nicht gelesen werden.'); }
  }
}
function zeigeMini(w, liste) {
  if (!w) return;
  w.innerHTML = ''; w.hidden = !liste.length;
  liste.forEach((x, i) => {
    const d = document.createElement('div'); d.className = 'bild';
    d.innerHTML = '<img alt="Ausgewähltes Foto"><button type="button" class="weg" aria-label="Foto entfernen">✕</button>';
    (x.id ? ladeFoto(x.id) : Promise.resolve('data:image/jpeg;base64,' + x.jpeg)).then(s => d.firstChild.src = s, () => {});
    d.lastChild.onclick = () => { liste.splice(i, 1); zeigeMini(w, liste); };
    w.append(d);
  });
}

/* ---------- Anmeldung ---------- */
function abgemeldet(text) {
  token = ''; stand = null; formular = null; entwuerfe = {}; archiv = []; archivFragen = []; archivWeiter = true; sicht = letztesBlatt = ''; fotoPuffer.clear();
  lager.weg('token'); lager.weg('stand');
  if (istExtern()) return;
  document.body.classList.remove('offen'); $('#blatt').innerHTML = '';
  $('#arbeit').hidden = $('#kontoknopf').hidden = $('#extern').hidden = true;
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
    const r = await ruf({ aktion: 'anmelden', name, pin });
    if (!r.ok) throw new Error(r.fehler);
    token = r.token; lager.setze('token', token);
    if (r.pinNeu) zeigePinPflicht(); else uebernimm(r.stand);
  } catch (e) { f.textContent = e.message; } finally { knopf.disabled = false; }
}
const pinFelder = altText => `<label>${altText}<input id="p-alt" type="password" inputmode="numeric" autocomplete="current-password" required></label>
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
  if (!stand || istExtern()) return;
  $('#anmeldung').hidden = $('#extern').hidden = true; $('#anmeldung').innerHTML = '';
  $('#arbeit').hidden = $('#kontoknopf').hidden = false;
  $('#kontoknopf').textContent = stand.ich.name;
  zeichneListe(); zeichneBlatt();
}
function zeichneListe() {
  const h = heute(), offen = stand.aufgaben.filter(a => a.status === 'offen');
  const spaet = offen.filter(a => a.faellig && a.faellig < h).length;
  $('#lage').textContent = `${offen.length} offen` + (spaet ? `, ${spaet} überfällig` : '');
  if (!filter || (filter === 'tag' && !intern())) filter = stand.ich.rolle === 'hausmeister' ? 'tag' : 'offen';
  $('[data-filter=tag]').hidden = !intern();
  document.querySelectorAll('[data-filter]').forEach(k => k.setAttribute('aria-pressed', !nurUngelesen && k.dataset.filter === filter));
  const bereiche = [...new Set([...stand.einstellungen.bereiche, ...stand.aufgaben.map(a => a.bereich).filter(Boolean)])];
  const bw = $('#bereichwahl'), wahl = '<option value="">Alle Bereiche</option>' + bereiche.map(b => `<option>${esc(b)}</option>`).join('');
  if (!bereiche.includes(bereich)) bereich = '';
  if (bw.dataset.stand !== wahl) { bw.innerHTML = wahl; bw.dataset.stand = wahl; }
  bw.hidden = !bereiche.length; bw.value = bereich;

  const mitNeuen = stand.aufgaben.filter(a => neueFragen(a)), u = $('#ungelesen');
  if (!mitNeuen.length) nurUngelesen = false;
  u.hidden = !mitNeuen.length;
  document.title = (mitNeuen.length ? `(${mitNeuen.length}) ` : '') + 'Hausmeister-Aufgaben';
  delete u.dataset.id;
  if (nurUngelesen) u.textContent = 'Wieder alle Aufgaben anzeigen';
  else if (mitNeuen.length === 1) {
    const a = mitNeuen[0], n = fragenZu(a.id).filter(x => x.von !== stand.ich.id).at(-1);
    u.innerHTML = `<span><strong>${a.erstelltVon === n.von ? 'Antwort' : 'Rückfrage'} von ${esc(wer(n.von))}</strong><br>${esc(a.titel)}: ${esc(n.text)}</span><span class="tu">${a.erstelltVon === stand.ich.id ? 'Antworten' : 'Ansehen'}</span>`;
    u.dataset.id = a.id;
  } else u.textContent = `Neue Nachrichten zu ${mitNeuen.length} Aufgaben anzeigen`;

  const q = $('#suche').value.trim().toLowerCase();
  let l = nurUngelesen ? mitNeuen : filter === 'alle' ? alleAufgaben() : offen;
  if (bereich) l = l.filter(a => a.bereich === bereich);
  if (q) l = l.filter(a => [a.titel, a.ort, a.beschreibung, a.bereich, wer(a.erstelltVon), a.erledigtVon && wer(a.erledigtVon)].join(' ').toLowerCase().includes(q));
  const o = l.filter(a => a.status === 'offen');
  o.sort((a, b) => (a.faellig || '9') < (b.faellig || '9') ? -1 : (a.faellig || '9') > (b.faellig || '9') ? 1 : b.dringend - a.dringend || (a.erstelltAm < b.erstelltAm ? -1 : 1));
  let gruppen;
  if (filter === 'tag' && !nurUngelesen) {
    // Mein Tag: alles, was heute ansteht, von oben nach unten durchs Haus
    const dran = o.filter(a => (a.faellig && a.faellig <= h) || a.dringend || a.zustand === 'arbeit' || a.zustand === 'extern').sort((a, b) => b.dringend - a.dringend);
    gruppen = [...ETAGEN, ''].map(e => [e || 'Ohne Stockwerk', dran.filter(a => etageVon(a) === e)]);
  } else {
    const woche = terminNr(h, 'tage', 1, 7);
    const fertig = l.filter(a => a.status === 'erledigt').sort((a, b) => a.erledigtAm < b.erledigtAm ? 1 : -1);
    gruppen = [['Überfällig', o.filter(a => a.faellig && a.faellig < h), 'rot'], ['Heute', o.filter(a => a.faellig === h)],
      ['Nächste 7 Tage', o.filter(a => a.faellig > h && a.faellig <= woche)], ['Ohne Termin', o.filter(a => !a.faellig)],
      ['Später', o.filter(a => a.faellig > woche)], ['Erledigt', fertig]];
  }
  gruppen = gruppen.filter(g => g[1].length);
  const warten = schlange.filter(x => x.benutzer === stand.ich.id);
  const leer = q ? 'Keine Aufgabe passt zur Suche.' : filter === 'tag' ? 'Für heute steht nichts an.' : filter === 'offen' ? 'Keine offenen Aufgaben.' : 'Noch keine Aufgaben. Trag die erste ein.';
  $('#liste').innerHTML =
    (warten.length ? `<h2 class="gruppe"><span>Wartet auf Übertragung</span><span>${warten.length}</span></h2><ul>${warten.map(x => `<li class="zeile"><span class="wartet"><strong>${esc(x.titel)}</strong><span class="klein">Wird gesendet, sobald wieder Netz da ist.</span></span><button type="button" class="zweit fragen" data-verwerfen="${esc(x.id)}">Verwerfen</button></li>`).join('')}</ul>` : '') +
    (gruppen.map(([t, x, k]) => `<h2 class="gruppe ${k || ''}"><span>${t}</span><span>${x.length}</span></h2><ul>${x.map(zeile).join('')}</ul>`).join('') || (warten.length ? '' : `<p class="leer">${leer}</p>`)) +
    (filter === 'alle' && !nurUngelesen && !q && archivWeiter ? '<button type="button" class="zweit" data-archiv style="margin-top:16px">Ältere Aufgaben aus dem Archiv laden</button>' : '');
}
function zeile(a) {
  const neu = neueFragen(a), zu = a.status === 'erledigt', n = fragenZu(a.id).length, rund = (a.punkte || []).length, zs = zu ? '' : zustandText(a);
  const infos = [a.ort, zu ? '' : termin(a), rhythmus(a.wiederholung), rund ? `Rundgang mit ${rund} Punkten` : '',
    a.fotos.length ? (a.fotos.length === 1 ? '1 Foto' : a.fotos.length + ' Fotos') : '', n ? (n === 1 ? '1 Rückfrage' : n + ' Rückfragen') : ''].filter(Boolean);
  const marken = (a.dringend && !zu ? '<span class="marke">Dringend</span> ' : '') + (zs ? `<span class="marke ruhig">${esc(zs)}</span> ` : '') +
    (neu ? `<span class="marke">${a.erstelltVon === stand.ich.id ? 'Neue Rückfrage' : 'Neue Nachricht'}</span>` : '');
  const haken = zu ? `<span class="haken zu"><i>${HAKEN}</i></span>` : !intern() ? ''
    : rund ? `<a class="haken" href="#aufgabe-${esc(a.id)}" aria-label="Rundgang ${esc(a.titel)} öffnen"><i></i></a>`
    : `<button type="button" class="haken" data-erledigen="${esc(a.id)}" aria-label="${esc(a.titel)} als erledigt melden"><i></i></button>`;
  return `<li class="zeile ${sicht === 'aufgabe-' + a.id ? 'aktiv' : ''}">${haken}<a href="#aufgabe-${esc(a.id)}"><strong>${esc(a.titel)}</strong><span class="klein">${esc(infos.join(' · '))}</span>` +
    (zu ? `<span class="fertig">Erledigt ${esc(stempel(a.erledigtAm))}, ${esc(wer(a.erledigtVon))}</span>` : `<span class="klein">Von ${esc(wer(a.erstelltVon))}</span>`) +
    (marken ? `<span>${marken}</span>` : '') + '</a>' +
    (!zu && darfFragen(a) ? `<button type="button" class="zweit fragen" data-fragen="${esc(a.id)}" aria-label="Rückfrage zu ${esc(a.titel)}">Rückfrage</button>` : '') + '</li>';
}
$('#links').addEventListener('click', e => {
  const z = s => e.target.closest(s), f = z('[data-filter]'), k = z('[data-erledigen]'), fr = z('[data-fragen]'), u = z('#ungelesen'), v = z('[data-verwerfen]'), ar = z('[data-archiv]');
  if (f) { filter = f.dataset.filter; nurUngelesen = false; lager.setze('filter', filter); zeichneListe(); }
  if (k) erledige(k.dataset.erledigen, k);
  if (fr) zurFrage(fr.dataset.fragen);
  if (u) { if (u.dataset.id) zurFrage(u.dataset.id); else { nurUngelesen = !nurUngelesen; zeichneListe(); } }
  if (v) frage('Diese noch nicht gesendete Meldung verwerfen?', 'Verwerfen').then(ja => ja && ausSchlange(v.dataset.verwerfen));
  if (ar) mitKnopf(ar, async () => {
    const r = await api('archiv', { vor: archiv.length ? archiv.at(-1).erledigtAm : undefined });
    archiv.push(...r.aufgaben); archivFragen.push(...r.nachrichten); archivWeiter = r.weiter;
    if (!r.aufgaben.length) melde('Im Archiv liegen keine älteren Aufgaben.');
    zeichneListe();
  });
});
$('#suche').addEventListener('input', () => stand && zeichneListe());
$('#bereichwahl').addEventListener('change', e => { bereich = e.target.value; lager.setze('bereich', bereich); zeichneListe(); });
function raeumeAuf(id) {
  delete pruefung[id]; delete abschluss[id];
  Object.keys(merk).forEach(k => { if (k.endsWith('-' + id)) delete merk[k]; });
}
const erledige = (id, knopf) => mitKnopf(knopf, async () => {
  const a = finde(id), daten = { id }, ab = abschluss[id];
  if ((a.punkte || []).length) daten.ergebnis = (pruefung[id] || []).map((x, i) => ({ ok: x.ok, notiz: merk[`p${i}-${id}`] || '' }));
  else if (ab?.auf) { daten.notiz = merk['notiz-' + id] || ''; daten.fotos = ab.fotos; }
  await api('erledigen', daten, 90);
  raeumeAuf(id);
  const neu = finde(id), f = neu && stand.aufgaben.find(x => x.id === neu.folge), maengel = (neu?.ergebnis || []).filter(x => !x.ok).length;
  melde(maengel ? `Rundgang abgeschlossen. ${maengel === 1 ? 'Aus 1 Mangel wurde eine Aufgabe' : 'Aus ' + maengel + ' Mängeln wurden Aufgaben'}.`
    : f ? `Erledigt. Nächster Termin: ${tag(f.faellig)}` : 'Als erledigt gemeldet.', 'Rückgängig', () => mitKnopf(null, () => api('wiederOeffnen', { id })));
});

/* ---------- Rechtes Blatt ---------- */
function zurFrage(id) {
  const da = () => { const t = $('#fragetext'); if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); } };
  if (location.hash === '#aufgabe-' + id) return da();
  location.hash = 'aufgabe-' + id; zeichneBlatt(); zeichneListe(); da();
}
function geheZu(ziel) { location.replace('#' + ziel); }
const zurueck = (t, ziel) => `<div class="oben${t ? '' : ' nurklein'}"><a href="#${ziel || 'liste'}" class="knopf zweit">${t || 'Zur Liste'}</a></div>`;
const kopf = (titel, ziel, rechts) => `<div class="oben nichtdrucken"><a href="#${ziel}" class="knopf zweit">Zurück</a>${rechts || ''}</div><h2 style="margin-bottom:14px">${titel}</h2>`;
$('#blatt').addEventListener('input', e => { const k = e.target.dataset.m; if (k) merk[k] = e.target.value; });
document.addEventListener('click', e => { if (e.target.closest('[data-drucken]')) window.print(); });
const druckKnopf = () => ALS_APP ? '<button type="button" class="zweit nichtdrucken" data-drucken>Drucken oder als PDF sichern</button>' : '<p class="klein nichtdrucken">Drucken geht in der eingerichteten App, nicht in dieser Vorschau.</p>';

function zeichneBlatt() {
  let ziel = ''; try { ziel = decodeURIComponent(location.hash.slice(1)); } catch {}
  const b = $('#blatt'), neu = ziel !== sicht;
  sicht = ziel;
  const [art, ...rest] = ziel.split('-'), id = rest.join('-');
  document.body.classList.toggle('offen', ['neu', 'melden', 'bearbeiten', 'aufgabe', ...Object.keys(SEITEN)].includes(art));
  if (neu) b.scrollTop = 0;
  if (art !== 'qr') $('#druckformat')?.remove(); // Etikettenformat gilt nur für die QR-Seite
  if (art === 'neu' || art === 'bearbeiten' || art === 'melden') { if (neu || !formular) zeigeFormular(art, id); return; } // laufende Eingaben nie überschreiben
  formular = null;
  if (SEITEN[art]) { if (neu) { letztesBlatt = ''; SEITEN[art](id); } return; }
  if (art === 'aufgabe') { zeigeAufgabe(finde(id), neu); return; }
  b.innerHTML = '<p class="leer">Wähle links eine Aufgabe aus oder trag eine neue ein.</p>'; letztesBlatt = '';
}
addEventListener('hashchange', () => {
  if (istExtern()) return zeigeExtern();
  if (!$('#extern').hidden) { $('#extern').hidden = true; return start(); }
  if (stand) { zeichneBlatt(); zeichneListe(); }
});

function zeigeAufgabe(a, neu) {
  const b = $('#blatt');
  if (!a) { b.innerHTML = zurueck() + '<p class="leer">Diese Aufgabe gibt es nicht mehr.</p>'; letztesBlatt = ''; return; }
  if (!document.hidden) alsGelesen(a.id);
  const ich = stand.ich, id = a.id, zu = a.status === 'erledigt', fr = fragenZu(id), eigen = ich.rolle === 'admin' || a.erstelltVon === ich.id;
  const punkte = a.punkte || [], ort = ortVon(a), anlage = stand.anlagen.find(x => x.id === a.anlageId), zs = zustandText(a);
  const linkAktiv = !!a.externBis && a.externBis > new Date().toISOString();
  let tun = '';
  if (!zu && intern()) {
    if (punkte.length) {
      if (pruefung[id]?.length !== punkte.length) pruefung[id] = punkte.map(() => ({ ok: null }));
      const p = pruefung[id], fehlt = p.filter(x => x.ok === null).length;
      tun = `<section class="block kasten"><h3>Rundgang</h3><ol class="punkte">${punkte.map((t, i) => `<li><span>${esc(t)}</span>
        <span class="wahl"><button type="button" data-punkt="${i}" data-ok="1" aria-pressed="${p[i].ok === true}">In Ordnung</button><button type="button" data-punkt="${i}" data-ok="0" aria-pressed="${p[i].ok === false}">Mangel</button></span>
        ${p[i].ok === false ? `<input id="p${i}" data-m="p${i}-${esc(id)}" maxlength="300" placeholder="Was ist der Mangel?" aria-label="Mangel bei: ${esc(t)}" value="${esc(merk[`p${i}-${id}`])}">` : ''}</li>`).join('')}</ol>
        <p class="klein" style="margin-bottom:12px">${fehlt ? `Noch ${fehlt === 1 ? '1 Punkt' : fehlt + ' Punkte'} offen. ` : ''}Aus jedem Mangel entsteht automatisch eine eigene Aufgabe.</p>
        <button type="button" class="knopf" data-tun="erledigen" ${fehlt ? 'disabled' : ''}>Rundgang abschließen</button></section>`;
    } else {
      const ab = abschluss[id] ||= { fotos: [], auf: false };
      tun = `<section class="block kasten"><div class="reihe" style="margin:0"><button type="button" class="knopf" data-tun="erledigen">Als erledigt melden</button>
        <button type="button" class="zweit" data-tun="mehr" aria-expanded="${ab.auf}" style="background:var(--bg)">${ab.auf ? 'Ohne Notiz und Foto' : 'Mit Notiz oder Foto'}</button></div>
        ${ab.auf ? `<textarea id="e-notiz" data-m="notiz-${esc(id)}" maxlength="1000" placeholder="Was wurde gemacht?" aria-label="Notiz zur Erledigung" style="margin-top:12px">${esc(merk['notiz-' + id])}</textarea>
          <div class="fotos" id="e-fotos" style="margin-top:10px"></div><div class="reihe" style="margin-top:8px"><button type="button" class="zweit" data-tun="efoto" style="background:var(--bg)">Foto hinzufügen</button></div>
          <input type="file" id="e-datei" accept="image/*" hidden>` : ''}</section>
        <div class="reihe"><button type="button" class="zweit" data-zustand="arbeit" aria-pressed="${a.zustand === 'arbeit'}">In Arbeit</button>
        <button type="button" class="zweit" data-tun="wartet" aria-pressed="${a.zustand === 'wartet'}">Wartet auf …</button>
        ${a.zustand === 'arbeit' || a.zustand === 'wartet' ? '<button type="button" class="zweit" data-zustand="">Status zurücksetzen</button>' : ''}</div>
        ${merk['wz-' + id] ? `<form id="wartetform" class="reihe" style="margin-top:10px"><input id="w-text" data-m="wartet-${esc(id)}" maxlength="120" placeholder="Worauf? Zum Beispiel Material oder Firma" aria-label="Worauf wird gewartet?" value="${esc(merk['wartet-' + id])}" style="flex:1 1 200px;width:auto"><button class="knopf">Speichern</button></form>` : ''}`;
    }
    tun += `<section class="block abschnitt" style="margin-top:28px"><h3>Fremdfirma</h3>
      ${merk['link-' + id] ? `<label>Link für die Firma<input readonly id="x-link" value="${esc(merk['link-' + id])}"></label>
        <p class="klein" style="margin:6px 0 10px">Die Firma sieht nur diese eine Aufgabe und kann sie mit Foto als fertig melden. Der Link gilt ${LINK_TAGE} Tage und wird nur jetzt angezeigt.</p>`
        : `<p class="klein" style="margin-bottom:10px">${linkAktiv ? `Ein Link ist aktiv bis ${esc(stempel(a.externBis))}.` : 'Ein Handwerker bekommt einen Link zu genau dieser Aufgabe, ohne Konto.'}</p>`}
      <div class="reihe" style="margin:0">${merk['link-' + id] ? '<button type="button" class="knopf" data-tun="kopieren">Link kopieren</button>' : `<button type="button" class="zweit" data-tun="link">${linkAktiv ? 'Neuen Link erstellen' : 'Link erstellen'}</button>`}
      ${linkAktiv ? '<button type="button" class="zweit" data-tun="linkweg">Link sperren</button>' : ''}</div></section>`;
  }
  const erg = a.ergebnis || [];
  const html = zurueck() + `<h2>${esc(a.titel)}</h2>${(a.dringend && !zu) || (zs && !zu) ? `<p style="margin-top:8px">${a.dringend ? '<span class="marke">Dringend</span> ' : ''}${zs ? `<span class="marke ruhig">${esc(zs)}</span>` : ''}</p>` : ''}
    ${zu ? `<div class="erledigt"><strong>Erledigt</strong><br>${esc(stempel(a.erledigtAm))}<br>von ${esc(wer(a.erledigtVon))}${a.erledigtNotiz ? `<p class="vor" style="margin-top:8px">${esc(a.erledigtNotiz)}</p>` : ''}</div>${bilder(a.erledigtFotos, 'Foto der Erledigung')}` : ''}
    ${zu && punkte.length ? `<ol class="punkte fertig">${punkte.map((t, i) => `<li><span>${esc(t)}</span><strong class="${erg[i]?.ok ? 'gut' : 'schlecht'}">${erg[i]?.ok ? 'In Ordnung' : 'Mangel'}</strong>${erg[i]?.notiz ? `<span class="klein">${esc(erg[i].notiz)}</span>` : ''}</li>`).join('')}</ol>` : ''}
    ${a.externAm ? `<div class="erledigt fremd"><strong>${esc(a.externName)} meldet: fertig</strong><br>${esc(stempel(a.externAm))}${a.externNotiz ? `<p class="vor" style="margin-top:8px">${esc(a.externNotiz)}</p>` : ''}</div>${bilder(a.externFotos, 'Foto der Firma')}` : ''}
    ${a.beschreibung ? `<p class="vor block">${esc(a.beschreibung)}</p>` : ''}${bilder(a.fotos, 'Foto')}
    <dl>${a.ort ? `<dt>Ort</dt><dd>${esc(a.ort)}${ort && ort.etage !== a.ort ? `, ${esc(ort.etage)}` : ''}</dd>` : ''}${a.bereich ? `<dt>Bereich</dt><dd>${esc(a.bereich)}</dd>` : ''}
    <dt>Termin</dt><dd>${esc(termin(a))}</dd>${a.wiederholung ? `<dt>Wiederholung</dt><dd>${esc(rhythmus(a.wiederholung))}</dd>` : ''}
    ${anlage ? `<dt>Anlage</dt><dd><a href="#anlage-${esc(anlage.id)}">${esc(anlage.name)}</a></dd>` : ''}
    <dt>Erstellt von</dt><dd>${esc(wer(a.erstelltVon))}, ${esc(stempel(a.erstelltAm))}</dd></dl>
    ${tun}
    <div class="reihe nichtdrucken">${zu && (ich.rolle === 'admin' || a.erledigtVon === ich.id) ? '<button type="button" class="zweit" data-tun="oeffnen">Wieder öffnen</button>' : ''}
    ${!zu && eigen ? `<a class="knopf zweit" href="#bearbeiten-${esc(id)}">Bearbeiten</a>` : ''}
    ${ich.rolle === 'admin' || (!zu && eigen) ? '<button type="button" class="zweit" data-tun="loeschen">Löschen</button>' : ''}</div>
    ${zu && punkte.length ? `<div class="reihe">${druckKnopf()}</div>` : ''}
    ${!fr.length && !darfSchreiben(a) ? '' : `<section class="block abschnitt"><h3>${fr.length ? 'Rückfragen' : 'Rückfrage zur Aufgabe'}</h3>
    <ul class="verlauf">${fr.map(n => `<li class="${n.von === ich.id ? 'ich' : ''}"><strong>${esc(wer(n.von))}</strong> <span class="klein">${esc(stempel(n.am))}</span><p class="vor">${esc(n.text)}</p></li>`).join('')}</ul>
    ${darfSchreiben(a) ? `<form id="frageform" style="gap:10px"><textarea id="fragetext" maxlength="1000" aria-label="Rückfrage oder Antwort" placeholder="${a.erstelltVon === ich.id ? 'Antwort schreiben' : 'Rückfrage an ' + esc(wer(a.erstelltVon))}"></textarea><button class="knopf" style="justify-self:start">${a.erstelltVon === ich.id ? 'Antwort senden' : 'Rückfrage senden'}</button></form>` : ''}</section>`}`;
  if (!neu && html === letztesBlatt) return;
  const aktiv = document.activeElement, fokus = b.contains(aktiv) ? aktiv.id : '', stelle = aktiv?.selectionStart, y = b.scrollTop;
  b.innerHTML = html; letztesBlatt = html;
  const malen = () => { letztesBlatt = ''; zeigeAufgabe(finde(id), false); };
  const t = $('#fragetext');
  if (t) {
    t.value = entwuerfe[id]?.text || '';
    t.oninput = () => entwuerfe[id] = { id: entwuerfe[id]?.id || uuid(), text: t.value };
    $('#frageform').onsubmit = e => {
      e.preventDefault(); const w = entwuerfe[id];
      if (!w?.text.trim()) { t.focus(); return; }
      mitKnopf(e.submitter, async () => {
        t.readOnly = true;
        try { delete entwuerfe[id]; await api('rueckfrage', { aufgabe: id, id: w.id, text: w.text }); melde(a.erstelltVon === stand.ich.id ? 'Antwort gesendet.' : `Rückfrage an ${wer(a.erstelltVon)} gesendet.`); }
        catch (x) { entwuerfe[id] = w; throw x; } finally { t.readOnly = false; }
      });
    };
  }
  if (!neu) {
    b.scrollTop = y;
    const el = fokus && document.getElementById(fokus);
    if (el) { el.focus(); try { el.setSelectionRange(stelle, stelle); } catch {} }
  }
  fuelleBilder(b);
  if ($('#x-link')) $('#x-link').onfocus = e => e.target.select();
  if ($('#e-datei')) {
    zeigeMini($('#e-fotos'), abschluss[id].fotos);
    $('#e-datei').onchange = async e => { await nimmFotos(e.target, abschluss[id].fotos, 2); malen(); };
  }
  if ($('#wartetform')) $('#wartetform').onsubmit = e => {
    e.preventDefault();
    mitKnopf(e.submitter, async () => { await api('zustand', { id, zustand: 'wartet', text: merk['wartet-' + id] || '' }); delete merk['wz-' + id]; malen(); });
  };
  b.querySelectorAll('[data-punkt]').forEach(k => k.onclick = () => { pruefung[id][k.dataset.punkt].ok = k.dataset.ok === '1'; malen(); if (k.dataset.ok === '0') $('#p' + k.dataset.punkt)?.focus(); });
  b.querySelectorAll('[data-zustand]').forEach(k => k.onclick = () => mitKnopf(k, async () => { delete merk['wz-' + id]; await api('zustand', { id, zustand: a.zustand === k.dataset.zustand ? '' : k.dataset.zustand }); }));
  b.querySelectorAll('[data-tun]').forEach(k => k.onclick = async () => {
    const was = k.dataset.tun;
    if (was === 'erledigen') return erledige(id, k);
    if (was === 'mehr') { abschluss[id].auf = !abschluss[id].auf; malen(); $('#e-notiz')?.focus(); return; }
    if (was === 'efoto') return $('#e-datei').click();
    if (was === 'wartet') { merk['wz-' + id] = merk['wz-' + id] ? '' : '1'; malen(); $('#w-text')?.focus(); return; }
    if (was === 'oeffnen') return mitKnopf(k, () => api('wiederOeffnen', { id }));
    if (was === 'link') return mitKnopf(k, async () => { const r = await api('linkErstellen', { id }); merk['link-' + id] = location.origin + location.pathname + '#extern-' + r.link; malen(); });
    if (was === 'linkweg') return mitKnopf(k, async () => { await api('linkLoeschen', { id }); delete merk['link-' + id]; malen(); melde('Der Link ist gesperrt.'); });
    if (was === 'kopieren') {
      try { await navigator.clipboard.writeText(merk['link-' + id]); melde('Link kopiert.'); }
      catch { $('#x-link').select(); melde('Bitte den markierten Link von Hand kopieren.'); }
      return;
    }
    const text = a.wiederholung && !zu ? 'Diese Aufgabe und alle künftigen Termine löschen? Rückfragen und Fotos werden mitgelöscht.' : 'Diese Aufgabe mit Rückfragen und Fotos endgültig löschen?';
    if (await frage(text, 'Löschen')) mitKnopf(k, async () => { await api('aufgabeLoeschen', { id }); archiv = archiv.filter(x => x.id !== id); raeumeAuf(id); geheZu('liste'); melde('Aufgabe gelöscht.'); });
  });
}

/* ---------- Aufgabe eintragen ---------- */
function zeigeFormular(art, zielId) {
  const b = $('#blatt'); letztesBlatt = '';
  const a = art === 'bearbeiten' ? stand.aufgaben.find(x => x.id === zielId) : null;
  if (art === 'bearbeiten' && !a) { formular = null; b.innerHTML = zurueck() + '<p class="leer">Diese Aufgabe gibt es nicht mehr.</p>'; return; }
  const v = (art === 'neu' && vorgabe) || {}; vorgabe = null;
  const qrOrt = art === 'melden' ? stand.orte.find(o => o.id === zielId) : null;
  const f = formular = { id: a?.id || uuid(), neu: !a, basis: a?.geaendertAm, fotos: (a?.fotos || []).map(id => ({ id })), anlageId: v.anlageId || '', wartung: !!v.wartung, arbeitet: 0, ortId: '', bereichFest: !!a };
  const w = a?.wiederholung, wahl = !w ? '' : w.n === 1 && w.einheit !== 'tage' ? w.einheit : 'frei', es = stand.einstellungen;
  const orte = [...new Set([...stand.orte.map(o => o.name), ...stand.aufgaben.map(x => x.ort).filter(Boolean)])].sort((x, y) => x.localeCompare(y, 'de'));
  const bereiche = [...new Set([...es.bereiche, a?.bereich].filter(Boolean))], punkte = (a?.punkte || []).join('\n');
  const anlage = stand.anlagen.find(x => x.id === f.anlageId);
  b.innerHTML = zurueck('Abbrechen') + `<form id="aufgabenform"><h2>${a ? 'Aufgabe bearbeiten' : qrOrt ? 'Mangel melden' : 'Aufgabe eintragen'}</h2>
    ${!a && es.schnell.length ? `<div class="chips" id="f-schnell" role="group" aria-label="Schnellmeldung">${es.schnell.map(s => `<button type="button" class="zweit">${esc(s)}</button>`).join('')}</div>` : ''}
    <label>Was ist zu tun?<input id="f-titel" maxlength="120" required value="${esc(a?.titel ?? v.titel)}"></label>
    <label>Ort<input id="f-ort" maxlength="120" list="orte" value="${esc(a?.ort ?? qrOrt?.name ?? v.ort)}"><datalist id="orte">${orte.map(o => `<option value="${esc(o)}">`).join('')}</datalist><small id="f-orthinweis" aria-live="polite"></small></label>
    ${bereiche.length ? `<label>Bereich<select id="f-bereich"><option value="">Kein Bereich</option>${bereiche.map(x => `<option>${esc(x)}</option>`).join('')}</select></label>` : ''}
    <label>Beschreibung<textarea id="f-text" maxlength="2000">${esc(a?.beschreibung)}</textarea></label>
    ${Sprache && ALS_APP ? '<button type="button" class="zweit" id="f-mic" style="justify-self:start;margin-top:-8px">Diktieren</button>' : ''}
    <div class="feld"><span>Fotos</span><div class="fotos" id="f-fotos"></div>
      <div class="reihe" style="margin-top:4px"><button type="button" class="zweit" id="nurhandy">Foto aufnehmen</button><button type="button" class="zweit" id="f-waehlen">Bild auswählen</button></div>
      <input type="file" id="f-kamera" accept="image/*" capture="environment" hidden><input type="file" id="f-datei" accept="image/*" multiple hidden></div>
    <div class="zwei"><label><span id="f-datumtext">Termin</span><input id="f-datum" type="date" value="${esc(a?.faellig ?? v.faellig)}"></label>
    <label>Wiederholung<select id="f-wdh"><option value="">Einmalig</option><option value="wochen">Wöchentlich</option><option value="monate">Monatlich</option><option value="frei">Eigener Zeitraum</option></select></label></div>
    <div class="serie" id="f-frei"><span>Alle</span><input id="f-n" type="number" inputmode="numeric" min="1" max="365" aria-label="Anzahl" value="${w?.n || 2}"><select id="f-einheit" aria-label="Einheit"><option value="tage">Tage</option><option value="wochen">Wochen</option><option value="monate">Monate</option></select></div>
    <label class="schalter"><input type="checkbox" id="f-dringend" ${a?.dringend ? 'checked' : ''}>Dringend</label>
    ${intern() ? `<label class="schalter"><input type="checkbox" id="f-rund" ${punkte ? 'checked' : ''}>Rundgang mit Checkliste</label>
      <div id="f-rundfeld" class="kasten" style="display:grid;gap:14px"><label>Prüfpunkte<small>Ein Punkt je Zeile. Beim Rundgang wird jeder Punkt mit „In Ordnung“ oder „Mangel“ bewertet.</small><textarea id="f-punkte" maxlength="6000" style="min-height:130px">${esc(punkte)}</textarea></label>
      <label>Beispiel einfügen<select id="f-beispiel"><option value="">Auswählen</option>${Object.keys(RUNDGAENGE).map(n => `<option>${esc(n)}</option>`).join('')}</select></label></div>` : ''}
    ${anlage ? `<p class="klein">Wartung für die Anlage „${esc(anlage.name)}“. Mit der Erledigung rückt deren nächster Termin automatisch weiter.</p>` : ''}
    <p class="fehler" role="alert"></p><p class="klein">Ersteller: ${esc(a ? wer(a.erstelltVon) : stand.ich.name)}</p>
    <button class="knopf">${a ? 'Änderungen speichern' : 'Aufgabe speichern'}</button></form>`;
  $('#f-wdh').value = wahl; $('#f-einheit').value = w?.einheit || 'wochen';
  const bw = $('#f-bereich');
  if (bw) { bw.value = a?.bereich || qrOrt?.bereich || ''; bw.onchange = () => f.bereichFest = true; }
  const serie = () => {
    const x = $('#f-wdh').value;
    $('#f-frei').hidden = x !== 'frei'; $('#f-datumtext').textContent = x ? 'Erster Termin' : 'Termin (optional)';
    $('#f-datum').required = !!x; if (x && !$('#f-datum').value) $('#f-datum').value = heute();
  };
  $('#f-wdh').onchange = serie; serie();
  // Ort erkennen: Stockwerk und Bereich übernehmen, auf schon offene Meldungen hinweisen
  const ortHinweis = () => {
    const t = $('#f-ort').value.trim().toLowerCase(), o = stand.orte.find(x => x.name.toLowerCase() === t);
    f.ortId = o?.id || '';
    if (o && bw && !f.bereichFest && [...bw.options].some(x => x.value === o.bereich)) bw.value = o.bereich;
    const gleich = t ? stand.aufgaben.filter(x => x.status === 'offen' && x.id !== f.id && (x.ort || '').toLowerCase() === t) : [];
    $('#f-orthinweis').textContent = [o ? o.etage : '', gleich.length ? `Hier ${gleich.length === 1 ? 'ist schon 1 Meldung' : 'sind schon ' + gleich.length + ' Meldungen'} offen: ${gleich.slice(0, 3).map(x => x.titel).join(', ')}` : ''].filter(Boolean).join(' · ');
  };
  $('#f-ort').oninput = ortHinweis; ortHinweis();
  if ($('#f-schnell')) $('#f-schnell').onclick = e => { if (e.target.tagName === 'BUTTON') { $('#f-titel').value = e.target.textContent; ($('#f-ort').value ? $('#f-text') : $('#f-ort')).focus(); } };
  if ($('#f-rund')) {
    const rund = () => $('#f-rundfeld').hidden = !$('#f-rund').checked;
    $('#f-rund').onchange = rund; rund();
    $('#f-beispiel').onchange = e => {
      const n = e.target.value; e.target.value = '';
      if (!n) return;
      $('#f-punkte').value = RUNDGAENGE[n].join('\n');
      if (!$('#f-titel').value) $('#f-titel').value = n;
    };
  }
  if ($('#f-mic')) $('#f-mic').onclick = e => diktiere(e.target, ortHinweis);
  zeigeMini($('#f-fotos'), f.fotos);
  $('#nurhandy').onclick = () => $('#f-kamera').click(); $('#f-waehlen').onclick = () => $('#f-datei').click();
  $('#f-kamera').onchange = $('#f-datei').onchange = async e => {
    f.arbeitet++;
    try { await nimmFotos(e.target, f.fotos, MAX_FOTOS); } finally { f.arbeitet--; }
    if (formular === f) zeigeMini($('#f-fotos'), f.fotos);
  };
  $('#aufgabenform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter || $('#aufgabenform button.knopf:last-of-type'), fe = $('#aufgabenform .fehler'), x = $('#f-wdh').value;
    if (f.arbeitet) { fe.textContent = 'Bitte einen Moment, ein Foto wird noch verarbeitet.'; return; }
    fe.textContent = ''; k.disabled = true; const t = k.textContent; k.textContent = 'Wird gespeichert';
    const aufgabe = { id: f.id, titel: $('#f-titel').value, ort: $('#f-ort').value, ortId: f.ortId, bereich: bw ? bw.value : '', beschreibung: $('#f-text').value, faellig: $('#f-datum').value,
      dringend: $('#f-dringend').checked, fotos: f.fotos, anlageId: f.anlageId, wartung: f.wartung,
      punkte: $('#f-rund')?.checked ? $('#f-punkte').value.split('\n') : [],
      wiederholung: !x ? null : x === 'frei' ? { n: +$('#f-n').value, einheit: $('#f-einheit').value } : { n: 1, einheit: x } };
    try {
      await api('aufgabeSpeichern', { neu: f.neu, basis: f.basis, aufgabe }, 90);
      melde('Aufgabe gespeichert.');
      if (formular === f) geheZu('aufgabe-' + f.id);
    } catch (fehler) {
      if (fehler.netz && f.neu) { // ohne Netz merken und später senden
        await inSchlange({ id: f.id, benutzer: stand.ich.id, titel: aufgabe.titel.trim(), req: { neu: true, aufgabe } });
        if (formular === f) { formular = null; geheZu('liste'); }
        zeichneListe();
        melde('Kein Netz. Die Aufgabe wird gesendet, sobald wieder Verbindung besteht.');
      } else fe.textContent = fehler.message;
    } finally { k.disabled = false; k.textContent = t; }
  };
}
/* Diktat über die Spracherkennung des Geräts. Erkennt Dringlichkeit und bekannte Orte im gesprochenen Text. */
function diktiere(knopf, ortHinweis) {
  let rec;
  try { rec = new Sprache(); } catch { melde('Diktieren steht auf diesem Gerät nicht zur Verfügung.'); return; }
  rec.lang = 'de-DE'; rec.interimResults = false;
  knopf.disabled = true; knopf.textContent = 'Ich höre zu …';
  rec.onresult = e => {
    const t = [...e.results].map(r => r[0].transcript).join(' ').trim();
    if (!t || !$('#f-text')) return;
    $('#f-text').value = ($('#f-text').value ? $('#f-text').value + ' ' : '') + t;
    if (!$('#f-titel').value) { const satz = t.split(/[.!?]/)[0].trim(); $('#f-titel').value = (satz.length > 70 ? satz.slice(0, 70).replace(/\s+\S*$/, '') : satz).replace(/^./, c => c.toUpperCase()); }
    if (/\b(dringend|sofort|eilig|gefahr|notfall)\b/i.test(t)) $('#f-dringend').checked = true;
    if (!$('#f-ort').value) {
      const o = stand.orte.filter(x => t.toLowerCase().includes(x.name.toLowerCase())).sort((x, y) => y.name.length - x.name.length)[0];
      if (o) { $('#f-ort').value = o.name; ortHinweis(); }
    }
  };
  rec.onerror = e => melde(e.error === 'not-allowed' ? 'Das Mikrofon ist für diese App gesperrt.' : 'Das Diktat hat nicht geklappt. Bitte noch einmal versuchen.');
  rec.onend = () => { knopf.disabled = false; knopf.textContent = 'Diktieren'; };
  try { rec.start(); } catch { rec.onend(); }
}

/* ---------- Konto und Benutzer ---------- */
// Maße der Anzeige für Rückfragen. Legt der Browser die breite PC-Ansicht auf ein kleines Display, gleicht anzeige.js das aus.
function anzeigeHinweis() {
  if (!window.hmAnzeige) return '';
  const m = hmAnzeige.anwenden(), masse = `<p class="klein" style="margin-top:14px">Anzeige: Fenster ${m.breite} × ${m.hoehe} Punkte, Display ${screen.width} × ${screen.height}, Dichte ${String(Math.round((devicePixelRatio || 1) * 100) / 100).replace('.', ',')}</p>`;
  if (!m.aktiv && !m.abgeschaltet) return masse;
  return masse + `<p class="klein" style="margin-top:6px">Dein Browser zeigt auf diesem Display die breite PC-Ansicht. ${m.aktiv ? 'Die App vergrößert deshalb alles um den Faktor ' + String(Math.round(m.faktor * 10) / 10).replace('.', ',') + '.' : 'Die Vergrößerung ist abgeschaltet.'}</p>
    <div class="reihe" style="margin-top:10px"><button type="button" class="zweit" id="k-anzeige">${m.aktiv ? 'Vergrößerung abschalten' : 'Vergrößerung einschalten'}</button></div>`;
}
function zeigeKonto() {
  const b = $('#blatt'), ich = stand.ich, admin = ich.rolle === 'admin'; letztesBlatt = '';
  const faellig = stand.anlagen.filter(x => ['rot', 'gelb'].includes(ampel(x)[0])).length;
  const menue = [intern() && ['anlagen', 'Anlagen und Wartung', faellig ? (faellig === 1 ? '1 Wartung steht an' : faellig + ' Wartungen stehen an') : ''], admin && ['orte', 'Orte und QR-Codes', stand.orte.length ? stand.orte.length + ' Orte' : ''],
    admin && ['bericht', 'Monatsbericht'], admin && ['einstellungen', 'Einstellungen'], admin && ['loeschen', 'Alte Daten löschen']].filter(Boolean);
  b.innerHTML = zurueck() + `<h2>${esc(ich.name)}</h2><p class="klein">${ROLLE[ich.rolle]}</p><div class="reihe"><button type="button" class="zweit" id="k-ab">Abmelden</button></div>
    ${menue.length ? `<section class="abschnitt"><h3>Verwaltung</h3><ul class="menue">${menue.map(m => `<li><a href="#${m[0]}"><span>${m[1]}</span><span class="klein">${esc(m[2])}</span></a></li>`).join('')}</ul></section>` : ''}
    ${admin ? '<section class="abschnitt"><div class="oben2" style="margin-bottom:0"><h3>Benutzer</h3><button type="button" class="knopf" id="k-neu">Benutzer anlegen</button></div><div id="k-form" style="margin-top:12px"></div><ul class="nutzer" id="k-liste"></ul></section>' : ''}
    <section class="abschnitt"><h3>Benachrichtigungen</h3><form id="k-mail"><label>E-Mail-Adresse<small>Du bekommst eine Nachricht, sobald eine Rückfrage oder Antwort für Dich eingeht. Leer lassen für keine E-Mails.</small><input id="k-email" type="email" maxlength="120" autocomplete="email" value="${esc(ich.email)}"></label><button class="knopf" style="justify-self:start">E-Mail speichern</button></form><div id="k-push" style="margin-top:18px"></div></section>
    <section class="abschnitt"><h3>PIN ändern</h3><form id="k-pin">${pinFelder('Bisherige PIN')}<button class="knopf" style="justify-self:start">PIN speichern</button></form></section>
    ${VERSION ? `<section class="abschnitt"><h3 style="margin-bottom:6px">App</h3><p class="klein">Version ${esc(VERSION)}${DEMO ? ', Demo' : ''}</p><div class="reihe" style="margin-top:10px">${installKnopf()}${ALS_APP ? '<button type="button" class="zweit" id="k-update">Nach Updates suchen</button>' : ''}</div>${anzeigeHinweis()}</section>` : ''}`;
  if ($('#k-anzeige')) $('#k-anzeige').onclick = () => { if (hmAnzeige.anwenden().aktiv) lager.setze('ohneausgleich', true); else lager.weg('ohneausgleich'); hmAnzeige.anwenden(); zeigeKonto(); };
  if ($('#k-update')) $('#k-update').onclick = e => mitKnopf(e.target, () => pruefeUpdate('manuell'));
  $('#k-ab').onclick = e => mitKnopf(e.target, async () => { try { await api('abmelden'); } finally { geheZu('liste'); abgemeldet(''); } });
  $('#k-mail').onsubmit = e => { e.preventDefault(); mitKnopf(e.submitter, async () => { await api('mailAendern', { email: $('#k-email').value }); melde('E-Mail-Einstellung gespeichert.'); }); };
  pinForm($('#k-pin'), () => { $('#k-pin').reset(); melde('Deine PIN ist geändert.'); });
  if (admin) { $('#k-neu').onclick = () => nutzerForm(null); nutzerListe(); }
  zeigePush();
}
function nutzerListe() {
  const l = $('#k-liste');
  l.innerHTML = [...stand.benutzer].sort((a, b) => b.aktiv - a.aktiv || a.name.localeCompare(b.name, 'de')).map(n =>
    `<li><span class="${n.aktiv ? '' : 'aus'}">${esc(n.name)}<br><span class="klein">${ROLLE[n.rolle]}${n.aktiv ? '' : ', gesperrt'}</span></span><button type="button" class="zweit" data-nutzer="${esc(n.id)}">Ändern</button></li>`).join('');
  l.onclick = e => { const id = e.target.dataset.nutzer; if (id) nutzerForm(stand.benutzer.find(n => n.id === id)); };
}
function nutzerForm(n) {
  const w = $('#k-form');
  w.innerHTML = `<form class="kasten" style="margin-bottom:14px"><h3>${n ? 'Benutzer ändern' : 'Neuer Benutzer'}</h3>
    <label>Name<input id="n-name" maxlength="80" required autocomplete="off" value="${esc(n?.name)}"></label>
    <label>Rolle<select id="n-rolle"><option value="mitarbeiter">Mitarbeiter: eintragen und rückfragen</option><option value="hausmeister">Hausmeister: zusätzlich erledigt melden</option><option value="admin">Administrator: alles und Benutzer verwalten</option></select></label>
    <label>E-Mail (optional)<small>Für Hinweise auf Rückfragen</small><input id="n-mail" type="email" maxlength="120" autocomplete="off" value="${esc(n?.email)}"></label>
    <label>${n ? 'Neue Start-PIN' : 'Start-PIN'}<small>${n ? 'Leer lassen, wenn die PIN bleiben soll' : '6 bis 12 Ziffern; wird bei der ersten Anmeldung geändert'}</small><input id="n-pin" inputmode="numeric" autocomplete="off" ${n ? '' : 'required'}></label>
    ${n ? `<label class="schalter"><input type="checkbox" id="n-aktiv" ${n.aktiv ? 'checked' : ''}>Darf sich anmelden</label>` : ''}
    <p class="fehler" role="alert"></p><div class="reihe" style="margin:0"><button class="knopf">Speichern</button><button type="button" class="zweit" id="n-ab" style="background:var(--bg)">Abbrechen</button></div></form>`;
  if (n) $('#n-rolle').value = n.rolle;
  $('#n-ab').onclick = () => w.innerHTML = '';
  $('form', w).onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('.fehler', w); f.textContent = ''; k.disabled = true;
    try {
      await api('benutzerSpeichern', { benutzer: { id: n?.id, name: $('#n-name').value, rolle: $('#n-rolle').value, email: $('#n-mail').value, pin: $('#n-pin').value.trim(), aktiv: n ? $('#n-aktiv').checked : true } });
      if (sicht === 'konto') zeigeKonto();
      melde('Benutzer gespeichert.');
    } catch (x) { f.textContent = x.message; k.disabled = false; }
  };
  $('#n-name').focus();
}
async function zeigePush() {
  const w = $('#k-push');
  if (!w || !ALS_APP || !stand.pushKey) return;
  if (!('PushManager' in window) || !('serviceWorker' in navigator) || !('Notification' in window)) {
    w.innerHTML = `<p class="klein">${istIos() && !istInstalliert() ? 'Push-Nachrichten gehen auf iPhone und iPad nur in der installierten App.' : 'Dieser Browser unterstützt keine Push-Nachrichten.'}</p>`;
    return;
  }
  let abo = null;
  try { abo = await (await navigator.serviceWorker.ready).pushManager.getSubscription(); } catch {}
  if ($('#k-push') !== w) return;
  w.innerHTML = `<p class="klein" style="margin-bottom:8px">${abo ? 'Push-Nachrichten sind auf diesem Gerät eingeschaltet.' : 'Dringende Aufgaben, Rückfragen und Antworten sofort auf diesem Gerät anzeigen, auch wenn die App geschlossen ist.'}</p><button type="button" class="zweit" id="k-pushknopf">${abo ? 'Push ausschalten' : 'Push einschalten'}</button>`;
  $('#k-pushknopf').onclick = e => mitKnopf(e.target, async () => {
    if (abo) { await api('pushAus', { endpoint: abo.endpoint }); await abo.unsubscribe(); melde('Push-Nachrichten sind ausgeschaltet.'); }
    else {
      if (await Notification.requestPermission() !== 'granted') throw new Error('Benachrichtigungen sind für diese App gesperrt. Bitte in den Einstellungen des Geräts erlauben.');
      const key = Uint8Array.from(atob(stand.pushKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      const neu = await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api('pushAn', { endpoint: neu.endpoint });
      melde('Push-Nachrichten sind eingeschaltet.');
    }
    zeigePush();
  });
}

/* ---------- Anlagen und Wartung ---------- */
const gesperrt = () => { $('#blatt').innerHTML = zurueck() + '<p class="leer">Dafür fehlt Dir die Berechtigung.</p>'; };
function zeigeAnlagen() {
  if (!intern()) return gesperrt();
  const l = [...stand.anlagen].sort((x, y) => (x.naechste || '9') < (y.naechste || '9') ? -1 : 1);
  $('#blatt').innerHTML = kopf('Anlagen und Wartung', 'konto', '<a class="knopf" href="#anlage-neu">Anlage anlegen</a>') + (l.length
    ? `<ul class="karten">${l.map(x => { const [k, t] = ampel(x); return `<li><a href="#anlage-${esc(x.id)}"><strong>${esc(x.name)}</strong><span class="klein">${esc([x.ort, x.firma].filter(Boolean).join(' · '))}</span><span class="stufe ${k}">${esc(t)}</span></a></li>`; }).join('')}</ul>`
    : '<p class="leer">Noch keine Anlagen. Lege zum Beispiel Aufzug, Heizung oder Klimaanlage mit ihrer Wartungsfrist an.</p>');
}
function zeigeAnlage(id) {
  if (!intern()) return gesperrt();
  const b = $('#blatt'), x = stand.anlagen.find(y => y.id === id), neu = id === 'neu';
  if (!x && !neu) { b.innerHTML = kopf('Anlage', 'anlagen') + '<p class="leer">Diese Anlage gibt es nicht mehr.</p>'; return; }
  const verlauf = x ? alleAufgaben().filter(a => a.anlageId === x.id).sort((p, q) => (p.erledigtAm || '9') < (q.erledigtAm || '9') ? 1 : -1) : [];
  const [k, t] = x ? ampel(x) : ['', ''], tel = (x?.telefon || '').replace(/[^\d+]/g, '');
  b.innerHTML = kopf(neu ? 'Anlage anlegen' : esc(x.name), 'anlagen') + (x ? `<p class="stufe ${k}">${esc(t)}</p>${x.letzte ? `<p class="klein">Zuletzt gewartet am ${esc(tag(x.letzte))}</p>` : ''}
    ${x.telefon ? `<p style="margin-top:8px">${esc(x.firma || 'Firma')}: <a href="tel:${esc(tel)}">${esc(x.telefon)}</a></p>` : ''}
    <div class="reihe"><button type="button" class="knopf" id="an-aufgabe">Wartung als Aufgabe anlegen</button></div>
    ${verlauf.length ? `<section class="abschnitt"><h3>Verlauf</h3><ul class="karten">${verlauf.map(a => `<li><a href="#aufgabe-${esc(a.id)}"><strong>${esc(a.titel)}</strong><span class="klein">${a.status === 'erledigt' ? 'Erledigt ' + esc(stempel(a.erledigtAm)) + ', ' + esc(wer(a.erledigtVon)) : 'Offen, ' + esc(termin(a))}</span></a></li>`).join('')}</ul></section>` : ''}
    <h3 class="abschnitt">Angaben</h3>` : '') + `<form id="anlageform" style="margin-top:12px">
    <label>Name<input id="an-name" maxlength="80" required value="${esc(x?.name)}"></label>
    <label>Standort<input id="an-ort" maxlength="120" value="${esc(x?.ort)}"></label>
    <div class="zwei"><label>Wartungsfirma<input id="an-firma" maxlength="120" value="${esc(x?.firma)}"></label><label>Telefon<input id="an-tel" type="tel" maxlength="40" value="${esc(x?.telefon)}"></label></div>
    <div class="zwei"><label>Nächste Wartung<input id="an-datum" type="date" value="${esc(x?.naechste)}"></label><label>Wiederholung in Monaten<small>0 für keine feste Frist</small><input id="an-iv" type="number" inputmode="numeric" min="0" max="120" value="${x?.intervall ?? 12}"></label></div>
    <label>Notizen<textarea id="an-notiz" maxlength="1000">${esc(x?.notiz)}</textarea></label>
    <p class="fehler" role="alert"></p><div class="reihe" style="margin:0"><button class="knopf">Speichern</button>${x && stand.ich.rolle === 'admin' ? '<button type="button" class="zweit" id="an-weg">Anlage löschen</button>' : ''}</div></form>`;
  if (x) $('#an-aufgabe').onclick = () => { vorgabe = { anlageId: x.id, wartung: true, titel: 'Wartung: ' + x.name, ort: x.ort, faellig: x.naechste }; location.hash = 'neu'; };
  $('#anlageform').onsubmit = async e => {
    e.preventDefault(); const kn = e.submitter, f = $('#anlageform .fehler'); f.textContent = ''; kn.disabled = true;
    try {
      await api('anlageSpeichern', { anlage: { id: x?.id, name: $('#an-name').value, ort: $('#an-ort').value, firma: $('#an-firma').value, telefon: $('#an-tel').value, naechste: $('#an-datum').value, intervall: $('#an-iv').value, notiz: $('#an-notiz').value } });
      melde('Anlage gespeichert.'); geheZu('anlagen');
    } catch (y) { f.textContent = y.message; kn.disabled = false; }
  };
  if ($('#an-weg')) $('#an-weg').onclick = async e => {
    if (await frage(`Die Anlage „${x.name}“ löschen? Ihre Aufgaben bleiben erhalten.`, 'Löschen')) mitKnopf(e.target, async () => { await api('anlageLoeschen', { id: x.id }); geheZu('anlagen'); melde('Anlage gelöscht.'); });
  };
}

/* ---------- Orte und QR-Codes ---------- */
const meldeAdresse = id => location.origin + location.pathname + '#melden-' + id;
function qrBild(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
function zeigeOrte() {
  if (stand.ich.rolle !== 'admin') return gesperrt();
  const b = $('#blatt'), o = stand.orte.find(x => x.id === ortInArbeit), es = stand.einstellungen;
  const bereiche = [...new Set([...es.bereiche, o?.bereich].filter(Boolean))];
  b.innerHTML = kopf('Orte und QR-Codes', 'konto', stand.orte.length ? '<a class="knopf zweit" href="#qr-alle">Alle QR-Codes</a>' : '') +
    `<p class="klein" style="margin-bottom:14px">Ein QR-Code an der Tür öffnet die Meldung für genau diesen Ort. Das Stockwerk sortiert den Tagesplan des Hausmeisters.</p>
    <form id="ortform" class="kasten"><h3>${o ? 'Ort ändern' : 'Neuer Ort'}</h3><label>Name<input id="o-name" maxlength="80" required value="${esc(o?.name)}"></label>
    <div class="zwei"><label>Stockwerk<select id="o-etage">${ETAGEN.map(e => `<option>${e}</option>`).join('')}</select></label>
    <label>Bereich<select id="o-bereich"><option value="">Kein Bereich</option>${bereiche.map(x => `<option>${esc(x)}</option>`).join('')}</select></label></div>
    <p class="fehler" role="alert"></p><div class="reihe" style="margin:0"><button class="knopf">Speichern</button>${o ? '<button type="button" class="zweit" id="o-ab" style="background:var(--bg)">Abbrechen</button><button type="button" class="zweit" id="o-weg" style="background:var(--bg)">Ort löschen</button>' : ''}</div></form>` +
    ETAGEN.filter(e => stand.orte.some(x => x.etage === e)).map(e => `<h3 class="gruppe">${e}</h3><ul class="nutzer">${stand.orte.filter(x => x.etage === e).sort((x, y) => x.name.localeCompare(y.name, 'de')).map(x =>
      `<li><span>${esc(x.name)}<br><span class="klein">${esc(x.bereich || 'Kein Bereich')}</span></span><span class="reihe" style="margin:0;flex-wrap:nowrap"><a class="knopf zweit" href="#qr-${esc(x.id)}">QR-Code</a><button type="button" class="zweit" data-ort="${esc(x.id)}">Ändern</button></span></li>`).join('')}</ul>`).join('');
  $('#o-etage').value = o?.etage || 'EG'; $('#o-bereich').value = o?.bereich || '';
  b.querySelectorAll('[data-ort]').forEach(k => k.onclick = () => { ortInArbeit = k.dataset.ort; zeigeOrte(); b.scrollTop = 0; $('#o-name').focus(); });
  if (o) {
    $('#o-ab').onclick = () => { ortInArbeit = ''; zeigeOrte(); };
    $('#o-weg').onclick = async e => { if (await frage(`Den Ort „${o.name}“ löschen? Sein QR-Code funktioniert danach nicht mehr.`, 'Löschen')) mitKnopf(e.target, async () => { await api('ortLoeschen', { id: o.id }); ortInArbeit = ''; zeigeOrte(); }); };
  }
  $('#ortform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('#ortform .fehler'); f.textContent = ''; k.disabled = true;
    try { await api('ortSpeichern', { ort: { id: o?.id, name: $('#o-name').value, etage: $('#o-etage').value, bereich: $('#o-bereich').value } }); ortInArbeit = ''; zeigeOrte(); melde('Ort gespeichert.'); }
    catch (x) { f.textContent = x.message; k.disabled = false; }
  };
}
const QR_FORMATE = [['a4-klein', 'A4, klein (5 je Zeile)'], ['a4-mittel', 'A4, mittel (3 je Zeile)'], ['a4-gross', 'A4, groß (1 je Seite, als Aushang)'],
  ['dymo-57x32', 'Dymo-Etikett 57 × 32 mm (11354)', '57mm 32mm'], ['dymo-89x36', 'Dymo-Etikett 89 × 36 mm (99012)', '89mm 36mm'], ['dymo-89x28', 'Dymo-Etikett 89 × 28 mm (99010)', '89mm 28mm'],
  ['dymo-101x54', 'Dymo-Etikett 101 × 54 mm (99014)', '101mm 54mm'], ['dymo-25x25', 'Dymo-Etikett 25 × 25 mm (S0929120)', '25mm 25mm']];
/* Ausrichtung der Etiketten. „auto“ nennt dem Browser keine Blattgröße: Es gilt das Etikett aus dem Druckertreiber, und der Inhalt dreht sich
   passend dazu. Nötig, weil der Dymo-Treiber manche Etiketten quer (11354: 57 x 32) und andere hochkant führt (99012: 36 x 89). */
const QR_LAGEN = [['auto', 'Automatisch (empfohlen)'], ['auto180', 'Automatisch, auf den Kopf gestellt'], ['0', 'Festes Blatt, nicht gedreht'], ['90', 'Festes Blatt, nach rechts gedreht'], ['270', 'Festes Blatt, nach links gedreht']];
/* Legt Papierformat, Drehung und Seitenumbruch für den Druck fest: A4-Bogen oder ein Etikett je Seite */
function qrDruck(format) {
  const f = QR_FORMATE.find(x => x[0] === format) || QR_FORMATE[1];
  let s = $('#druckformat');
  if (!s) { s = document.createElement('style'); s.id = 'druckformat'; document.head.append(s); }
  if (!f[2]) {
    s.textContent = '@page{size:A4;margin:12mm}' + (f[0] === 'a4-gross' ? '@media print{#blatt>h2{display:none}.qrgitter{display:block;margin:0}.qrkarte{border:0;margin:20mm auto 0}.qrseite:not(:last-child) .qrkarte{break-after:page}}' : '');
    return f;
  }
  // Einen Hauch kleiner als das Etikett, damit nichts auf die nächste Seite rutscht
  const [b, h] = f[2].split(' ').map(x => parseFloat(x) - .6), lage = qrLage(f[0]);
  const dreh = { 0: 'none', 90: `translateX(${h}mm) rotate(90deg)`, 180: `translate(${b}mm,${h}mm) rotate(180deg)`, 270: `translateY(${b}mm) rotate(-90deg)` };
  const seite = w => `.qrseite{width:${w % 180 ? h : b}mm;height:${w % 180 ? b : h}mm}.qrkarte{transform:${dreh[w]}}`;
  const auto = lage.startsWith('auto'), kopf = lage === 'auto180';
  s.textContent = `@page{${auto ? '' : 'size:' + (lage === '0' ? f[2] : f[2].split(' ').reverse().join(' ')) + ';'}margin:0}
@media print{#blatt>h2{display:none}.qrgitter{display:block;margin:0}.qrseite{display:block;position:relative;overflow:hidden;break-inside:avoid}.qrseite:not(:last-child){break-after:page}
.qrkarte{position:absolute;left:0;top:0;transform-origin:0 0;border:0;max-width:none;width:${b}mm;height:${h}mm}${seite(auto ? (kopf ? 180 : 0) : +lage)}}
${auto && b !== h ? `@media print and (orientation:portrait){${seite(kopf ? 270 : 90)}}` : ''}`;
  return f;
}
const qrLage = format => { const l = (lager.hole('qrlage', {}) || {})[format]; return QR_LAGEN.some(x => x[0] === l) ? l : 'auto'; };
/* Etikett als fertiges Bild mit 300 dpi. Für das Dymo-Programm, weil der Druck aus dem Browser das 11354 quer zum Etikett ausgibt. */
async function qrEtikettBild(ort, f, feld) {
  const P = 300 / 25.4, [b, h] = feld ? feld.blatt : f[2].split(' ').map(x => Math.round(parseFloat(x) * P)), c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = b; c.height = h; g.fillStyle = '#fff'; g.fillRect(0, 0, b, h); g.fillStyle = '#000'; g.textBaseline = 'top';
  const q = qrcode(0, 'M'); q.addData(meldeAdresse(ort.id)); q.make();
  const n = q.getModuleCount(), klein = b === h, rand = Math.round((klein ? 2.5 : 2) * P), seite = Math.round((b > 1000 ? 6.2 : 2.5) * P);
  const m = Math.floor((klein ? h - 2 * rand - 2.4 * P : h - 2 * rand) / n), k = m * n, x0 = klein ? Math.round((b - k) / 2) : seite, y0 = klein ? rand : Math.round((h - k) / 2);
  for (let z = 0; z < n; z++) for (let s = 0; s < n; s++) if (q.isDark(z, s)) g.fillRect(x0 + s * m, y0 + z * m, m, m);
  const schrift = (px, fett) => { g.font = `${fett ? 700 : 400} ${px}px Arial, Helvetica, sans-serif`; };
  const umbruch = (text, breite) => {
    const zeilen = [];
    for (let wort of text.split(/\s+/)) {
      const letzte = zeilen[zeilen.length - 1];
      if (letzte && g.measureText(letzte + ' ' + wort).width <= breite) { zeilen[zeilen.length - 1] = letzte + ' ' + wort; continue; }
      while (g.measureText(wort).width > breite && wort.length > 1) { let i = wort.length - 1; while (i > 1 && g.measureText(wort.slice(0, i)).width > breite) i--; zeilen.push(wort.slice(0, i)); wort = wort.slice(i); }
      zeilen.push(wort);
    }
    return zeilen;
  };
  if (klein) {
    let px = Math.round(2 * P); schrift(px, 1); while (px > 12 && g.measureText(ort.name).width > b - 2 * rand) schrift(--px, 1);
    g.textAlign = 'center'; g.fillText(ort.name, b / 2, y0 + k + .3 * P, b - 2 * rand);
  } else {
    const x = x0 + k + Math.round(2.5 * P), breite = b - x - seite; let gross = Math.round(h * .125), a, t, hoch;
    for (; ; gross--) {
      schrift(gross, 1); a = umbruch(ort.name, breite); const kl = Math.max(20, Math.round(gross * .66)); schrift(kl); t = umbruch('Etwas defekt? Code scannen und melden.', breite);
      hoch = a.length * gross * 1.15 + kl * .4 + t.length * kl * 1.2; if (hoch <= h - 2 * rand || gross <= 20) { let y = (h - hoch) / 2; schrift(gross, 1); a.forEach(z => { g.fillText(z, x, y); y += gross * 1.15; }); y += kl * .4; schrift(kl); t.forEach(z => { g.fillText(z, x, y); y += kl * 1.2; }); break; }
    }
  }
  if (feld) { // nur der bedruckbare Teil, Punkt für Punkt
    const a = document.createElement('canvas'), [x, y, w, z] = feld.druck; a.width = w; a.height = z; a.getContext('2d').drawImage(c, -x, -y);
    return a.toDataURL('image/png').split(',')[1];
  }
  // Auflösung (300 dpi) in die PNG-Datei schreiben, damit das Bild gleich in Etikettengröße eingefügt wird
  const roh = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()), phys = new Uint8Array(21), v = new DataView(phys.buffer);
  v.setUint32(0, 9); phys.set([112, 72, 89, 115], 4); v.setUint32(8, 11811); v.setUint32(12, 11811); phys[16] = 1;
  let crc = -1; for (let i = 4; i < 17; i++) { crc ^= phys[i]; for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1; } v.setUint32(17, (crc ^ -1) >>> 0);
  return new Blob([roh.slice(0, 33), phys, roh.slice(33)], { type: 'image/png' });
}
/* Direktdruck über den Webdienst des Dymo-Programms (DYMO Connect oder DYMO Label) auf demselben PC.
   Je Etikett: Papiername im Dymo-Programm, Kennung, Lage, Breite und Höhe im Drucker, bedruckbares Feld [x, y, b, h] in Leserichtung.
   Maße in Twips (1/1440 Zoll), 4,8 Twips sind ein Druckpunkt. */
const DYMO = {
  'dymo-57x32': ['30334 2-1/4 in x 1-1/4 in', 'Small30334', 'Portrait', 3240, 1800, [57.6, 86.4, 3124.8, 1627.2], ['Small30334', 'S0722540 multipurpose']],
  'dymo-89x36': ['30321 Large Address', 'LargeAddress', 'Landscape', 2025.6, 5020.8, [321.6, 86.4, 4612.8, 1881.6], ['LargeAddress']],
  'dymo-89x28': ['30252 Address', 'Address', 'Landscape', 1579.2, 5040, [331.2, 86.4, 4622.4, 1435.2], ['Address']],
  'dymo-101x54': ['30323 Shipping', 'Shipping', 'Landscape', 3062.4, 5716.8, [307.2, 86.4, 5323.2, 2918.4], ['Shipping']],
  'dymo-25x25': ['30332 1 in x 1 in', 'Small30332', 'Portrait', 1440, 1440, [81.6, 134.4, 1300.8, 1219.2], ['Small30332']]
};
let dymoDienst = '';
async function dymoRuf(basis, befehl, daten, ms) {
  const a = await fetch(`${basis}/DYMO/DLS/Printing/${befehl}`, { method: daten ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(ms),
    // Leerzeichen als %20: Ein „+“ versteht das Dymo-Programm nicht und sucht dann den Drucker „DYMO+LabelWriter+450“
    ...(daten && { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: Object.entries(daten).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') }) });
  const t = await a.text();
  if (!a.ok) {
    let grund = t; try { const j = JSON.parse(t); grund = typeof j === 'string' ? j : j.ExceptionMessage || j.Message || t; } catch { /* reiner Text */ }
    throw Object.assign(new Error(`${a.status}${grund ? ': ' + grund.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) : ''}`), { status: a.status });
  }
  try { const j = JSON.parse(t); return typeof j === 'string' ? j : String(j); } catch { return t; }
}
async function dymoFinden() {
  if (dymoDienst) try { if (/true/i.test(await dymoRuf(dymoDienst, 'StatusConnected', null, 4000))) return dymoDienst; } catch { /* neu suchen */ }
  dymoDienst = '';
  // Beim ersten Mal fragt der Browser um Erlaubnis, deshalb die lange Wartezeit
  const pruefe = async b => { if (!/true/i.test(await dymoRuf(b, 'StatusConnected', null, 45000))) throw new Error('aus'); return b; };
  try { return dymoDienst = await pruefe('https://127.0.0.1:41951'); } catch { /* weitere Anschlüsse */ }
  try { return dymoDienst = await Promise.any(['https://127.0.0.1:', 'https://localhost:'].flatMap(w => Array.from({ length: 10 }, (_, i) => pruefe(w + (41951 + i))))); } catch { return ''; }
}
/* Mögliche Fassungen eines Etiketts, die wahrscheinlichste zuerst: neues Format von DYMO Connect (Maße in Zoll), dann das alte von DYMO Label (Twips) */
async function dymoFassungen(ort, f) {
  const [papier, id, lage, b, h, d, namen] = DYMO[f[0]], p = x => Math.round(x / 4.8), quer = lage === 'Landscape', z = d.map(x => +(x / 1440).toFixed(4));
  const bild = await qrEtikettBild(ort, f, { blatt: quer ? [p(h), p(b)] : [p(b), p(h)], druck: d.map(p) }), kopf = '<?xml version="1.0" encoding="utf-8"?>';
  const farbe = a => `<SolidColorBrush><Color A="${a}" R="0" G="0" B="0"></Color></SolidColorBrush>`;
  const feld = `<DYMOPoint><X>${z[0]}</X><Y>${z[1]}</Y></DYMOPoint><Size><Width>${z[2]}</Width><Height>${z[3]}</Height></Size>`;
  // Die Reihenfolge der Elemente ist fest vorgeschrieben
  const neu = namen.map(n => ['neu ' + n, `${kopf}<DesktopLabel Version="1"><DYMOLabel Version="3"><Description>DYMO Label</Description><Orientation>${lage}</Orientation><LabelName>${n}</LabelName><InitialLength>0</InitialLength><BorderStyle>SolidLine</BorderStyle><DYMORect>${feld}</DYMORect><BorderColor>${farbe(1)}</BorderColor><BorderThickness>1</BorderThickness><Show_Border>False</Show_Border><DynamicLayoutManager><RotationBehavior>ClearObjects</RotationBehavior><LabelObjects><ImageObject><Name>BILD</Name><Brushes><BackgroundBrush>${farbe(0)}</BackgroundBrush><BorderBrush>${farbe(1)}</BorderBrush><StrokeBrush>${farbe(1)}</StrokeBrush><FillBrush>${farbe(0)}</FillBrush></Brushes><Rotation>Rotation0</Rotation><OutlineThickness>1</OutlineThickness><IsOutlined>False</IsOutlined><BorderStyle>SolidLine</BorderStyle><Margin><DYMOThickness Left="0" Top="0" Right="0" Bottom="0" /></Margin><Data>${bild}</Data><ScaleMode>Uniform</ScaleMode><HorizontalAlignment>Center</HorizontalAlignment><VerticalAlignment>Middle</VerticalAlignment><ObjectLayout>${feld}</ObjectLayout></ImageObject></LabelObjects></DynamicLayoutManager></DYMOLabel><LabelApplication>Blank</LabelApplication><DataTable><Columns></Columns><Rows></Rows></DataTable></DesktopLabel>`]);
  const alt = ['Center', 'Middle'].map(v => ['alt ' + v, `${kopf}<DieCutLabel Version="8.0" Units="twips"><PaperOrientation>${lage}</PaperOrientation><Id>${id}</Id><PaperName>${papier}</PaperName><DrawCommands><RoundRectangle X="0" Y="0" Width="${Math.round(b)}" Height="${Math.round(h)}" Rx="270" Ry="270"/></DrawCommands><ObjectInfo><ImageObject><Name>BILD</Name><ForeColor Alpha="255" Red="0" Green="0" Blue="0"/><BackColor Alpha="0" Red="255" Green="255" Blue="255"/><LinkedObjectName></LinkedObjectName><Rotation>Rotation0</Rotation><IsMirrored>False</IsMirrored><IsVariable>False</IsVariable><Image>${bild}</Image><ScaleMode>Uniform</ScaleMode><BorderWidth>0</BorderWidth><BorderColor Alpha="255" Red="0" Green="0" Blue="0"/><HorizontalAlignment>Center</HorizontalAlignment><VerticalAlignment>${v}</VerticalAlignment></ImageObject><Bounds X="${d[0]}" Y="${d[1]}" Width="${d[2]}" Height="${d[3]}"/></ObjectInfo></DieCutLabel>`]);
  return [...neu, ...alt];
}
// Sendet ein Etikett. Lehnt das Dymo-Programm die Fassung ab (dann wurde nichts gedruckt), kommt die nächste an die Reihe.
async function dymoSenden(basis, drucker, ort, f) {
  const gut = lager.hole('dymofassung', {})?.[f[0]], alle = await dymoFassungen(ort, f); let erster;
  for (const [name, labelXml] of alle.sort((x, y) => (y[0] === gut) - (x[0] === gut))) {
    try {
      const a = await dymoRuf(basis, 'PrintLabel', { printerName: drucker, printParamsXml: '<?xml version="1.0" encoding="utf-8"?><LabelWriterPrintParams><Copies>1</Copies><PrintQuality>BarcodeAndGraphics</PrintQuality></LabelWriterPrintParams>', labelXml, labelSetXml: '' }, 30000);
      if (/^\s*false/i.test(a)) throw new Error('Auftrag nicht gestartet');
      if (name !== gut) lager.setze('dymofassung', { ...lager.hole('dymofassung', {}), [f[0]]: name });
      return;
    } catch (e) { erster = erster || e; if (e.status !== 400 && e.status !== 500) throw e; }
  }
  throw erster;
}
async function dymoDrucken(orte, f, knopf) {
  const lage = $('#dymo-lage'), sage = (t, fehler) => { if (lage.isConnected) { lage.textContent = t; lage.className = fehler ? 'fehler' : 'klein'; } };
  knopf.disabled = true; sage('Suche das Dymo-Programm. Fragt der Browser nach Zugriff auf Geräte oder Apps auf diesem PC, bitte zulassen.');
  let fertig = 0;
  try {
    const basis = await dymoFinden();
    if (!basis) {
      let nein = false;
      for (const name of ['loopback-network', 'local-network-access']) try { if ((await navigator.permissions.query({ name })).state === 'denied') nein = true; } catch { /* kennt der Browser nicht */ }
      return sage(nein ? 'Der Browser blockiert den Zugriff auf das Dymo-Programm. Links neben der Adresse auf das Symbol klicken, den Zugriff auf das lokale Netzwerk zulassen und noch einmal drucken.'
        : 'Das Dymo-Programm antwortet nicht (Code D1). Der Direktdruck geht nur an dem PC, an dem der LabelWriter hängt, und braucht dort „DYMO Connect“ mit laufendem Webdienst.', true);
    }
    const x = new DOMParser().parseFromString(await dymoRuf(basis, 'GetPrinters', null, 15000), 'text/xml'), wert = (d, n) => d.querySelector(n)?.textContent.trim() || '';
    const drucker = [...x.querySelectorAll('LabelWriterPrinter')], d = drucker.find(k => /true/i.test(wert(k, 'IsConnected')));
    if (!d) return sage(drucker.length ? `Der Drucker „${wert(drucker[0], 'Name')}“ ist nicht verbunden (Code D2). Ist er eingeschaltet und angeschlossen?` : 'Das Dymo-Programm kennt keinen LabelWriter (Code D3).', true);
    for (const o of orte) {
      sage(`Drucke ${fertig + 1} von ${orte.length} auf „${wert(d, 'Name')}“.`);
      await dymoSenden(basis, wert(d, 'Name'), o, f);
      fertig++;
    }
    sage(`${fertig === 1 ? 'Ein Etikett' : fertig + ' Etiketten'} an „${wert(d, 'Name')}“ gesendet.`);
  } catch (e) { sage(`Das Dymo-Programm hat den Druck nicht angenommen (Code D4: ${e.message}).${fertig ? ` Gesendet: ${fertig} von ${orte.length}.` : ''}`, true); }
  finally { knopf.disabled = false; }
}
async function qrBilderSpeichern(orte, f, knopf) {
  knopf.disabled = true;
  try {
    for (const o of orte) {
      const a = document.createElement('a'), u = URL.createObjectURL(await qrEtikettBild(o, f));
      a.href = u; a.download = `Etikett ${o.name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim() || o.id}.png`; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 20000); await new Promise(r => setTimeout(r, 350));
    }
    melde(orte.length === 1 ? 'Das Etikett ist als Bild gespeichert.' : `${orte.length} Etiketten sind als Bilder gespeichert.`);
  } finally { knopf.disabled = false; }
}
function zeigeQr(id) {
  if (stand.ich.rolle !== 'admin') return gesperrt();
  const f = qrDruck(lager.hole('qrformat', 'a4-mittel'));
  const l = id === 'alle' ? [...stand.orte].sort((x, y) => ETAGEN.indexOf(x.etage) - ETAGEN.indexOf(y.etage) || x.name.localeCompare(y.name, 'de')) : stand.orte.filter(x => x.id === id);
  $('#blatt').innerHTML = kopf(id === 'alle' ? 'QR-Codes' : 'QR-Code', 'orte') + (l.length ? `<div class="nichtdrucken"><label>Format<select id="qr-format">${QR_FORMATE.map(x => `<option value="${x[0]}">${x[1]}</option>`).join('')}</select></label>
    <p class="klein" style="margin:8px 0 12px">${f[2] ? 'Druckt ohne Druckdialog. Das geht an dem PC, an dem der LabelWriter hängt, mit dem Programm DYMO Connect. Jeder Code kommt auf ein eigenes Etikett.' : 'Die Vorschau zeigt die Codes in Druckgröße.'}${f[0] === 'dymo-25x25' || f[0] === 'a4-klein' ? ' Bei dieser Größe muss das Handy zum Scannen nah heran.' : ''}</p>
    ${f[2] ? `<div class="reihe" style="margin-top:0"><button type="button" class="knopf" id="dymo-los">${l.length > 1 ? l.length + ' Etiketten drucken' : 'Etikett drucken'}</button></div><p id="dymo-lage" class="klein" role="status" style="margin-top:8px"></p>
    <details><summary>Andere Wege</summary>
      <p class="klein">Als Bild speichern und im Dymo-Programm auf das passende Etikett einfügen:</p>
      <div class="reihe" style="margin:8px 0 14px"><button type="button" class="zweit" id="qr-bild">${l.length > 1 ? 'Etiketten als Bilder speichern' : 'Etikett als Bild speichern'}</button></div>
      <p class="klein">Über den Druckdialog des Browsers. Das Etikett 11354 kommt dabei verdreht heraus. Dort das passende Papierformat wählen, Ränder „Keine“.</p>
      <label style="margin:8px 0">Ausrichtung<select id="qr-lage">${QR_LAGEN.map(x => `<option value="${x[0]}">${x[1]}</option>`).join('')}</select></label>
      <div class="reihe" style="margin-top:0">${druckKnopf()}</div></details>` : `<div class="reihe" style="margin-top:0">${druckKnopf()}</div>`}
    ${DEMO ? '<p class="klein" style="margin-top:8px">In der Demo führen die Codes noch ins Leere. In der eingerichteten App öffnen sie die Meldung für den Ort.</p>' : ''}</div>
    <div class="qrgitter f-${f[0]}${f[2] && f[0] !== 'dymo-25x25' ? ' quer' : ''}">${l.map(x => `<div class="qrseite"><div class="qrkarte"><div class="qrbild">${qrBild(meldeAdresse(x.id))}</div><div class="qrtext"><strong>${esc(x.name)}</strong><span>Etwas defekt? Code scannen und melden.</span></div></div></div>`).join('')}</div>` : '<p class="leer">Diesen Ort gibt es nicht mehr.</p>');
  if ($('#qr-format')) { $('#qr-format').value = f[0]; $('#qr-format').onchange = e => { lager.setze('qrformat', e.target.value); zeigeQr(id); }; }
  if ($('#dymo-los')) $('#dymo-los').onclick = e => dymoDrucken(l, f, e.currentTarget);
  if ($('#qr-bild')) $('#qr-bild').onclick = e => qrBilderSpeichern(l, f, e.currentTarget);
  if ($('#qr-lage')) { $('#qr-lage').value = qrLage(f[0]); $('#qr-lage').onchange = e => { lager.setze('qrlage', { ...lager.hole('qrlage', {}), [f[0]]: e.target.value }); zeigeQr(id); }; }
}

/* ---------- Monatsbericht ---------- */
function zeigeBericht() {
  if (stand.ich.rolle !== 'admin') return gesperrt();
  const b = $('#blatt'), monat = merk.monat ||= heute().slice(0, 7);
  b.innerHTML = kopf('Monatsbericht', 'konto') + `<form id="berichtform" class="reihe nichtdrucken" style="margin-top:0"><input type="month" id="b-monat" value="${esc(monat)}" aria-label="Monat" placeholder="2026-12" style="flex:1 1 160px;width:auto"><button class="knopf">Anzeigen</button></form><div id="b-inhalt" aria-live="polite"><p class="leer">Wird geladen</p></div>`;
  $('#berichtform').onsubmit = e => { e.preventDefault(); merk.monat = $('#b-monat').value; zeigeBericht(); };
  const balken = (titel, l) => l.length ? `<h3 class="abschnitt" style="margin-bottom:8px">${titel}</h3>${l.map(([n, z]) => `<div class="balken"><span>${esc(n)}</span><span><i style="width:${Math.round(z / l[0][1] * 100)}%"></i></span><b>${z}</b></div>`).join('')}` : '';
  api('bericht', { monat }).then(({ bericht: r }) => {
    if (sicht !== 'bericht' || !$('#b-inhalt')) return;
    const name = new Date(r.monat + '-15T12:00:00Z').toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('#b-inhalt').innerHTML = `<h3 style="margin-top:18px;font-size:20px">${esc(name)}</h3>
      <div class="zahlen"><div><b>${r.neu}</b>neu gemeldet</div><div><b>${r.erledigt}</b>erledigt</div><div><b>${r.median === null ? '–' : String(r.median).replace('.', ',')}</b>Tage bis zur Erledigung (Median)</div>
      <div><b>${r.rundgaenge}</b>Rundgänge, dabei ${r.maengel === 1 ? '1 Mangel' : r.maengel + ' Mängel'}</div><div><b>${r.offen}</b>heute offen</div><div><b>${r.ueberfaellig}</b>heute überfällig</div></div>
      ${balken('Wo am meisten gemeldet wurde', r.orte)}${balken('Meldungen je Bereich', r.bereiche)}${balken('Erledigt von', r.wer)}
      <p class="klein" style="margin-top:18px">Die Dauer zählt nur einmalige Aufgaben. Gelöschte Aufgaben fehlen im Bericht.</p><div class="reihe">${druckKnopf()}</div>`;
  }).catch(e => { if ($('#b-inhalt')) $('#b-inhalt').innerHTML = `<p class="fehler" style="margin-top:14px">${esc(e.message)}</p>`; });
}

/* ---------- Einstellungen ---------- */
function zeigeEinstellungen() {
  if (stand.ich.rolle !== 'admin') return gesperrt();
  const es = stand.einstellungen;
  $('#blatt').innerHTML = kopf('Einstellungen', 'konto') + `<form id="einstform">
    <label>Bereiche<small>Ein Bereich je Zeile, zum Beispiel Klinik, Labor oder Fuhrpark. Danach lässt sich die Liste filtern.</small><textarea id="es-bereiche" style="min-height:130px">${esc(es.bereiche.join('\n'))}</textarea></label>
    <label>Schnellmeldungen<small>Häufige Mängel, die sich beim Eintragen mit einem Tipp auswählen lassen. Eine je Zeile, höchstens 12.</small><textarea id="es-schnell" style="min-height:160px">${esc(es.schnell.join('\n'))}</textarea></label>
    <label class="schalter"><input type="checkbox" id="es-mail" ${es.tagesmail === false ? '' : 'checked'}>Tägliche E-Mail an die Administratoren</label>
    <p class="klein" style="margin-top:-10px">Sie kommt morgens und nur dann, wenn Aufgaben seit mindestens drei Tagen überfällig sind oder eine Wartung ansteht.</p>
    <p class="fehler" role="alert"></p><button class="knopf" style="justify-self:start">Speichern</button></form>`;
  $('#einstform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('#einstform .fehler'); f.textContent = ''; k.disabled = true;
    try { await api('einstellungenSpeichern', { bereiche: $('#es-bereiche').value.split('\n'), schnell: $('#es-schnell').value.split('\n'), tagesmail: $('#es-mail').checked }); melde('Einstellungen gespeichert.'); zeigeEinstellungen(); }
    catch (x) { f.textContent = x.message; k.disabled = false; }
  };
}

/* ---------- Alte Daten löschen (nur Administratoren, nur mit PIN) ---------- */
function zeigeLoeschen() {
  if (stand.ich.rolle !== 'admin') return gesperrt();
  const b = $('#blatt');
  b.innerHTML = kopf('Alte Daten löschen', 'konto') + `<form id="loeschform">
    <label class="schalter"><input type="radio" name="was" id="l-bis" checked>Erledigte Aufgaben bis einschließlich</label>
    <input type="date" id="l-datum" aria-label="Erledigt bis einschließlich" value="${terminNr(heute(), 'monate', -12, 1)}" style="margin-top:-10px">
    <label class="schalter"><input type="radio" name="was" id="l-alles">Alle Aufgaben, auch die offenen</label>
    <label class="schalter"><input type="checkbox" id="l-nachweise" checked>Protokolle erledigter Rundgänge behalten</label>
    <p id="l-zahl" class="kasten" aria-live="polite">Wird gezählt</p>
    <p class="klein">Gelöscht werden die Aufgaben mit ihren Rückfragen und Fotos. Benutzer, Orte, Anlagen und Einstellungen bleiben. Das Löschen lässt sich nicht rückgängig machen.</p>
    <label>Deine PIN zur Bestätigung<input id="l-pin" type="password" inputmode="numeric" autocomplete="off" required></label>
    <p class="fehler" role="alert"></p><button class="gefahr" style="justify-self:start">Endgültig löschen</button></form>`;
  const wahl = () => ({ alles: $('#l-alles').checked, bis: $('#l-datum').value, nachweise: $('#l-nachweise').checked });
  let anzahl = 0, lauf = 0;
  const zaehle = async () => {
    const nr = ++lauf; $('#l-datum').disabled = $('#l-alles').checked;
    try {
      const r = await api('bereinigen', { ...wahl(), zaehlen: true });
      if (nr !== lauf || !$('#l-zahl')) return;
      anzahl = r.anzahl;
      $('#l-zahl').textContent = r.anzahl ? `Das betrifft ${r.anzahl === 1 ? '1 Aufgabe' : r.anzahl + ' Aufgaben'} mit ${r.fotos === 1 ? '1 Foto' : r.fotos + ' Fotos'}.` : 'Dazu gibt es nichts zu löschen.';
    } catch (e) { if (nr === lauf && $('#l-zahl')) { anzahl = 0; $('#l-zahl').textContent = e.message; } }
  };
  ['#l-bis', '#l-alles', '#l-nachweise', '#l-datum'].forEach(s => $(s).onchange = zaehle); zaehle();
  $('#loeschform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('#loeschform .fehler'), w = wahl(), pin = $('#l-pin').value; f.textContent = '';
    if (!anzahl) { f.textContent = 'Dazu gibt es nichts zu löschen.'; return; }
    if (!await frage(`${anzahl === 1 ? '1 Aufgabe' : anzahl + ' Aufgaben'} ${w.alles ? '(auch offene) ' : ''}endgültig löschen?`, 'Endgültig löschen')) return;
    k.disabled = true;
    try {
      let summe = 0, r;
      do { r = await api('bereinigen', { ...w, pin }, 180); summe += r.geloescht; $('#l-zahl').textContent = `${summe} gelöscht, ${r.rest} folgen noch. Bitte die App geöffnet lassen.`; } while (r.rest > 0 && r.geloescht > 0);
      archiv = []; archivFragen = []; archivWeiter = true;
      melde(`${summe === 1 ? '1 Aufgabe wurde' : summe + ' Aufgaben wurden'} gelöscht.`);
      if (sicht === 'loeschen') zeigeLoeschen();
    } catch (x) { if ($('#loeschform')) { f.textContent = x.message; k.disabled = false; $('#l-pin').value = ''; } }
  };
}
const SEITEN = { konto: zeigeKonto, anlagen: zeigeAnlagen, anlage: zeigeAnlage, orte: zeigeOrte, qr: zeigeQr, bericht: zeigeBericht, einstellungen: zeigeEinstellungen, loeschen: zeigeLoeschen };

/* ---------- Seite für Fremdfirmen (ohne Anmeldung, nur über den Link) ---------- */
async function zeigeExtern() {
  const link = location.hash.slice(8), w = $('#extern');
  $('#arbeit').hidden = $('#kontoknopf').hidden = $('#anmeldung').hidden = true; document.body.classList.remove('offen');
  w.hidden = false; $('#lage').textContent = 'Auftrag für eine Fachfirma';
  w.innerHTML = '<p class="leer">Wird geladen</p>';
  let r;
  try { r = await ruf({ aktion: 'externLesen', link }); } catch (e) { w.innerHTML = `<h2>Keine Verbindung</h2><p style="margin-top:10px">Bitte die Seite später noch einmal öffnen.</p>`; return; }
  if (!r.ok) { w.innerHTML = `<h2>Dieser Link gilt nicht mehr</h2><p style="margin-top:10px">Bitte beim Auftraggeber einen neuen Link anfordern.</p>`; return; }
  const a = r.auftrag, fotos = [];
  w.innerHTML = `<h2>${esc(a.titel)}</h2>${a.dringend ? '<p style="margin-top:8px"><span class="marke">Dringend</span></p>' : ''}
    ${a.beschreibung ? `<p class="vor block">${esc(a.beschreibung)}</p>` : ''}${bilder(a.fotos, 'Foto')}
    <dl>${a.ort ? `<dt>Ort</dt><dd>${esc(a.ort)}</dd>` : ''}${a.faellig ? `<dt>Termin</dt><dd>${esc(tag(a.faellig))}</dd>` : ''}</dl>
    ${!a.offen ? '<p class="erledigt">Diese Aufgabe ist abgeschlossen. Vielen Dank.</p>' : `${a.gemeldet ? `<p class="erledigt fremd">Die Arbeit wurde am ${esc(stempel(a.gemeldet))} bereits als fertig gemeldet. Eine neue Meldung ersetzt die bisherige.</p>` : ''}
    <form id="externform" class="abschnitt"><h3>Arbeit als fertig melden</h3>
    <label>Firma und Name<input id="x-name" maxlength="80" required autocomplete="organization"></label>
    <label>Was wurde gemacht?<textarea id="x-notiz" maxlength="1000"></textarea></label>
    <div class="feld"><span>Fotos (höchstens 2)</span><div class="fotos" id="x-fotos" hidden></div><div class="reihe" style="margin-top:4px"><button type="button" class="zweit" id="x-waehlen">Foto hinzufügen</button></div><input type="file" id="x-datei" accept="image/*" hidden></div>
    <p class="fehler" role="alert"></p><button class="knopf" style="justify-self:start">Als fertig melden</button></form>`}`;
  fuelleBilder(w, link);
  if (!a.offen) return;
  $('#x-waehlen').onclick = () => $('#x-datei').click();
  $('#x-datei').onchange = async e => { await nimmFotos(e.target, fotos, 2); zeigeMini($('#x-fotos'), fotos); };
  $('#externform').onsubmit = async e => {
    e.preventDefault(); const k = e.submitter, f = $('#externform .fehler'); f.textContent = ''; k.disabled = true;
    try {
      const x = await ruf({ aktion: 'externMelden', link, name: $('#x-name').value, notiz: $('#x-notiz').value, fotos }, 90);
      if (!x.ok) throw new Error(x.fehler);
      w.innerHTML = '<h2>Vielen Dank</h2><p style="margin-top:10px">Die Meldung ist angekommen. Der Hausmeister prüft die Arbeit und schließt die Aufgabe ab.</p>';
    } catch (y) { f.textContent = y.message; k.disabled = false; }
  };
}

/* ---------- Installation als App ---------- */
let installFrage = null;
function istInstalliert() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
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
  const ios = istIos(), android = /Android/.test(navigator.userAgent);
  const wege = [
    ['iPhone und iPad', ios, ['Diese Seite in Safari öffnen.', 'Auf das Teilen-Symbol tippen (Quadrat mit Pfeil nach oben).', '„Zum Home-Bildschirm“ wählen und mit „Hinzufügen“ bestätigen.']],
    ['Android', android, ['Diese Seite in Chrome öffnen.', 'Oben rechts das Menü mit den drei Punkten öffnen.', '„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.']],
    ['PC und Mac', !ios && !android, ['Diese Seite in Chrome oder Edge öffnen.', 'Rechts in der Adressleiste auf das Installationssymbol klicken oder im Browser-Menü „App installieren“ wählen.', 'Mit „Installieren“ bestätigen. In Safari am Mac: Menü „Ablage“, dann „Zum Dock hinzufügen“.']]
  ].sort((a, b) => b[1] - a[1]);
  const block = w => `<h3>${w[0]}</h3><ol>${w[2].map(s => `<li>${s}</li>`).join('')}</ol>`;
  $('#info div').innerHTML = '<h2>Als App installieren</h2>' + block(wege[0]) + '<details><summary>Andere Geräte</summary>' + wege.slice(1).map(block).join('') + '</details>';
  $('#info').showModal();
}

/* ---------- Automatische Update-Prüfung ---------- */
const APP_DATEIEN = ['./', 'index.html', 'style.css', 'version.js', 'config.js', 'kern.js', 'demo.js', 'qr.js', 'app.js', 'sw.js', 'manifest.webmanifest'];
let neueVersion = '', letztePruefung = 0;
// Niemals mitten in einer Eingabe neu laden
const tipptGerade = () => !!formular || !!document.querySelector('dialog[open], #k-form form') || Object.values(entwuerfe).some(w => w.text.trim()) ||
  /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || [...document.querySelectorAll('#anmeldung input, #extern input, #extern textarea')].some(i => i.value);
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
function start() {
  $('#fassung').textContent = VERSION;
  if (istExtern()) return zeigeExtern();
  if (token && stand) { zeichne(); abgleich(); }
  else if (token) api('sync', {}).catch(e => { if (token && !$('#pinpflicht')) abgemeldet(e.message); });
  else abgemeldet('');
}
hinweis();
start();
speicher.hole('schlange').then(v => { if (Array.isArray(v) && v.length) { schlange = v; if (stand && !istExtern()) zeichneListe(); sendeSchlange(); } });
if (ALS_APP && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
pruefeUpdate('start');
}
