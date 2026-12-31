export const MAX_SPEECH_SEGMENT_CHARS = 140;

export type SpeechSegmentKind =
  | "heading"
  | "paragraph"
  | "sentence"
  | "list-item"
  | "quote"
  | "code";

export type SpeechSegment = {
  id: string;
  sourceText: string;
  spokenText: string;
  kind: SpeechSegmentKind;
  pauseAfterMs: number;
  sourceStart: number;
  sourceEnd: number;
};

export type SpeechLanguage = "en" | "pt-BR";

export type SpeechPlannerOptions = {
  skipCodeBlocks?: boolean;
  language?: SpeechLanguage;
};

export function replayPlanFromSegment(
  speechPlan: SpeechSegment[],
  segmentId: string | null,
): SpeechSegment[] {
  if (!segmentId) return speechPlan;
  const index = speechPlan.findIndex((segment) => segment.id === segmentId);
  return index >= 0 ? speechPlan.slice(index) : speechPlan;
}

type SourceLine = {
  text: string;
  start: number;
  end: number;
};

type MappedText = {
  text: string;
  sourcePositions: number[];
};

type SpeechBlock = {
  kind: Exclude<SpeechSegmentKind, "sentence">;
  lines: SourceLine[];
  stripPrefix?: RegExp;
};

const FINAL_PAUSE_MS: Record<SpeechBlock["kind"], number> = {
  heading: 550,
  paragraph: 420,
  "list-item": 220,
  quote: 420,
  code: 420,
};

const SPOKEN_SHORTHAND: Record<string, string> = {
  afaik: "A F A I K",
  asap: "A S A P",
  brb: "B R B",
  btw: "B T W",
  fyi: "F Y I",
  idk: "I D K",
  iirc: "I I R C",
  imo: "I M O",
  irl: "I R L",
  lol: "L O L",
  omg: "O M G",
  tbh: "T B H",
};

const PROSE_INITIALISMS: Record<string, string> = {
  AI: "A I",
  API: "A P I",
  CPU: "C P U",
  GPU: "G P U",
  HTML: "H T M L",
  HTTP: "H T T P",
  HTTPS: "H T T P S",
  JSON: "J son",
  PDF: "P D F",
  TTS: "T T S",
  UI: "U I",
  URL: "U R L",
  US: "U S",
};

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MONTH_NAMES_PT_BR = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

function sourceLines(input: string): SourceLine[] {
  const lines: SourceLine[] = [];
  const pattern = /[^\r\n]*(?:\r\n|\n|\r|$)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match[0] === "") break;
    const newlineLength = match[0].endsWith("\r\n")
      ? 2
      : /[\r\n]$/.test(match[0])
        ? 1
        : 0;
    const text = newlineLength > 0 ? match[0].slice(0, -newlineLength) : match[0];
    lines.push({ text, start: match.index, end: match.index + text.length });
  }

  return lines;
}

function isHeading(line: SourceLine): boolean {
  return /^\s{0,3}#{1,6}\s+/.test(line.text);
}

function isListItem(line: SourceLine): boolean {
  return /^\s*(?:[-*+]|\d+[.)])\s+/.test(line.text);
}

function isQuote(line: SourceLine): boolean {
  return /^\s*>\s?/.test(line.text);
}

function isFence(line: SourceLine): boolean {
  return /^\s*```/.test(line.text);
}

function isLikelyPlainHeading(lines: SourceLine[], index: number): boolean {
  const line = lines[index];
  const text = line?.text.trim() ?? "";
  if (!text || text.length > 72 || /[.!?;:,]$/.test(text)) return false;

  const words = text.split(/\s+/);
  if (words.length > 9 || !/^\p{Lu}/u.test(text)) return false;
  if (index > 0 && lines[index - 1].text.trim()) return false;

  let nextIndex = index + 1;
  while (nextIndex < lines.length && !lines[nextIndex].text.trim()) nextIndex += 1;
  const nextText = lines[nextIndex]?.text.trim() ?? "";
  return (
    nextText.length >= Math.max(32, text.length + 12)
    && /^\p{Lu}/u.test(nextText)
    && /[.!?]["')\]]?$/.test(nextText)
  );
}

function beginsSpecialBlock(lines: SourceLine[], index: number): boolean {
  const line = lines[index];
  return (
    isHeading(line)
    || isLikelyPlainHeading(lines, index)
    || isListItem(line)
    || isQuote(line)
    || isFence(line)
  );
}

function parseBlocks(input: string): SpeechBlock[] {
  const lines = sourceLines(input);
  const blocks: SpeechBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.text.trim()) {
      index += 1;
      continue;
    }

    if (isFence(line)) {
      const codeLines = [line];
      index += 1;
      while (index < lines.length) {
        codeLines.push(lines[index]);
        const closing = isFence(lines[index]);
        index += 1;
        if (closing) break;
      }
      blocks.push({ kind: "code", lines: codeLines });
      continue;
    }

    if (isHeading(line) || isLikelyPlainHeading(lines, index)) {
      blocks.push({
        kind: "heading",
        lines: [line],
        stripPrefix: isHeading(line) ? /^\s{0,3}#{1,6}\s+/ : undefined,
      });
      index += 1;
      continue;
    }

    if (isListItem(line)) {
      blocks.push({
        kind: "list-item",
        lines: [line],
        stripPrefix: /^\s*(?:[-*+]|\d+[.)])\s+/,
      });
      index += 1;
      continue;
    }

    if (isQuote(line)) {
      const quoteLines = [];
      while (index < lines.length && isQuote(lines[index])) {
        quoteLines.push(lines[index]);
        index += 1;
      }
      blocks.push({ kind: "quote", lines: quoteLines, stripPrefix: /^\s*>\s?/ });
      continue;
    }

    const paragraphLines = [line];
    index += 1;
    while (
      index < lines.length
      && lines[index].text.trim()
      && !beginsSpecialBlock(lines, index)
    ) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push({ kind: "paragraph", lines: paragraphLines });
  }

  return blocks;
}

function appendMappedText(
  mapped: MappedText,
  value: string,
  sourceStart: number,
): void {
  let pendingSpacePosition: number | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const sourcePosition = sourceStart + index;
    if (/\s/.test(character)) {
      if (mapped.text.length > 0) pendingSpacePosition = sourcePosition;
      continue;
    }
    if (pendingSpacePosition !== null && !mapped.text.endsWith(" ")) {
      mapped.text += " ";
      mapped.sourcePositions.push(pendingSpacePosition);
    }
    pendingSpacePosition = null;
    mapped.text += character;
    mapped.sourcePositions.push(sourcePosition);
  }
}

function mapBlock(block: SpeechBlock): MappedText {
  const mapped: MappedText = { text: "", sourcePositions: [] };
  for (const line of block.lines) {
    let content = line.text;
    let contentStart = line.start;
    if (block.stripPrefix) {
      const prefix = content.match(block.stripPrefix)?.[0] ?? "";
      content = content.slice(prefix.length);
      contentStart += prefix.length;
    }

    const leadingWhitespace = content.match(/^\s*/)?.[0].length ?? 0;
    content = content.trim();
    contentStart += leadingWhitespace;
    if (!content) continue;

    if (mapped.text.length > 0 && !mapped.text.endsWith(" ")) {
      mapped.text += " ";
      mapped.sourcePositions.push(Math.max(line.start - 1, 0));
    }
    appendMappedText(mapped, content, contentStart);
  }
  return mapped;
}

function trimRange(text: string, start: number, end: number): [number, number] | null {
  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  return start < end ? [start, end] : null;
}

function sentenceRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = 0;
  let index = 0;

  while (index < text.length) {
    if (/[.!?]/.test(text[index])) {
      let end = index + 1;
      while (end < text.length && /[.!?]/.test(text[end])) end += 1;
      while (end < text.length && /["')\]]/.test(text[end])) end += 1;
      if (end === text.length || /\s/.test(text[end])) {
        const range = trimRange(text, start, end);
        if (range) ranges.push(range);
        start = end;
      }
      index = end;
      continue;
    }
    index += 1;
  }

  const finalRange = trimRange(text, start, text.length);
  if (finalRange) ranges.push(finalRange);
  return ranges;
}

function findSafeCut(text: string, start: number, maximumEnd: number): number {
  const minimumEnd = Math.min(start + 40, maximumEnd);
  for (let index = maximumEnd; index >= minimumEnd; index -= 1) {
    if (/[,;:—]/.test(text[index - 1])) return index;
  }
  for (let index = maximumEnd; index >= minimumEnd; index -= 1) {
    if (/\s/.test(text[index - 1])) return index - 1;
  }
  return maximumEnd;
}

function boundRange(
  text: string,
  start: number,
  end: number,
  maximumLength: number,
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let cursor = start;
  while (end - cursor > maximumLength) {
    const cut = findSafeCut(text, cursor, cursor + maximumLength);
    const range = trimRange(text, cursor, cut);
    if (range) ranges.push(range);
    cursor = cut;
    while (cursor < end && /\s/.test(text[cursor])) cursor += 1;
  }
  const remainder = trimRange(text, cursor, end);
  if (remainder) ranges.push(remainder);
  return ranges;
}

function speakDecimal(value: string, language: SpeechLanguage = "en"): string {
  if (language === "pt-BR") {
    const normalized = value.includes(",") && !value.includes(".")
      ? value.replace(/\./g, "")
      : value.replace(/,/g, "");
    const [whole, fraction] = normalized.split(/[.,]/);
    return fraction === undefined ? whole : `${whole} vírgula ${fraction.split("").join(" ")}`;
  }
  const [whole, fraction] = value.replace(/,/g, "").split(".");
  return fraction === undefined ? whole : `${whole} point ${fraction.split("").join(" ")}`;
}

function speakCurrency(dollars: string, cents?: string, language: SpeechLanguage = "en"): string {
  const amount = dollars.replace(/,/g, "");
  if (language === "pt-BR") {
    const dollarUnit = amount === "1" ? "dólar" : "dólares";
    if (!cents || Number(cents) === 0) return `${amount} ${dollarUnit}`;
    const normalizedCents = cents.padEnd(2, "0").slice(0, 2);
    const centUnit = normalizedCents === "01" ? "centavo" : "centavos";
    return `${amount} ${dollarUnit} e ${Number(normalizedCents)} ${centUnit}`;
  }
  const dollarUnit = amount === "1" ? "dollar" : "dollars";
  if (!cents || Number(cents) === 0) return `${amount} ${dollarUnit}`;
  const normalizedCents = cents.padEnd(2, "0").slice(0, 2);
  const centUnit = normalizedCents === "01" ? "cent" : "cents";
  return `${amount} ${dollarUnit} and ${Number(normalizedCents)} ${centUnit}`;
}

function speakBrlCurrency(reais: string, centavos?: string): string {
  const amount = reais.replace(/\./g, "");
  const realUnit = amount === "1" ? "real" : "reais";
  if (!centavos || Number(centavos) === 0) return `${amount} ${realUnit}`;
  const normalizedCentavos = centavos.padEnd(2, "0").slice(0, 2);
  const centUnit = normalizedCentavos === "01" ? "centavo" : "centavos";
  return `${amount} ${realUnit} e ${Number(normalizedCentavos)} ${centUnit}`;
}

function speakTime(
  match: string,
  hour: string,
  minutes: string,
  period: string,
  offset: number,
  source: string,
): string {
  const spokenMinutes = minutes.startsWith("0") ? `oh ${Number(minutes)}` : Number(minutes);
  const sentencePeriod = match.endsWith(".") && offset + match.length === source.length ? "." : "";
  return `${Number(hour)} ${spokenMinutes} ${period.toUpperCase()} M${sentencePeriod}`;
}

function speakUrl(value: string, language: SpeechLanguage = "en"): string {
  const dotWord = language === "pt-BR" ? " ponto " : " dot ";
  const slashWord = language === "pt-BR" ? " barra " : " slash ";
  return value
    .replace(/^https?:\/\/(?:www\.)?/i, "")
    .replace(/[?#].*$/, "")
    .replace(/\./g, dotWord)
    .replace(/\//g, slashWord)
    .replace(/[-_]+/g, " ");
}

function speakEmail(value: string, language: SpeechLanguage = "en"): string {
  const atWord = language === "pt-BR" ? " arroba " : " at ";
  const dotWord = language === "pt-BR" ? " ponto " : " dot ";
  return value
    .replace("@", atWord)
    .replace(/\./g, dotWord)
    .replace(/[_-]+/g, " ");
}

function speakPath(value: string, language: SpeechLanguage = "en"): string {
  const pathWord = language === "pt-BR" ? "caminho" : "path";
  const dotWord = language === "pt-BR" ? "ponto" : "dot";
  const slashWord = language === "pt-BR" ? " barra " : " slash ";
  return `${pathWord} ${value
    .replace(/^\/+/, "")
    .replace(/\.([A-Za-z]{1,5})\b/g, (_match, extension: string) => (
      ` ${dotWord} ${extension.toUpperCase().split("").join(" ")}`
    ))
    .replace(/\//g, slashWord)
    .replace(/[_-]+/g, " ")}`;
}

function normalizeInlineMarkup(text: string, language: SpeechLanguage = "en"): string {
  const isPt = language === "pt-BR";
  let normalized = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, (_match, code: string) => normalizeCodeForSpeech(code, language))
    .replace(/(\*{1,3}|_{1,3})(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/\bhttps?:\/\/[^\s<>()]*[A-Za-z0-9/#]/gi, (url) => speakUrl(url, language))
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, (email) => speakEmail(email, language))
    .replace(/\/(?:Users|home|var|tmp|etc)\/[A-Za-z0-9._~/-]*[A-Za-z0-9_~-]/g, (p) => speakPath(p, language))
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_match, year: string, month: string, day: string) => {
      if (isPt) {
        const monthName = MONTH_NAMES_PT_BR[Number(month) - 1];
        return monthName ? `${Number(day)} de ${monthName} de ${year}` : _match;
      }
      const monthName = MONTH_NAMES[Number(month) - 1];
      return monthName ? `${monthName} ${Number(day)}, ${year}` : _match;
    });

  if (isPt) {
    normalized = normalized
      .replace(/R\$\s*(\d[\d.]*)(?:,(\d{1,2}))?/g, (_match, reais: string, centavos?: string) => (
        speakBrlCurrency(reais, centavos)
      ))
      .replace(/\$(\d[\d,]*)(?:\.(\d{1,2}))?/g, (_match, dollars: string, cents?: string) => (
        speakCurrency(dollars, cents, "pt-BR")
      ))
      .replace(/\bv(\d+(?:\.\d+){1,3})\b/gi, (_match, version: string) => (
        `versão ${version.split(".").join(" ponto ")}`
      ))
      .replace(/\b(\d+[.,]\d+)x\b/gi, (_match, multiplier: string) => (
        `${speakDecimal(multiplier, "pt-BR")} vezes`
      ))
      .replace(/\b(\d+(?:[.,]\d+)?)%/g, (_match, percentage: string) => (
        `${speakDecimal(percentage, "pt-BR")} por cento`
      ));
  } else {
    normalized = normalized
      .replace(/\b(\d{1,2}):(\d{2})\s*([ap])\.?m\.?(?=[\s,;:!?)]|$)/gi, speakTime)
      .replace(/\$(\d[\d,]*)(?:\.(\d{1,2}))?/g, (_match, dollars: string, cents?: string) => (
        speakCurrency(dollars, cents, "en")
      ))
      .replace(/\bv(\d+(?:\.\d+){1,3})\b/gi, (_match, version: string) => (
        `version ${version.split(".").join(" point ")}`
      ))
      .replace(/\b(\d+\.\d+)x\b/gi, (_match, multiplier: string) => (
        `${speakDecimal(multiplier, "en")} times`
      ))
      .replace(/\b(\d+(?:\.\d+)?)%/g, (_match, percentage: string) => (
        `${speakDecimal(percentage, "en")} percent`
      ))
      .replace(/\bok\b/gi, "Okay")
      .replace(/\b(?:afaik|asap|brb|btw|fyi|idk|iirc|imo|irl|lol|omg|tbh)\b/gi, (match) => (
        SPOKEN_SHORTHAND[match.toLowerCase()]
      ))
      .replace(/\b(?:AI|API|CPU|GPU|HTML|HTTPS?|JSON|PDF|TTS|UI|URL|US)\b/g, (match) => (
        PROSE_INITIALISMS[match]
      ));
  }

  return normalized
    .replace(/\s+/g, " ")
    .trim();
}

const CODE_INITIALISMS: Record<string, string> = {
  API: "A P I",
  CPU: "C P U",
  GPU: "G P U",
  HTML: "H T M L",
  HTTP: "H T T P",
  HTTPS: "H T T P S",
  ID: "I D",
  SQL: "S Q L",
  TTS: "T T S",
  UI: "U I",
  URL: "U R L",
};

function speakCodeIdentifier(identifier: string): string {
  if (CODE_INITIALISMS[identifier]) return CODE_INITIALISMS[identifier];
  return identifier
    .replace(/_/g, " ")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

export function normalizeCodeForSpeech(
  codeLine: string,
  language: SpeechLanguage = "en",
): string {
  let spoken = codeLine.trim();
  if (!spoken) return "";
  if (language === "pt-BR") {
    spoken = spoken
      .replace(/^\/\/\s*/, "Comentário, ")
      .replace(/^#\s*/, "Comentário, ")
      .replace(/[A-Za-z_$][\w$]*/g, speakCodeIdentifier)
      .replace(/!==/g, " estritamente diferente de ")
      .replace(/===/g, " estritamente igual a ")
      .replace(/!=/g, " diferente de ")
      .replace(/==/g, " igual a ")
      .replace(/=>/g, " mapeia para ")
      .replace(/>=/g, " maior ou igual a ")
      .replace(/<=/g, " menor ou igual a ")
      .replace(/&&/g, " e ")
      .replace(/\|\|/g, " ou ")
      .replace(/(?<=[A-Za-z_$])\.(?=[A-Za-z_$])/g, " ponto ")
      .replace(/=/g, " igual a ")
      .replace(/\+/g, " mais ")
      .replace(/\*/g, " vezes ")
      .replace(/\//g, " barra ")
      .replace(/[()[\]{};,:'"`]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return spoken;
  }
  spoken = spoken
    .replace(/^\/\/\s*/, "Comment, ")
    .replace(/^#\s*/, "Comment, ")
    .replace(/[A-Za-z_$][\w$]*/g, speakCodeIdentifier)
    .replace(/!==/g, " does not strictly equal ")
    .replace(/===/g, " strictly equals ")
    .replace(/!=/g, " does not equal ")
    .replace(/==/g, " equals ")
    .replace(/=>/g, " maps to ")
    .replace(/>=/g, " greater than or equal to ")
    .replace(/<=/g, " less than or equal to ")
    .replace(/&&/g, " and ")
    .replace(/\|\|/g, " or ")
    .replace(/(?<=[A-Za-z_$])\.(?=[A-Za-z_$])/g, " dot ")
    .replace(/=/g, " equals ")
    .replace(/\+/g, " plus ")
    .replace(/\*/g, " times ")
    .replace(/\//g, " slash ")
    .replace(/[()[\]{};,:'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return spoken;
}

function codeSegments(
  input: string,
  block: SpeechBlock,
  firstId: number,
  skipCodeBlocks: boolean,
  language: SpeechLanguage = "en",
): SpeechSegment[] {
  const isPt = language === "pt-BR";
  const sourceStart = block.lines[0].start;
  const sourceEnd = block.lines[block.lines.length - 1].end;
  if (skipCodeBlocks) {
    return [{
      id: `segment-${firstId}`,
      sourceText: input.slice(sourceStart, sourceEnd),
      spokenText: isPt ? "Bloco de código pulado." : "Code block skipped.",
      kind: "code",
      pauseAfterMs: FINAL_PAUSE_MS.code,
      sourceStart,
      sourceEnd,
    }];
  }

  const hasClosingFence = block.lines.length > 1 && isFence(block.lines[block.lines.length - 1]);
  const bodyLines = block.lines.slice(1, hasClosingFence ? -1 : undefined);
  const segments: SpeechSegment[] = [{
    id: `segment-${firstId}`,
    sourceText: input.slice(block.lines[0].start, block.lines[0].end),
    spokenText: isPt ? "Bloco de código." : "Code block.",
    kind: "code",
    pauseAfterMs: 220,
    sourceStart: block.lines[0].start,
    sourceEnd: block.lines[0].end,
  }];

  for (const line of bodyLines) {
    const spokenLine = normalizeCodeForSpeech(line.text, language);
    if (!spokenLine) continue;
    const chunks = boundRange(spokenLine, 0, spokenLine.length, MAX_SPEECH_SEGMENT_CHARS);
    for (const [start, end] of chunks) {
      segments.push({
        id: `segment-${firstId + segments.length}`,
        sourceText: input.slice(line.start, line.end),
        spokenText: spokenLine.slice(start, end),
        kind: "code",
        pauseAfterMs: 180,
        sourceStart: line.start,
        sourceEnd: line.end,
      });
    }
  }

  const closingLine = hasClosingFence
    ? block.lines[block.lines.length - 1]
    : block.lines[block.lines.length - 1];
  segments.push({
    id: `segment-${firstId + segments.length}`,
    sourceText: input.slice(closingLine.start, closingLine.end),
    spokenText: isPt ? "Fim do bloco de código." : "End code block.",
    kind: "code",
    pauseAfterMs: FINAL_PAUSE_MS.code,
    sourceStart: closingLine.start,
    sourceEnd: closingLine.end,
  });
  return segments;
}

function internalPauseMs(spokenText: string): number {
  // Informal fragments such as “Okay..” and “What if..” carry an explicit
  // thought break that should be longer than an ordinary sentence boundary.
  return /\.{2,}["')\]]?$/.test(spokenText) ? 320 : 120;
}

function segmentsForBlock(
  input: string,
  block: SpeechBlock,
  firstId: number,
  options: SpeechPlannerOptions,
): SpeechSegment[] {
  const language = options.language ?? "en";
  if (block.kind === "code") {
    return codeSegments(input, block, firstId, options.skipCodeBlocks ?? false, language);
  }

  const mapped = mapBlock(block);
  const ranges = sentenceRanges(mapped.text).flatMap(([start, end]) =>
    boundRange(mapped.text, start, end, MAX_SPEECH_SEGMENT_CHARS)
  );

  return ranges.flatMap(([start, end], index) => {
    const spokenText = normalizeInlineMarkup(mapped.text.slice(start, end), language);
    if (!spokenText) return [];
    const sourceStart = mapped.sourcePositions[start];
    const sourceEnd = mapped.sourcePositions[end - 1] + 1;
    const isLast = index === ranges.length - 1;
    const nextSourceStart = isLast
      ? sourceEnd
      : mapped.sourcePositions[ranges[index + 1][0]];
    const retainedLineBreak = /[\r\n]/.test(input.slice(sourceEnd, nextSourceStart));
    const spokenRanges = boundRange(spokenText, 0, spokenText.length, MAX_SPEECH_SEGMENT_CHARS);
    return spokenRanges.map(([spokenStart, spokenEnd], spokenIndex) => {
      const finishesSourceRange = spokenIndex === spokenRanges.length - 1;
      const finishesBlock = isLast && finishesSourceRange;
      return {
        id: `segment-${firstId + index + spokenIndex}`,
        sourceText: input.slice(sourceStart, sourceEnd),
        spokenText: spokenText.slice(spokenStart, spokenEnd),
        kind: finishesBlock ? block.kind : "sentence",
        pauseAfterMs: !finishesSourceRange
          ? 80
          : isLast
            ? FINAL_PAUSE_MS[block.kind]
            : retainedLineBreak
              ? Math.max(260, internalPauseMs(spokenText))
              : internalPauseMs(spokenText),
        sourceStart,
        sourceEnd,
      } satisfies SpeechSegment;
    });
  });
}

export function planTextForTTS(
  input: string,
  options: SpeechPlannerOptions = {},
): SpeechSegment[] {
  if (!input.trim()) return [];

  const segments: SpeechSegment[] = [];
  for (const block of parseBlocks(input)) {
    const planned = segmentsForBlock(input, block, segments.length, options);
    segments.push(...planned);
  }
  return segments.map((segment, index) => ({ ...segment, id: `segment-${index}` }));
}
