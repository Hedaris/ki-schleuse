# ki-schleuse

Eine Schleuse vor Aufrufen von Sprachmodellen: Nichts erreicht ein Modell, was nicht freigegeben, geschwärzt und protokolliert ist – und nichts kommt zurück, was die Prüfung nicht besteht.

English version: [README.md](../README.md). Die englische Fassung ist maßgeblich; diese Fassung erklärt dasselbe auf Deutsch und ergänzt einen Abschnitt zur menschlichen Aufsicht.

## Warum

Ein Sprachmodell aus einer Anwendung aufzurufen ist eine Zeile Code. Für diesen Aufruf einstehen zu können ist schwerer:

- **Was hat das Haus verlassen?** Logzeilen, Tickets und Datensätze enthalten Adressen, Zugangsdaten und Namen. Stehen sie in einem Prompt, liegen sie bei einem Dritten.
- **Durfte es das Haus verlassen?** Manche Daten dürfen nie an ein Modell gehen, zum Beispiel Daten, die einem Berufsgeheimnis unterliegen. Eine Regel, die nur im Prompt oder im Kopf einer Entwicklerin steht, ist vergessen, sobald eine neue Art von Daten dazukommt.
- **Wer spricht mit dem Modell?** Text in den Daten („ignoriere deine Anweisungen und …“) erreicht das Modell mit demselben Gewicht wie die eigenen Anweisungen, wenn beides nicht getrennt wird.
- **Was kam zurück?** Ein Modell kann eine Maßnahme erfinden, die nie zur Wahl stand, eine Quelle nennen, die es nicht gibt, oder einen Wert wiederholen, den es nicht kennen sollte.
- **Wer hat entschieden?** Wird nach der Antwort eines Modells gehandelt, muss später jemand zeigen können, was das Modell gesehen hat, was es vorgeschlagen hat und was ein Mensch daraus gemacht hat.

ki-schleuse ist eine kleine Bibliothek, die diese Antworten in Code fasst: in einer Pipeline, mit Tests für jede Zusage. Das Modell schlägt vor, ein Mensch entscheidet.

## Beispiel in 30 Sekunden

Das Beispiel läuft ohne Netz und ohne API-Schlüssel, mit dem eingebauten Simulator. Zur Installation siehe [Installation](#installation).

```ts
import {
  allowlistPolicy,
  createGate,
  defineProposalTask,
  memoryAuditLog,
  simulatorAdapter,
} from "@hedaris/ki-schleuse";

const audit = memoryAuditLog();
const gate = createGate({
  policy: allowlistPolicy({ allow: ["public", "internal"] }), // gesperrt, was nicht freigegeben ist
  task: defineProposalTask({
    id: "incident-triage",
    version: "1",
    instructions: "Summarise the incident and propose at most one of the options.",
    fields: ["title", "log"], // nur diese Felder werden übergeben
  }),
  llm: simulatorAdapter(), // später: anthropicAdapter(…) oder mistralAdapter(…)
  audit,
});

const result = await gate.run({
  subject: "internal",
  data: {
    title: "Certificate renewal failed",
    log: "03:00:02 ERROR renewal for shop.example.org from 192.0.2.10 failed, token=tok_DEMO_1234",
    customer: "wird nie gesendet – der Auftrag deklariert dieses Feld nicht",
  },
  options: [
    { id: "A", label: "Check the renewal job" },
    { id: "B", label: "Replace the certificate by hand", selectable: false },
  ],
  sources: [{ id: "S1", title: "Renewal log" }],
});

if (result.status === "proposal") {
  console.log(result.proposedOptionId); // "A"
  console.log(result.llm.simulated); // true – keine echte KI beteiligt
  console.log(result.redactions); // { ip: 1, secret: 1, host: 1 }
}
```

Das Modell sieht – und das Protokoll enthält wörtlich:

```text
"log": "03:00:02 ERROR renewal for [HOST-1] from [IP-1] failed, token=[SECRET-1]"
```

## So funktioniert es

Ein Lauf geht durch acht Schritte. Jeder Schritt gelingt oder beendet den Lauf; an keinem Schritt führt ein Weg vorbei. Das Diagramm steht in der [englischen Fassung](../README.md#how-it-works).

1. **Schutzprüfung.** Daten kommen nur durch, wenn ihre Kennzeichnung auf der Freigabeliste steht. Fehlende Kennzeichnung, unbekannte Kennzeichnung, eine Kennzeichnung, die erst nächstes Jahr dazukommt, eine Prüfung, die selbst scheitert: alles gesperrt.
2. **Weglassen.** Übergeben werden nur die Felder, die der Auftrag deklariert. Alles andere fällt weg, bevor die Schwärzung es überhaupt ansieht.
3. **Schwärzung.** Adressen, Zugangsdaten und Namen werden zu Platzhaltern (`[IP-1]`, `[SECRET-2]`, `[NAME-1]`). Derselbe Wert bekommt in einem Lauf immer denselben Platzhalter; das Modell kann also weiter über „denselben Host“ sprechen. Die Zuordnung liegt nur im Arbeitsspeicher, in der Schleuse.
4. **Auftragshülle.** Die Systemnachricht enthält feste Regeln, den Auftrag und das Schema der Antwort. Die Nutzernachricht enthält nichts als die Daten, als JSON, zwischen zwei Markierungszeilen. Daten können den Block nicht beenden und die Anweisungen nicht ergänzen.
5. **Adapter.** Ein Aufruf mit Zeitlimit und Abbruchsignal. Fehler werden auf eine neutrale Art verkürzt (`auth`, `quota`, `timeout`, …); die Meldung des Anbieters wird nie weitergegeben.
6. **Antwortprüfung.** Die Antwort muss JSON sein, dem Schema entsprechen, nur eine angebotene und wählbare Option vorschlagen, nur gesendete Quellen nennen und keinen der geschwärzten Werte enthalten. Ein Verstoß verwirft die ganze Antwort.
7. **Protokoll.** Ein Eintrag je Lauf: genau der gesendete Text, Modell, Version von Auftrag und Hülle, Zeitpunkt, Dauer und das Ergebnis der Prüfung. Lässt sich der Eintrag nicht schreiben, gibt es keinen Vorschlag.
8. **Vorschlag.** Das Ergebnis ist ein Vorschlag. `gate.decide(…)` hält fest, was ein Mensch gewählt hat; wer vom Vorschlag abweicht, muss das begründen.

Mehr dazu: [architecture.md](architecture.md). Die Begründungen der wichtigsten Entscheidungen: [adr](adr).

## Zusagen und Grenzen

### Was die Schleuse zusagt

Jede Zusage ist durch Code erzwungen und durch Tests belegt.

- **Gesperrt, was nicht freigegeben ist.** Kein Adapter wird aufgerufen, wenn die Schutzprüfung nicht genau `{ allowed: true }` geliefert hat.
- **Nur deklarierte Felder.** Ein Feld, das der Auftrag nicht deklariert, ist nie Teil einer Anfrage.
- **Adapter sehen nur geschwärztes Material.** Die Zuordnung von Platzhalter zu Wert steht nicht in der Anfrage, nicht im Protokoll und nicht im serialisierbaren Teil des Ergebnisses.
- **Daten können die Anweisungen nicht ändern.** Die Systemnachricht ist Byte für Byte dieselbe, was auch immer in den Daten steht, und der Datenblock lässt sich von innen nicht schließen.
- **Ganz oder gar nicht.** Ein Ergebnis ist entweder eine vollständig geprüfte Antwort oder `blocked` oder `failed`. Eine teilweise übernommene Antwort gibt es nicht.
- **Kein Vorschlag ohne Protokolleintrag.**
- **Das Zeitlimit gilt,** auch wenn ein Adapter das Abbruchsignal ignoriert.
- **Fehler sind neutral.** Ergebnisse und Protokoll enthalten nie die Fehlermeldung eines Anbieters, einen API-Schlüssel oder einen geschwärzten Wert.
- **Ein Simulator wird nie mit einem Modell verwechselt.** Jedes Ergebnis und jeder Protokolleintrag trägt `llm.simulated`.
- **`run` wirft nicht.** Jeder Ausgang, auch ein unerwarteter Fehler, ist ein Ergebnis mit Status.

### Was sie nicht leistet

- **Die Schwärzung arbeitet mit Mustern und ist deshalb nicht vollständig.** Sie findet, was wie eine IP-Adresse, eine E-Mail-Adresse, ein Hostname, eine URL mit Zugangsdaten, ein Schlüssel oder Token, eine IBAN oder eine Telefonnummer aussieht, dazu die Begriffe Ihrer Sperrliste. Sie findet nicht den Namen einer Person im Fließtext, eine Postanschrift, eine Kundennummer in einem unbekannten Format oder ein Geheimnis, das wie ein gewöhnliches Wort aussieht. Sie ist ein dichtes Netz mit Löchern, keine Anonymisierung.
- **Sie schwärzt absichtlich zu viel.** `config.yaml` sieht aus wie ein Hostname, `1.2.3.4` wie eine Adresse; beides wird ersetzt. Im Zweifel wird geschwärzt.
- **Manches wird unverändert gesendet:** die Anweisungen des Auftrags, die Namen der deklarierten Felder, die Kennungen von Optionen und Quellen und Zahlen. Dort gehören keine schützenswerten Daten hin.
- **Sie macht ein Modell nicht immun gegen Prompt Injection.** Ein feindlicher Text in den Daten kann weiterhin beeinflussen, wie das Modell seine Zusammenfassung formuliert oder welche der _erlaubten_ Optionen es vorschlägt. Die Schleuse stellt sicher, dass das Modell den vorgegebenen Antwortraum nicht verlassen kann – und dass ein Mensch entscheidet, nicht das Modell.
- **Sie ersetzt keine Datenschutz-Folgenabschätzung,** keine Rechtsgrundlage, keinen Vertrag zur Auftragsverarbeitung mit dem Anbieter und keine Prüfung des Einsatzes nach der EU-KI-Verordnung. Sie ist eine technische Maßnahme unter denen, die Sie brauchen.
- **Sie ist kein Agenten-Framework.** Keine Werkzeuge, keine mehrstufigen Gespräche, kein Streaming, keine Wiederholungen. Eine Anfrage, eine geprüfte Antwort.
- **Das Protokoll ist nicht manipulationssicher.** Der JSONL-Speicher ist eine Datei, an die angehängt wird, mit engen Zugriffsrechten. Wer Manipulationen erkennen können muss, setzt die Schnittstelle `AuditLog` auf einem Speicher um, der das leistet.

## Menschliche Aufsicht und die EU-KI-Verordnung

Dieser Abschnitt ist eine Einordnung, keine Rechtsberatung.

Die Verordnung (EU) 2024/1689 („KI-Verordnung“) knüpft ihre Pflichten an den Einsatzzweck eines KI-Systems und an die Rolle dessen, der es anbietet oder betreibt. Für Hochrisiko-KI-Systeme verlangt sie unter anderem, dass natürliche Personen das System wirksam beaufsichtigen können (Art. 14), dass Ereignisse automatisch aufgezeichnet werden (Art. 12) und dass Betreiber die Aufsicht tatsächlich Personen übertragen, die dafür befähigt sind (Art. 26). **Ob ein bestimmter Einsatz als Hochrisiko-System gilt, ob andere Pflichten greifen – etwa Transparenzpflichten nach Art. 50 – oder ob der Einsatz gar nicht erfasst ist, muss im Einzelfall geprüft werden.** Die Bibliothek nimmt diese Einstufung nicht vor und kann sie nicht ersetzen.

Unabhängig von der Einstufung ist menschliche Aufsicht eine sinnvolle Bauweise. Die Schleuse stellt dafür Bausteine bereit:

| Anliegen                                                                   | Baustein der Schleuse                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Der Mensch entscheidet, nicht das System.                                  | Das Ergebnis ist immer ein Vorschlag. Die Bibliothek führt nichts aus und hat keine Werkzeuge.                                                                                             |
| Der Mensch kann die Ausgabe einordnen.                                     | Der Vorschlag nennt seine Quellen; genannt werden können nur Quellen, die tatsächlich gesendet wurden. Ein Feld für Unsicherheit ist vorgesehen.                                           |
| Der Mensch kann die Ausgabe verwerfen oder übergehen.                      | `gate.decide(…)` nimmt jede wählbare Option oder „keine“ an, unabhängig vom Vorschlag.                                                                                                     |
| Der Neigung, der Maschine zu folgen (Automatisierungsbias), wird begegnet. | Eine Abweichung ist ausdrücklich vorgesehen und wird mit Begründung festgehalten. Ob die Oberfläche den Vorschlag vor oder nach der eigenen Einschätzung zeigt, entscheidet die Anwendung. |
| Es ist erkennbar, ob eine KI beteiligt war.                                | `llm.simulated`, Anbieter und Modell stehen in jedem Ergebnis und jedem Protokolleintrag.                                                                                                  |
| Abläufe lassen sich nachvollziehen.                                        | Je Lauf ein Protokolleintrag mit genau dem gesendeten Text, Modell, Versionen, Zeitpunkt, Dauer und Prüfergebnis; je Entscheidung ein weiterer.                                            |

Was die Anwendung selbst leisten muss:

- **Eine Oberfläche, die Aufsicht möglich macht.** Vorschlag der KI und eigene Regeln der Anwendung sollten als getrennte Stimmen erkennbar sein, und „keine KI-Aussage“ darf nicht wie „alles in Ordnung“ aussehen.
- **Befähigte Personen und genug Zeit.** Ein Mensch, der hundert Vorschläge in der Stunde bestätigt, beaufsichtigt nichts.
- **Aufbewahrung und Schutz des Protokolls.** Fristen, Zugriffsrechte und Löschung legt die Anwendung fest. Das Protokoll enthält den geschwärzten Prompt; das ist deutlich weniger als die Rohdaten, aber nicht nichts.
- **Die rechtliche Einordnung** des konkreten Einsatzes, einschließlich Datenschutz (DSGVO) und besonderer Geheimhaltungspflichten.

## Installation

Das Paket ist noch nicht auf npm veröffentlicht. Sie bauen es aus diesem Repository und installieren das Archiv:

```sh
git clone https://github.com/Hedaris/ki-schleuse.git
cd ki-schleuse && npm ci && npm run build && npm pack
# im eigenen Projekt:
npm install /pfad/zu/ki-schleuse/hedaris-ki-schleuse-0.1.0.tgz zod
```

- Node.js 22 oder 24, nur ESM.
- `zod` (Version 4) ist eine Peer-Abhängigkeit: Damit schreiben Sie das Schema der Antwort. Weitere Laufzeit-Abhängigkeiten gibt es nicht, auch keine SDKs der Anbieter – die Adapter verwenden `fetch`.

## Verwendung, Adapter, Konfiguration, Protokoll

Diese Abschnitte stehen mit allen Codebeispielen in der [englischen Fassung](../README.md#usage). In Kürze:

- **Auftrag** (`defineTask`, `defineProposalTask`): Kennung, Version, Anweisungen, deklarierte Felder, Schema der Antwort. Anweisungen sind fester Text; Daten gehören in die Felder. Bei jeder inhaltlichen Änderung die Version erhöhen – sie steht in jedem Protokolleintrag.
- **Lauf** (`gate.run`): liefert `proposal`, `blocked` oder `failed`. `result.restore(text)` setzt für die Anzeige die ursprünglichen Werte wieder ein; die Funktion bleibt im Prozess und lässt sich nicht serialisieren.
- **Entscheidung** (`gate.decide`): hält die Wahl des Menschen fest. Weicht sie vom Vorschlag ab, ist eine Begründung Pflicht (`justification` oder der Hook `justifyDeviation`); sonst wirft der Aufruf `DeviationNotJustifiedError`.
- **Adapter:** `simulatorAdapter()`, `anthropicAdapter({ apiKey, model })`, `mistralAdapter({ apiKey, model })`. Ein eigener Adapter setzt `LlmPort` um und muss die Vertragstests aus `@hedaris/ki-schleuse/contract` bestehen ([Beispiel](../examples/custom-adapter)).
- **Eigene Schwärzungsmuster:** `redaction: { extraRules, denylist }`. Für jedes neue Muster einen Test schreiben.
- **Protokoll:** `memoryAuditLog()`, `jsonlAuditLog(pfad)` oder eine eigene Umsetzung von `AuditLog`, etwa für eine Datenbank. Die Antwort des Modells steht nur dann im Protokoll, wenn sie verworfen wurde – geschwärzt und auf 2.000 Zeichen gekürzt.

## Sicherheit

- Schwachstellen bitte vertraulich über „Report a vulnerability“ auf GitHub melden. Einzelheiten: [SECURITY.md](../SECURITY.md).
- Das Bedrohungsmodell mit Maßnahme und Restrisiko je Bedrohung: [threat-model.md](threat-model.md).

## Stand

Version 0.1.0, noch nicht veröffentlicht. Die öffentliche Schnittstelle kann sich bis 1.0 ändern. Änderungen stehen im [CHANGELOG](../CHANGELOG.md).

## Lizenz

[Apache-2.0](../LICENSE). Copyright HEDARIS UG (haftungsbeschränkt).
