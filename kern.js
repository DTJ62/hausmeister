/* Kern der Hausmeister-App: alle Regeln und Rechte.
   Läuft unverändert im Google-Skript (Server) und im Browser (Demo-Modus).
   "db" ist die austauschbare Speicherschicht (Google, Demo, später z. B. Synology). */

var ROLLEN = ['admin', 'hausmeister', 'mitarbeiter'];
var MAX_FOTOS = 4;

function Abbruch(text, code) { this.text = text; this.code = code || 'FEHLER'; }
function pruefe(ok, text, code) { if (!ok) throw new Abbruch(text, code); }
function text_(v, max) { return String(v === undefined || v === null ? '' : v).trim().slice(0, max); }
function id_(v) { v = String(v || ''); pruefe(/^[A-Za-z0-9-]{8,64}$/.test(v), 'Ungültige Kennung.'); return v; }
function zwei_(n) { return (n < 10 ? '0' : '') + n; }

function istDatum(s) {
  var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (!m) return false;
  var d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3];
}

/* k-ter Termin einer Serie, immer vom ersten Termin aus gerechnet:
   So bleibt "monatlich am 31." nach dem Februar wieder am 31. */
function terminNr(start, einheit, n, k) {
  var p = start.split('-').map(Number), d;
  if (einheit === 'monate') {
    var monat = p[1] - 1 + n * k;
    var letzter = new Date(Date.UTC(p[0], monat + 1, 0)).getUTCDate();
    d = new Date(Date.UTC(p[0], monat, Math.min(p[2], letzter)));
  } else {
    d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n * k * (einheit === 'wochen' ? 7 : 1)));
  }
  return d.getUTCFullYear() + '-' + zwei_(d.getUTCMonth() + 1) + '-' + zwei_(d.getUTCDate());
}
function naechsterTermin(a, heute) {
  var nach = a.faellig > heute ? a.faellig : heute, k = 1, t;
  while ((t = terminNr(a.serienstart, a.wiederholung.einheit, a.wiederholung.n, k)) <= nach) k++;
  return t;
}

function mail_(v) {
  v = text_(v, 120);
  pruefe(!v || /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(v), 'Die E-Mail-Adresse ist ungültig.');
  return v;
}

function stand_(db, ich) {
  var rev = db.rev(); // zuerst lesen, damit nie neuere Daten als "alt" gelten
  return {
    rev: rev,
    ich: { id: ich.id, name: ich.name, rolle: ich.rolle, email: ich.email || '' },
    benutzer: db.alle('Benutzer').map(function (b) {
      var o = { id: b.id, name: b.name, rolle: b.rolle, aktiv: b.aktiv };
      if (ich.rolle === 'admin') o.email = b.email || ''; // Adressen sieht nur der Administrator
      return o;
    }),
    aufgaben: db.alle('Aufgaben'),
    nachrichten: db.alle('Rueckfragen')
  };
}

function pinOk_(pin) {
  pin = String(pin || '');
  pruefe(/^\d{6,12}$/.test(pin), 'Die PIN braucht 6 bis 12 Ziffern.');
  pruefe(!/^(\d)\1+$/.test(pin) && '0123456789012'.indexOf(pin) < 0, 'Diese PIN ist zu leicht zu erraten.');
  return pin;
}
function setzePin_(db, b, pin) { b.salz = db.zufall(); b.pin = db.hash(b.salz + ':' + pin); }
function sitzungenLoeschen_(db, benutzerId, ausser) {
  db.alle('Sitzungen').forEach(function (s) {
    if (s.benutzer === benutzerId && s.id !== ausser) db.loesche('Sitzungen', s.id);
  });
}
function fotoFrei_(db, fotoIds) {
  var belegt = {};
  db.alle('Aufgaben').forEach(function (a) { a.fotos.forEach(function (f) { belegt[f] = 1; }); });
  fotoIds.forEach(function (f) { if (!belegt[f]) db.fotoLoeschen(f); });
}
function finde_(db, tab, id, text) {
  var x = db.alle(tab).filter(function (o) { return o.id === id; })[0];
  pruefe(x, text || 'Diese Aufgabe gibt es nicht mehr.');
  return x;
}

function anmelden_(req, db) {
  var name = text_(req.name, 80).toLowerCase(), falsch = 'Name oder PIN stimmt nicht.';
  var b = db.alle('Benutzer').filter(function (x) { return x.aktiv && x.name.toLowerCase() === name; })[0];
  pruefe(b, falsch);
  var jetzt = db.jetzt();
  pruefe(!(b.gesperrtBis && b.gesperrtBis > jetzt), 'Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.');
  if (db.hash(b.salz + ':' + String(req.pin || '')) !== b.pin) {
    b.fehlversuche = (b.fehlversuche || 0) + 1;
    if (b.fehlversuche >= 5) {
      b.fehlversuche = 0;
      b.gesperrtBis = new Date(Date.parse(jetzt) + 15 * 60000).toISOString();
    }
    db.setze('Benutzer', b);
    throw new Abbruch(falsch);
  }
  b.fehlversuche = 0; b.gesperrtBis = '';
  db.setze('Benutzer', b);
  db.alle('Sitzungen').forEach(function (s) { if (s.bis < jetzt) db.loesche('Sitzungen', s.id); });
  var token = db.zufall() + db.zufall();
  db.setze('Sitzungen', { id: db.hash(token), benutzer: b.id, bis: new Date(Date.parse(jetzt) + 90 * 864e5).toISOString() });
  return { token: token, pinNeu: !!b.pinNeu, name: b.name, stand: b.pinNeu ? null : stand_(db, b) };
}

var AKTIONEN = {
  aufgabeSpeichern: function (req, db, ich) {
    var e = req.aufgabe || {}, id = id_(e.id), jetzt = db.jetzt();
    var alt = db.alle('Aufgaben').filter(function (a) { return a.id === id; })[0];
    if (req.neu && alt) return; // Wiederholung nach Verbindungsabbruch
    pruefe(req.neu || alt, 'Diese Aufgabe gibt es nicht mehr.');
    if (alt) {
      pruefe(ich.rolle === 'admin' || alt.erstelltVon === ich.id, 'Ändern kann nur der Ersteller oder ein Administrator.');
      pruefe(alt.status === 'offen', 'Erledigte Aufgaben lassen sich nicht ändern.');
      pruefe(alt.geaendertAm === req.basis, 'Die Aufgabe wurde inzwischen geändert. Bitte neu öffnen.');
    }
    var a = alt || { id: id, erstelltVon: ich.id, erstelltAm: jetzt, status: 'offen', erledigtVon: '', erledigtAm: '', folge: '', serienstart: '' };
    var titel = text_(e.titel, 120), faellig = text_(e.faellig, 10), w = null;
    pruefe(titel, 'Bitte kurz angeben, was zu tun ist.');
    pruefe(!faellig || istDatum(faellig), 'Das Datum ist ungültig.');
    if (e.wiederholung) {
      w = { n: Math.floor(Number(e.wiederholung.n)), einheit: String(e.wiederholung.einheit) };
      pruefe(w.n >= 1 && w.n <= 365 && ['tage', 'wochen', 'monate'].indexOf(w.einheit) >= 0, 'Der Zeitraum ist ungültig.');
      pruefe(faellig, 'Für eine wiederkehrende Aufgabe fehlt der erste Termin.');
    }
    var wunsch = Array.isArray(e.fotos) ? e.fotos : [], vorher = alt ? alt.fotos : [];
    pruefe(wunsch.length <= MAX_FOTOS, 'Höchstens ' + MAX_FOTOS + ' Fotos je Aufgabe.');
    wunsch.forEach(function (f) {
      pruefe(f && (f.id ? vorher.indexOf(f.id) >= 0 : /^\/9j\/[A-Za-z0-9+\/]+=*$/.test(f.jpeg || '') && f.jpeg.length < 4e6), 'Ein Foto konnte nicht gelesen werden.');
    });
    if (!alt || alt.faellig !== faellig || JSON.stringify(alt.wiederholung) !== JSON.stringify(w)) a.serienstart = faellig;
    a.fotos = wunsch.map(function (f) { return f.id || db.fotoSpeichern(f.jpeg, titel); });
    a.titel = titel; a.beschreibung = text_(e.beschreibung, 2000); a.ort = text_(e.ort, 120);
    a.dringend = !!e.dringend; a.faellig = faellig; a.wiederholung = w; a.geaendertAm = jetzt;
    db.setze('Aufgaben', a);
    fotoFrei_(db, vorher);
  },

  aufgabeLoeschen: function (req, db, ich) {
    var a = finde_(db, 'Aufgaben', req.id);
    pruefe(ich.rolle === 'admin' || (a.erstelltVon === ich.id && a.status === 'offen'), 'Löschen kann nur der Ersteller (solange offen) oder ein Administrator.');
    db.loesche('Aufgaben', a.id);
    db.alle('Rueckfragen').forEach(function (n) { if (n.aufgabe === a.id) db.loesche('Rueckfragen', n.id); });
    fotoFrei_(db, a.fotos);
  },

  erledigen: function (req, db, ich) {
    pruefe(ich.rolle !== 'mitarbeiter', 'Als erledigt melden kann nur der Hausmeister oder ein Administrator.');
    var a = finde_(db, 'Aufgaben', req.id), jetzt = db.jetzt();
    if (a.status === 'erledigt') {
      pruefe(a.erledigtVon === ich.id, 'Die Aufgabe wurde bereits als erledigt gemeldet.');
      return;
    }
    if (a.wiederholung) {
      var f = JSON.parse(JSON.stringify(a));
      f.id = db.zufall(); f.faellig = naechsterTermin(a, db.heute());
      f.erstelltAm = f.geaendertAm = jetzt; f.folge = '';
      db.setze('Aufgaben', f);
      a.folge = f.id;
    }
    a.status = 'erledigt'; a.erledigtVon = ich.id; a.erledigtAm = a.geaendertAm = jetzt;
    db.setze('Aufgaben', a);
  },

  wiederOeffnen: function (req, db, ich) {
    var a = finde_(db, 'Aufgaben', req.id);
    if (a.status === 'offen') return;
    pruefe(ich.rolle === 'admin' || a.erledigtVon === ich.id, 'Zurücknehmen kann nur, wer erledigt gemeldet hat, oder ein Administrator.');
    if (a.wiederholung) {
      var f = db.alle('Aufgaben').filter(function (x) { return x.id === a.folge; })[0];
      var unberuehrt = f && f.status === 'offen' && f.geaendertAm === f.erstelltAm &&
        !db.alle('Rueckfragen').some(function (n) { return n.aufgabe === f.id; });
      if (unberuehrt) db.loesche('Aufgaben', f.id);
      else a.wiederholung = null; // Die Serie läuft im Folgetermin weiter bzw. wurde beendet
    }
    a.status = 'offen'; a.erledigtVon = a.erledigtAm = a.folge = ''; a.geaendertAm = db.jetzt();
    db.setze('Aufgaben', a);
  },

  rueckfrage: function (req, db, ich) {
    var a = finde_(db, 'Aufgaben', req.aufgabe), id = id_(req.id), t = text_(req.text, 1000);
    pruefe(t, 'Bitte einen Text eingeben.');
    var verlauf = db.alle('Rueckfragen').filter(function (n) { return n.aufgabe === a.id; });
    if (verlauf.some(function (n) { return n.id === id; })) return;
    pruefe(ich.rolle !== 'mitarbeiter' || (a.erstelltVon === ich.id && verlauf.length), 'Rückfragen stellt der Hausmeister, antworten kann der Ersteller.');
    db.setze('Rueckfragen', { id: id, aufgabe: a.id, von: ich.id, am: db.jetzt(), text: t });
    // Hinweis: Frage geht an den Ersteller, dessen Antwort an alle, die gefragt haben
    var an = ich.id === a.erstelltVon ? verlauf.map(function (n) { return n.von; }) : [a.erstelltVon];
    db.alle('Benutzer').forEach(function (b) {
      if (b.aktiv && b.email && b.id !== ich.id && an.indexOf(b.id) >= 0) db.hinweis(b.email, ich.name, a, t, ich.id === a.erstelltVon);
    });
  },

  mailAendern: function (req, db, ich) { ich.email = mail_(req.email); db.setze('Benutzer', ich); },

  benutzerSpeichern: function (req, db, ich) {
    pruefe(ich.rolle === 'admin', 'Das darf nur ein Administrator.');
    var e = req.benutzer || {}, alle = db.alle('Benutzer'), name = text_(e.name, 80);
    var b = e.id ? finde_(db, 'Benutzer', e.id, 'Diesen Benutzer gibt es nicht.') : { id: db.zufall(), fehlversuche: 0, gesperrtBis: '' };
    pruefe(name, 'Bitte einen Namen eingeben.');
    pruefe(ROLLEN.indexOf(e.rolle) >= 0, 'Unbekannte Rolle.');
    pruefe(!alle.some(function (x) { return x.id !== b.id && x.name.toLowerCase() === name.toLowerCase(); }), 'Diesen Namen gibt es schon.');
    pruefe(e.id || e.pin, 'Bitte eine Start-PIN vergeben.');
    b.name = name; b.rolle = e.rolle; b.aktiv = e.aktiv !== false; b.email = mail_(e.email);
    pruefe((b.rolle === 'admin' && b.aktiv) || alle.some(function (x) { return x.id !== b.id && x.rolle === 'admin' && x.aktiv; }),
      'Mindestens ein aktiver Administrator muss bleiben.');
    if (e.pin) { setzePin_(db, b, pinOk_(e.pin)); b.pinNeu = true; b.fehlversuche = 0; b.gesperrtBis = ''; }
    db.setze('Benutzer', b);
    if (e.pin || !b.aktiv) sitzungenLoeschen_(db, b.id);
  }
};

function verarbeite(req, db) {
  try {
    var a = req.aktion;
    if (a === 'anmelden') return db.sperre(function () { var r = anmelden_(req, db); r.ok = true; return r; });
    var sid = db.hash(String(req.token || '')), wer = function () {
      var s = db.alle('Sitzungen').filter(function (x) { return x.id === sid && x.bis > db.jetzt(); })[0];
      var b = s && db.alle('Benutzer').filter(function (x) { return x.id === s.benutzer && x.aktiv; })[0];
      pruefe(b, 'Bitte neu anmelden.', 'ANMELDEN');
      return b;
    };
    if (a === 'abmelden') return db.sperre(function () { db.loesche('Sitzungen', sid); return { ok: true }; });
    if (a === 'pinAendern') return db.sperre(function () {
      var b = wer();
      pruefe(db.hash(b.salz + ':' + String(req.alt || '')) === b.pin, 'Die bisherige PIN stimmt nicht.');
      pruefe(req.alt !== req.neu, 'Bitte eine andere PIN als bisher wählen.');
      setzePin_(db, b, pinOk_(req.neu)); b.pinNeu = false;
      db.setze('Benutzer', b);
      sitzungenLoeschen_(db, b.id, sid);
      return { ok: true, stand: stand_(db, b) };
    });
    var ich = wer();
    pruefe(!ich.pinNeu, 'Bitte zuerst eine eigene PIN festlegen.', 'PIN_NEU');
    if (a === 'sync') return req.rev === db.rev() ? { ok: true, gleich: true } : { ok: true, stand: stand_(db, ich) };
    if (a === 'foto') {
      pruefe(db.alle('Aufgaben').some(function (x) { return x.fotos.indexOf(req.id) >= 0; }), 'Dieses Foto gibt es nicht.');
      return { ok: true, jpeg: db.fotoLesen(req.id) };
    }
    pruefe(Object.prototype.hasOwnProperty.call(AKTIONEN, a), 'Unbekannte Aktion.');
    return db.sperre(function () {
      ich = wer();
      AKTIONEN[a](req, db, ich);
      db.revPlus();
      return { ok: true, stand: stand_(db, wer()) };
    });
  } catch (f) {
    if (f instanceof Abbruch) return { ok: false, fehler: f.text, code: f.code };
    if (typeof console !== 'undefined') console.error(f && f.stack || f);
    return { ok: false, fehler: 'Speichern oder Laden ist fehlgeschlagen. Bitte erneut versuchen.', code: 'SERVER' };
  }
}
