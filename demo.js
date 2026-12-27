/* Demo-Speicher: Beispieldaten nur in diesem Browser. */
var DEMO_NUTZER = [['admin', 'Andrea Admin'], ['hausmeister', 'Hans Hausmeister'], ['mitarbeiter', 'Mia Mitarbeiterin']];
var DEMO_PIN = '482913';
function demoDb() {
  var K = 'hm-demo', d;
  try { d = JSON.parse(localStorage.getItem(K)); } catch (e) {}
  function zufall() { return 'xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
  function heute() { return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }); }
  function plus(t) { return terminNr(heute(), 'tage', 1, t); }
  function neu() {
    d = { rev: 1, fotos: {}, Benutzer: [], Aufgaben: [], Rueckfragen: [], Sitzungen: [] };
    DEMO_NUTZER.forEach(function (n) { d.Benutzer.push({ id: 'demo-' + n[0], name: n[1], rolle: n[0], aktiv: true, salz: '', pin: ':' + DEMO_PIN }); });
    function a(nr, titel, ort, text, tage, von, w, dringend, vorStd, fertigVorStd) {
      var am = new Date(Date.now() - vorStd * 36e5).toISOString(), f = tage === null ? '' : plus(tage);
      d.Aufgaben.push({ id: 'aufgabe-' + nr, titel: titel, ort: ort, beschreibung: text, faellig: f, serienstart: f, erstelltVon: 'demo-' + von, erstelltAm: am, geaendertAm: am,
        wiederholung: w, dringend: dringend, fotos: [], folge: '', status: fertigVorStd ? 'erledigt' : 'offen',
        erledigtVon: fertigVorStd ? 'demo-hausmeister' : '', erledigtAm: fertigVorStd ? new Date(Date.now() - fertigVorStd * 36e5).toISOString() : '' });
    }
    a(1, 'Deckenleuchte flackert', 'Flur 2. OG', 'Die zweite Leuchte vom Aufzug aus flackert und geht zeitweise ganz aus.', -1, 'mitarbeiter', null, true, 50);
    a(2, 'Laub vor dem Eingang entfernen', 'Haupteingang', 'Bei Nässe rutschig. Bitte auch die Ablaufrinne prüfen.', 0, 'admin', { n: 1, einheit: 'wochen' }, false, 170);
    a(3, 'Unrat neben den Mülltonnen', 'Hof', 'Kartons und ein alter Stuhl.', 2, 'mitarbeiter', null, false, 20);
    a(4, 'Notbeleuchtung prüfen', 'Alle Stockwerke', 'Kurztest auslösen und defekte Leuchten notieren.', 12, 'admin', { n: 1, einheit: 'monate' }, false, 400);
    a(5, 'Türschließer nachstellen', 'Personaleingang', 'Die Tür fällt zu schnell zu.', null, 'mitarbeiter', null, false, 90);
    a(6, 'Wasserhahn tropft', 'Teeküche 1. OG', '', -3, 'mitarbeiter', null, false, 130, 70);
    d.Rueckfragen.push({ id: 'frage-0001', aufgabe: 'aufgabe-3', von: 'demo-hausmeister', am: new Date(Date.now() - 5 * 36e5).toISOString(), text: 'Kann der Stuhl auch weg?' });
  }
  if (!d || !d.Benutzer) neu();
  function sichern() { try { localStorage.setItem(K, JSON.stringify(d)); } catch (e) {} }
  function stelle(n, id) { return d[n].map(function (o) { return o.id; }).indexOf(id); }
  return {
    alle: function (n) { return JSON.parse(JSON.stringify(d[n])); },
    setze: function (n, o) { var i = stelle(n, o.id); o = JSON.parse(JSON.stringify(o)); if (i < 0) d[n].push(o); else d[n][i] = o; sichern(); },
    loesche: function (n, id) { var i = stelle(n, id); if (i >= 0) { d[n].splice(i, 1); sichern(); } },
    fotoSpeichern: function (b) { var id = zufall(); d.fotos[id] = b; sichern(); return id; },
    fotoLesen: function (id) { return d.fotos[id]; },
    fotoLoeschen: function (id) { delete d.fotos[id]; sichern(); },
    hash: function (t) { return t; }, zufall: zufall, heute: heute,
    jetzt: function () { return new Date().toISOString(); },
    rev: function () { return d.rev; }, revPlus: function () { d.rev++; sichern(); },
    hinweis: function () {},
    sperre: function (fn) { return fn(); }
  };
}
