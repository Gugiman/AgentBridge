# Alter Konfigurator (configuratorware) – Befund

Quelle: https://configw-stage2.lobo-home.de/identifier:182261 (Stage 2, mit Kundennummer aus dem Auftrag), Stand 2026-12-09.
Artikel 182261 „Glatte Tür CPL Weißlack 3.0 Designkante“. Nur gelesen, nichts gespeichert oder in den Warenkorb gelegt.

Rohdaten: `data/configuration_182261.json`, `data/options_182261.json`, `data/calculation_182261.json`.
Skripte: `scripts/fetch_options.py <item>` (lädt alles neu), `scripts/probe_price.py gruppe=option[,gruppe=option] …` (Preiswirkung messen).

## Frontend-API (configuratorware, Basis `/frontendapi`, Query `_language=de_DE&_channel=_default&_customernumber=…`)

| Aufruf | Zweck |
|---|---|
| `GET configuration/loadbyitemidentifier/{item}` | Startkonfiguration: `item`, `optionclassifications[]` mit `selectedoptions`, `customdata`, `visualizationData` (glTF je Komponente) |
| `POST options/list/{item}/{gruppe}` Body `{configuration}` | Optionen einer Gruppe, **schon nach Regeln gefiltert** auf die aktuelle Konfiguration |
| `POST configuration/switchoption` Body `{configuration, switchedOptions: {gruppe: {identifier, amount:1}}}` | Option wechseln, liefert neue Konfiguration + `check_results` |
| `POST calculation` Body = Konfiguration | `total` (Kundenpreis), `netTotal` (Listenpreis) |
| `POST configuration/validate`, `POST configurations`, `GET configurations/pdf/{code}` | Prüfen, speichern, PDF |

Die Regeln selbst (Ausschlüsse/Abhängigkeiten) liefert die API nicht aus, sie zeigen sich nur in der Filterung: `optionsCount` (alle) gegen `options/list` (erlaubt), z. B. Höhe 11→6, Breite 8→6, Standardglas 109→1, Wandstärke 65→33, Griffausführung 41→1.

## Aufbau: 3 Komponenten, 25 Gruppen (Reihenfolge = `sequenceNumber`)

UI-Schritte links: TÜRBLATT (Ausführung, Abmessung, Schloßbohrung, Mittellage, Kante, Bänder, Sonderausführung, Zubehör, Verglasung), ZARGE „+ hinzufügen“, TÜRGRIFF „+ hinzufügen“, ÜBERSICHT. Schritte sind gesperrt, bis der vorige mit „Weiter zu …“ bestätigt ist. Der UI-Schritt „Abmessung“ bündelt die Gruppen Höhe, Breite und Anschlag.

| # | Gruppe | Titel | Optionen (erlaubt im Start) |
|---|---|---|---|
| 1 | doorausfuehrung | Ausführung | Volles Türblatt; mit DIN LA, LA001–LA009, LA XL (Lichtausschnitte) |
| 2 | dooranschlag | Anschlag | DIN L / DIN R (Attribut `DIN`) |
| 3 | doorhoehe | Höhe | 1985, 2110, Sonderhöhe 1500–1859 / 1860–1984 / 1986–2109 / 2111–2235 mm |
| 4 | doorbreite | Breite | 610, 735, 860, 985, Sonderbreite 500–984 / 986–1109 mm |
| 5 | doorschlossbohrung | Schloßbohrung | mit / ohne Schlüssellochbohrung |
| 6 | doormittellage | Mittellage | Röhrenspan / Vollspan |
| 7 | doorkante | Kante | Designkante |
| 8 | doorbaender | Bänder | V0020/V0026 vernickelt/mattschwarz |
| 9 | doorsonderausfuehrung | Sonderausführung | Mehrfachauswahl; im Start nur „keine“ (19 gesamt) |
| 10 | doorzubehoer | Zubehör | BB/PZ/WC-Schloss nickelsilber, mit Flüsterfalle, mattschwarz |
| 11 | doorstandardglas | Standardglas | im Start nur „kein Standardglas“ (109 gesamt, hängt am Lichtausschnitt) |
| 12 | frame | Zarge | `empty_frame` (keine) oder 5 Zargen 60/70 mm, XL, Eco |
| 13–20 | framekante, frameanschlag, framehoehe, framebreite, framewandstaerke, framebaender, framesonderausfuehrung (multi), framezubehoer | Zarge | Anschlag/Höhe/Breite folgen dem Türblatt (nur 1 Option erlaubt); Wandstärke 80–330 mm |
| 21 | knob | Türgriff | `empty_knob` (keiner) oder Standarddrücker |
| 22–25 | knoboberflaeche, knobmodelllinie, knobgriffart, knobgriffausfuehrung | Drücker | Oberfläche, Rosette/Langschild/Easylock, Griffmodell (Baltrum … Gavi), BB/PZ/WC |

Alle Gruppen `is_mandatory=true`; Zarge und Griff werden über die Leer-Option `empty_frame`/`empty_knob` abgewählt.

## Sondermaße

Im UI ist „Sonderhöhe“/„Sonderbreite“ ein Oberpunkt; darunter die Bereichs-Optionen und ein mm-Eingabefeld (Platzhalter z. B. „1500 - 1859“, rot bei ungültig). Der Wert steht nicht in der Option (`hasTextinput=false`), sondern in
`customdata.doorhoehe|doorbreite|framehoehe|framebreite|framewandstaerke = { selectedoption: {identifier, title}, value: <mm> }`.
Die Zargenmaße leitet das Frontend aus dem Türblatt ab. Sondermaße haben `articleType=0` und Lieferzeit 6 statt 1.

## Preislogik (gemessen über `calculation`)

Option-Attribut `priceType` steuert, wie `price` wirkt:

- `prePercent`: Betrag, gehört zur Prozentbasis (Lichtausschnitt, 2110 mm, Vollspan, Wandstärke, Griff-Modelllinie/Griffart)
- `inPercent`: `price` ist **Prozent** auf die Basis (Sonderhöhe 30–60 %, Sonderbreite 40 %), mehrere werden addiert
- `postPercent`: Betrag nach den Prozenten (Bänder, Schlösser, Schließbleche, verstärkte Bandtaschen)
- ohne `priceType`: Komponentenpreis (Zarge, Drücker), nicht in der Prozentbasis

Listenpreis je Komponente = (Grundpreis + Σ prePercent) × (1 + Σ inPercent/100) + Σ postPercent

Belege (Listenpreis, Grundpreis Türblatt 140,00):
- Sonderhöhe 50 % → 210,00; + Sonderbreite 40 % → 266,00 (= 140 × 1,9, additiv)
- 2110 mm + Sonderbreite → (140 + 22,47) × 1,4 = 227,458
- Sonderhöhe + Vollspan → (140 + 33,17) × 1,5 = 259,755
- Sonderhöhe + Bänder V0020 mattschwarz → 210 + 4,28
- Sonderhöhe + Zarge 60 mm → 210 + 133,75 (Zarge nicht in der Basis)

Kundenpreis (`total`, oben im UI) = Listenpreis × Kundenfaktor je Rabattgruppe (`discountGroup`): Türblatt `100-200-100-100` Faktor 0,551 (77,14 von 140); Drücker anderer Faktor (≈ 0,58). Zargen haben eigene Gruppen (`200-100-200-100`, `…-110` XL, `200-200-200-100` Eco). Schalter „LISTENPREIS“ zeigt `netTotal`. `promoPriceAllowed` (Sonderrabattfähig) an fast jeder Option.

## Weitere Option-Attribute

`articleType` (1 Standard, 0 Sonder), `defaultDeliveryTime` (Wochen?, 1/4/6), `promoPriceAllowed`, `modelDinL`/`modelDinR` (glTF-URLs auf Pimcore-S3), `key_part`, `texture`. Artikel-Attribute: `itemType=door`, `discountGroup`, `texture`, `deliveryTime=5`, `isPromotionalPrice`.

## UI-Funktionen

Kopf: Preis, Menge, „In den Warenkorb“, Speichern, PDF, Einstellungen, Zurücksetzen; oben Schalter LISTENPREIS und BERATERMODUS. 3D-Ansicht (glTF, `3dScene`) mit Drehen und Öffnen-Ansicht.

## Regeln (beobachtet über `options/list` nach `switchoption`)

Gemessen mit `scripts/probe_lists.py "gruppe=option,…" gruppe …`.

- **Zargenauswahl:** Die 5 Zargen sind Optionen der Gruppe `frame` am Tür-Artikel 182261 selbst (alle Weißlack 3.0 Designkante, wie die Tür). Es gibt im UI keinen Filter nach Farbe/Serie/Kante: die Zuordnung ist je Tür-Artikel gepflegt (vermutlich aus Pimcore importiert). Zarge ist Komponente desselben Artikels, kein eigener Artikel.
- Zarge → `framekante`: 60 mm → Designkante 60mm, 70 mm/Eco → Designkante 70mm (je 1 Option).
- Türblatt → Zarge: `frameanschlag`, `framehoehe`, `framebreite` folgen Anschlag/Höhe/Breite des Türblatts (je genau 1 erlaubt, z. B. DIN R/2110/610 → DIN R/2110 mm/610 mm).
- Zarge → `framewandstaerke`: Standard 12 Stufen 80–330 mm; Eco hat andere Stufen (265/280/300 mm) und doppelte Einträge.
- `framebaender` immer V3400; `framezubehoer` 7 Schließbleche.
- Türblatt-Ausführung → `doorstandardglas`: ohne Lichtausschnitt nur „kein Standardglas“, mit LA001 19 Gläser (ESG …).
- Türblatt-Zubehör (Schloss BB/PZ/WC) → `knobgriffausfuehrung`: genau die passende Ausführung (WC-Schloss → WC-Ausführung).
- Griff-Oberfläche → `knobmodelllinie`: Mattschwarz nur Rosetten rund / Easylock Rosetten rund.
- `switchoption` korrigiert abhängige Auswahl nicht selbst (`check_results` leer, Auswahl bleibt ungültig); das Frontend löst Konflikte (`resolveConflicts`/Auto-Resolve) und wählt die einzige erlaubte Option.
- Die Regeln liegen serverseitig in configuratorware (Option-Ausschlüsse/Abhängigkeiten), nicht im UI-Code. UI-eigen sind nur: Schritt-Sperre, Bündelung Höhe/Breite/Anschlag zu „Abmessung“, Sondermaß-Eingabe mit Bereichsprüfung, Ableitung der Zargenmaße für `customdata`.

## Runde 2: Kundenpreis, Rabatt und Stichproben

**Rabatt auf alles:** `total = netTotal × Faktor` gilt für die ganze Konfiguration, also auch für postPercent-Aufpreise und Zarge.
- Faktor 0,551 bei den Rabattgruppen `100-200-100-100` (Tür), `200-100-200-100` (Zarge 60/70) und `200-200-200-100` (Eco).
- Faktor 0,58 bei Zarge XL `200-100-200-110` und beim Drücker.

| Fall (182261) | Liste | Kunde | Rechnung |
|---|---|---|---|
| Sonderhöhe + Bänder V0020 mattschwarz | 214,28 | 118,07 | 214,28 × 0,551 |
| Sonderhöhe + Zarge 60 mm | 343,75 | 189,41 | (210 + 133,75) × 0,551 |
| Zarge 60 mm XL | 318,69 | 180,78 | 140 × 0,551 + 178,69 × 0,58 |
| 2110 mm + Sonderbreite | 227,458 | 125,33 | 227,458 × 0,551 |
| LA001 + Sonderhöhe | 412,23 | 227,14 | (140 + 134,82) × 1,5 × 0,551 |
| Standarddrücker (13 + Baltrum 13,91) | 166,91 | 92,75 | 77,14 + 26,91 × 0,58 |

`positions[].price` der Calculation passt zu keiner dieser Summen und wird hier nicht verwendet.

**Kante:** Die Kante am Türblatt ist eine eigene Gruppe am Artikel. Bei 182261 und 182697 gibt es nur die Designkante; bei 185599 sind drei Protect-Kanten wählbar. Türkante und Zarge sind unabhängig voneinander: Ein Wechsel der Kante ändert die Zargenliste nicht, und ein Wechsel der Zarge ändert die Kantenliste nicht. Gekoppelt sind nur Zarge und `framekante`.

**Stichproben auf Stage 2** (Rohdaten `data/*_{id}.json`):

| ID | Titel UI | Grundpreis / Liste Start / Kunde Start | Zargen (`frame`) | Griff (`knob`) |
|---|---|---|---|---|
| 182261 | Glatte Tür CPL Weißlack 3.0 Designkante | 140 / 140 / 77,14 | 5 (Weißlack 3.0 DK 60/70, XL, Eco) | Standarddrücker |
| 182697 | Glatte Tür CPL Klassik Ahorn | 153,48 / 153,48 / 84,57 | 2 (DK 60/80 Klassik Ahorn) | Standarddrücker |
| 185599 | Glatte Tür Weißlack 3.0 (Protect-Kante, stumpf) | 203 / 238 / 138,04 | 2 (Weißlack 3.0 DK 60/70) | Standarddrücker |
| 185000 | Ganzglastür Float klar 8 mm ESG | 99 / 99 / 57,42 | 7 (Weißlack 1.0/3.0, Eco, Rundkante/DK) | Schlosskasten und GGT-Türgriff (Gruppe `knobschlosskasten`) |
| 184148 | Glatte Tür CPL Anthrazitgrau (Ausführung SK1 (S32) KK II) | 330 / 330 / 181,83 | 2 (DK CPL Anthrazitgrau) | Schutzbeschlag |

Bei 185599 liegt der Startpreis mit 238 über dem Grundpreis von 203, weil die Vorauswahl Aufpreise enthält (Magnetschloss usw.).

## Runde 3: Funktionstür 184148 und Faktor 1,07

184148 „Glatte Tür CPL Anthrazitgrau“ ist eine Funktionstür:
- Ausführungen SK1–SK3 × KK II/III, Aufpreis 0–353 € (prePercent).
- 2 Zargen mit gleichem Titel, „Zarge Designkante CPL Anthrazitgrau“, IDs 183033 und 183037. Beide kosten 135 und haben die Rabattgruppe `200-300-130`. Ob ZASTD oder ZAFUN, verrät das UI nicht.
- Zargenkante DK 80 kostet +38,37 (prePercent).
- Sonderausführungen (Spion, Gleitschienenschließer, 28–417 €) sind ebenfalls prePercent. Sie gehen also in die Prozentbasis ein.
- Griff: nur Schutzbeschlag (107).

Vergleich mit CEE (laut toolchain):
- Die Aufpreise auf Stage 2 sind CEE × 1,07, z. B. LA001 134,82 = 126 × 1,07.
- Der Grundpreis 182261 ist 140, also CEE 135 × 1,037. Der Dump hat 144,45 = 135 × 1,07.

## Nicht geprüft

Beratermodus, Warenkorb-Übergabe, PDF, die Regeln im Einzelnen (nur ihre Wirkung), andere Artikel als 182261.

## Runde 4: Rabattstufen

- Ohne `_customernumber` ist `total = netTotal`. Eine ungültige Kundennummer führt zu HTTP 500.
- Im UI kommen nur die Faktoren 0,58 und 0,551 vor, und 0,551 = 0,58 × 0,95. Vermutlich gibt es also 42 % Grundrabatt und für bestimmte Rabattgruppen zusätzlich 5 %. Das ist nicht belegt.
- Der Faktor 0,551 gilt für die Rabattgruppen 100-200-100-100, 100-400-100, 120-100-400-130, 200-100-200-100 und 200-200-200-100.
- Der Faktor 0,58 gilt für 110-200-100, 130-100, 200-100-200-110 und den Drücker.
- Funktionstür 184148: Die Ausführungen SK1–SK3 ändern die Zargenliste nicht (immer beide ZASTD, 60 und 80 mm DK).

## Runde 5: Zarge bei Sondermaß

Die Zarge hat eigene Maßoptionen mit eigenem Aufpreis auf ihren eigenen Grundpreis (182261 mit Zarge 60 mm, 133,75):

| Maß | Tür | Zarge | Liste gesamt (Beleg) |
|---|---|---|---|
| 2110 mm | prePercent 22,47 | prePercent 20,33 | 162,47 + 154,08 = 316,55 |
| Sonderhöhe 1500–1859 | 50 % | 50 % | 210 + 200,625 = 410,625 |
| Sonderhöhe 1860–1984 | 30 % | 30 % | – |
| Sonderhöhe 1986–2109 | **50 %** | **30 %** | 210 + 173,875 = 383,875 |
| Sonderhöhe 2111–2235 | 60 % | 60 % | 224 + 214 = 438 |
| Sonderbreite 500–984 | **40 %** | **30 %** | 196 + 173,875 = 369,875 |
| Sonderhöhe 1500–1859 + Sonderbreite 500–984 | 90 % | 80 % | 266 + 240,75 = 506,75 |

Die Regeln koppeln den Sondermaß-Bereich der Zarge nur lose an den der Tür. Bei Tür-Sonderhöhe 1500–1859 erlaubt `options/list` alle 6 Zargenhöhen, bei 2111–2235 die Höhen 1985 und 2111–2235. Den passenden Bereich setzt das Frontend, ebenso das Maß in `customdata.framehoehe`. `switchoption` korrigiert die Zarge nicht. Zum Nachmessen muss man `framehoehe` und `framebreite` deshalb selbst setzen, z. B. `probe_price.py frame=181854,doorhoehe=182294,framehoehe=181870`.

Korrektur zu Runde 1 und 2: Der Fall „Sonderhöhe + Zarge 60 mm = 343,75“ hatte die Zargenhöhe noch auf 1985. Richtig ist mit Zargen-Sonderhöhe 410,625 (Kunde 226,25).
