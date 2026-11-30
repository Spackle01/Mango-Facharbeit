Word-, PDF-, PowerPoint- und Excel-Dateien lassen sich im Chat zuverlässiger erstellen.

## Behoben

- **„Die KI kann keine Datei erstellen“:** Mango erzeugt Dateien aus einem Block am Ende der Antwort. Der Block verlangte bisher gültiges JSON mit dem ganzen Text darin, und KI-Modelle bauen das bei langen Texten oft falsch. Dann passierte einfach nichts. Jetzt genügt der Dateiname in der Kopfzeile und darunter der Inhalt als Text. Das alte Format wird weiter gelesen, auch mit Zeilenumbrüchen und Anführungszeichen im Text.
- **Hinweis direkt bei deiner Nachricht:** Sagst du „mach mir eine PDF“ oder „erstelle ein Word-Dokument“, bekommt die KI das Format direkt mit deiner Nachricht, statt es in den langen Regeln zu suchen. Sie soll nie behaupten, sie könne das nicht.
- **Zweiter Versuch:** Entsteht die Datei nicht (Block unleserlich, Fehler beim Erzeugen, oder die KI sagt „habe ich erstellt“, ohne etwas zu schicken), fordert Mango die Datei einmal erneut an. Scheitert auch das, steht unter der Antwort „Die Datei konnte nicht erstellt werden“ mit dem Grund. Du siehst also, was los ist, und kannst „versuch es noch einmal“ schreiben.
- **Weniger Fehler bei Namen und Ort:** Nennt die KI nur einen Dateinamen oder einen anderen Ordner, kommt die Datei nach `abgabe/`. `.doc`, `.ppt` und `.xls` werden zu `.docx`, `.pptx` und `.xlsx`. Gibt es den Namen schon, entsteht eine neue Fassung mit `_v2`. Word-Dateien ersetzt Mango nie, deine Originale bleiben unberührt.

## Gut zu wissen

- Das habe ich nur mit nachgebauten Gegenstellen getestet, nicht mit allen echten Modellen. Kleine Modelle können trotzdem danebenliegen. Dann hilft die Meldung unter der Antwort, ein größeres Modell oder ein zweiter Versuch.
- Zeigt sich ein Problem, steht der Fehler unter der Antwort.

## Download

- **Windows:** `Mango-Facharbeit-Setup-0.3.12-beta.exe` (Windows 10/11, 64 Bit)
- **Mac, Apple-Chip (M1 bis M4):** `Mango-Facharbeit-0.3.12-beta-Mac-arm64.dmg`
- **Mac, Intel:** `Mango-Facharbeit-0.3.12-beta-Mac-x64.dmg`
- Zu jeder Datei gehört eine `.sha256`-Datei mit der Prüfsumme.

## Voraussetzung

Mindestens ein KI-Zugang:

- **DeepSeek (Windows und Mac):** API-Schlüssel von [platform.deepseek.com](https://platform.deepseek.com/api_keys), Guthaben aufladen
- **Claude Code CLI (nur Windows)** ([Anleitung](https://code.claude.com/docs/en/setup)): in der PowerShell `irm https://claude.ai/install.ps1 | iex`, danach `claude auth login`
- **Antigravity CLI (agy) (nur Windows)** ([Anleitung](https://antigravity.google/docs/getting-started?tab=cli)): in der PowerShell `irm https://antigravity.google/cli/install.ps1 | iex`, danach einmal `agy` starten und anmelden

## Installieren

**Windows:** Setup herunterladen und doppelklicken. Es ersetzt die vorherige Beta, Projekte und Einstellungen bleiben erhalten. Bei der SmartScreen-Warnung: **Weitere Informationen → Trotzdem ausführen**.

**Mac:**
1. `.dmg` öffnen und **Mango Facharbeit** in den Ordner **Programme** ziehen.
2. Beim ersten Öffnen meldet macOS, dass die App nicht überprüft werden kann (sie ist nicht von Apple signiert). Öffne **Systemeinstellungen → Datenschutz & Sicherheit**, scrolle nach unten und klicke bei Mango Facharbeit auf **Trotzdem öffnen**.
3. Alternativ im Terminal: `xattr -dr com.apple.quarantine "/Applications/Mango Facharbeit.app"`, danach normal öffnen.

## Bekannte Einschränkungen der Beta

- Windows-Installer und Mac-App sind nicht signiert (Hinweise von SmartScreen bzw. Gatekeeper).
- Die Mac-Version habe ich nicht auf einem echten Mac ausprobiert, nur automatisch bauen und starten lassen. Meld dich, wenn etwas nicht klappt.
- DeepSeek wurde mit einer nachgebauten Gegenstelle getestet, nicht mit einem echten Schlüssel. Zeigt sich ein Problem, steht der Fehler unter der Antwort.
- Das Update per Knopf funktioniert nur unter Windows. Auf dem Mac zeigt der Knopf einen Link zur neuen Version.
- Die nachgezeichnete Folienansicht kommt dem Original sehr nahe, ist aber nicht identisch. Die Originalansicht über PowerPoint, Word oder LibreOffice gibt es auf dem Mac nur mit LibreOffice.
