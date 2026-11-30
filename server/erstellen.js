'use strict';
// Dateien aus dem Chat erzeugen (Word, PDF, PowerPoint, Excel): Erkennen, wann die Person eine Datei will, Hinweis an die
// KI mit dem einfachen Blockformat und die Aufforderung zum zweiten Versuch, wenn die Datei nicht entstanden ist.

const FORMATE = '(?:pdf|word(?:-?datei|-?dokument)?|docx|powerpoint|pptx|präsentation|praesentation|excel(?:-?datei|-?tabelle)?|xlsx|folien)';
const VERBEN = '(?:erstell|mach|gib|schreib|speicher|exportier|konvertier|umwandel|wandel|generier|bau|leg|brauch|will|möchte|hätte|bitte|druck)';
const RE_VERB = new RegExp(`\\b${VERBEN}\\w*\\b[^.?!\\n]{0,80}\\b${FORMATE}(?![\\wäöüß])`, 'i');
const RE_ALS = new RegExp(`\\b(?:als|in|zu|zum|im|ein|eine|einen)\\s+(?:eine?n?\\s+)?${FORMATE}(?![\\wäöüß])`, 'i');

// Will die Person eine Datei (Word, PDF, PowerPoint, Excel)? Eine Heuristik für den Hinweis an die KI.
function dateiWunsch(text) {
  const t = String(text || '');
  return RE_VERB.test(t) || RE_ALS.test(t);
}

// Behauptet die Antwort, Dateien nicht erstellen zu können (oder schickt die Person zum Kopieren in Word)?
const VERWEIGERT = [
  /\b(?:kann|kannst|können|könnte)\b[^.\n]{0,70}\b(?:nicht|keine?n?)\b[^.\n]{0,70}\b(?:erstell|generier|speicher|anleg|erzeug|bereitstell|exportier)/i,
  /\bkeine?\s+(?:datei|dateien|pdf|word|docx|dokument|dokumente)\b[^.\n]{0,40}\b(?:erstell|erzeug|speicher|anleg|generier)/i,
  /\b(?:kopier|copy|füge|einfüg)\w*\b[^.\n]{0,60}\b(?:in\s+(?:ein|eine|dein|deine)?\s*(?:word|textverarbeitung|dokument)|ins\s+word)/i,
  /\bals\s+(?:reinen\s+)?text\b[^.\n]{0,60}\b(?:kopier|speicher|einfüg|übernehm)/i,
];
function verweigertDatei(text) {
  const t = String(text || '');
  return VERWEIGERT.some((re) => re.test(t));
}

// Behauptet die Antwort, die Datei erstellt zu haben, ohne dass ein Block dabei ist? (Dann gibt es sie nicht.)
const BEHAUPTET = [
  /\b(?:habe|hab|haben)\b[^.\n]{0,70}\b(?:erstellt|angelegt|gespeichert|exportiert|erzeugt|generiert)\b/i,
  /\b(?:ist|liegt|findest du|findest)\b[^.\n]{0,50}\b(?:abgabe\/|im ordner|unter\s+`?abgabe)/i,
  /\b(?:hier ist|hier kommt)\b[^.\n]{0,40}\b(?:deine?|die|das)\s+(?:pdf|word|docx|powerpoint|präsentation|excel|datei|dokument)/i,
];
function behauptetDatei(text) {
  const t = String(text || '');
  return BEHAUPTET.some((re) => re.test(t));
}

// Beispiel für den Block; steht in den Regeln und in jedem Hinweis an die KI.
const BLOCK_BEISPIEL = '```erstellen datei="abgabe/Bericht.pdf"\n# Titel\n\nInhalt als Markdown …\n```';

// Hinweis bei jeder Nachricht, in der die Person eine Datei will (direkt bei der Nachricht, damit er nicht in den langen Regeln untergeht).
function hinweisText() {
  return `<datei-erstellen>Die Person will eine Datei (Word, PDF, PowerPoint oder Excel). Das kannst du: Hänge am Ende deiner Antwort einen Block an, Mango erzeugt die Datei daraus und zeigt sie im Chat. Die Endung in \`datei\` bestimmt das Format (.docx, .pdf, .pptx, .xlsx), der Inhalt steht als Markdown im Block:\n${BLOCK_BEISPIEL}\nSchreib nie, dass du keine Dateien erstellen kannst, und gib den Inhalt nicht zusätzlich im Chat wieder. Im Chat steht nur ein Satz, was du erstellt hast.</datei-erstellen>`;
}

// Aufforderung zum zweiten Versuch. `grund`: warum die Datei nicht entstanden ist (leer, wenn nur ein Block fehlte).
function nachholenPrompt({ grund = '' } = {}) {
  return `Die Datei wurde nicht erstellt.${grund ? ` Grund: ${grund}` : ''} Mango kann Word-, PDF-, PowerPoint- und Excel-Dateien erstellen, du brauchst dafür kein Terminal. Gib deine Antwort noch einmal aus und hänge am Ende genau einen Block an, mit dem vollständigen Inhalt als Markdown (kein JSON nötig):\n${BLOCK_BEISPIEL}\nDie Endung bestimmt das Format (.docx, .pdf, .pptx, .xlsx). Mehrere Dateien: je Datei ein Block. Schreib nicht, dass du keine Dateien erstellen kannst, und wiederhole den Inhalt nicht im Chat. Im Chat steht nur ein Satz, was du erstellt hast.`;
}

// Meldung unter der Antwort, wenn auch der zweite Versuch scheitert.
function fehlerHinweis(grund) {
  return `Die Datei konnte nicht erstellt werden${grund ? `: ${grund}` : ''}. Schreib „versuch es noch einmal“ oder nenne das Format (Word, PDF, PowerPoint oder Excel).`;
}

module.exports = { dateiWunsch, verweigertDatei, behauptetDatei, hinweisText, nachholenPrompt, fehlerHinweis, BLOCK_BEISPIEL };
