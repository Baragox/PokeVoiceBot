export const MAX_HOLD_SECONDS = 10;

const HOLD_WORD_CONFIDENCE = 0.20;
const directions = ['up', 'down', 'left', 'right'];
const spokenButtons = new Map([
  ...directions.map(key => [key, key.toUpperCase()]),
  ['alpha', 'A'], ['bravo', 'B'], ['lima', 'L'], ['romeo', 'R'],
  ['start', 'START'], ['select', 'SELECT'],
]);
const buttonNames = new Map([
  ...spokenButtons,
  ['a', 'A'], ['b', 'B'], ['bee', 'B'], ['be', 'B'],
  ['l', 'L'], ['elle', 'L'], ['left shoulder', 'L'],
  ['r', 'R'], ['are', 'R'], ['right shoulder', 'R'],
]);
const aliases = new Map([
  ['confirm', 'A'], ['cancel', 'B'], ['open menu', 'START'],
]);
const counts = new Map([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
].map((word, n) => [word, n]));
const holdDurationAliases = new Map([
  ['won', 1], ['to', 2], ['too', 2], ['tree', 3], ['free', 3], ['for', 4], ['fore', 4], ['ate', 8],
]);
// Prefer reading a final “for” as the duration, including before “seconds”.
const holdPattern = /^(?:hold|held|old|hole) (?<button>.+?) (?:(?<connector>for) )??(?<duration>\S+)(?: (?<units>seconds?))?$/;

function normalized(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .trim().replace(/\s+/g, ' ');
}

function number(word) {
  return counts.get(word) ?? (/^\d+(?:\.\d+)?$/.test(word) ? Number(word) : NaN);
}

function sequence(buttons, seconds = 0.10, repeat = 1) {
  return { kind: 'input', buttons, seconds, repeat };
}

export function parseCommand(text) {
  const command = normalized(text);
  if (command === 'stop') return { kind: 'cancel' };
  if (/^save(?: (?:the )?game)?$/.test(command)) return { kind: 'save' };
  if (aliases.has(command)) return sequence([aliases.get(command)]);

  const hold = holdPattern.exec(command);
  if (hold) {
    const { button, duration } = hold.groups;
    const key = buttonNames.get(button);
    const seconds = holdDurationAliases.get(duration) ?? number(duration);
    if (!key || !(seconds >= 0.1 && seconds <= MAX_HOLD_SECONDS)) return null;
    const input = sequence([key], seconds);
    if (key === 'A') input.rapidTap = true;
    return input;
  }

  const run = /^run (up|down|left|right)$/.exec(command);
  if (run) return sequence(['B', buttonNames.get(run[1])], 0.50);

  const tap = /^(?:(press|tap|move|walk) )?(.+?)(?: (\S+) times?)?$/.exec(command);
  if (!tap) return null;
  const [, verb, label, repeatWord] = tap;
  const key = buttonNames.get(label);
  const repeat = repeatWord === undefined ? 1 : number(repeatWord);
  if (!key || (['move', 'walk'].includes(verb) && !directions.includes(label)) ||
      !Number.isInteger(repeat) || repeat < 1 || repeat > 5) return null;
  // A single bare "be" or "are" is too easily recognized in ordinary speech.
  if (!verb && ['be', 'are'].includes(label)) return null;
  return sequence([key], verb === 'walk' ? 0.18 : 0.10, repeat);
}

export function labelCommand(command) {
  if (command.kind === 'cancel') return 'Stop input';
  if (command.kind === 'save') return 'Save checkpoint';
  const buttons = command.buttons.join(' + ');
  if (command.rapidTap) return `Tap ${buttons} · ${command.seconds}s`;
  if (command.repeat > 1) return `${buttons} ×${command.repeat}`;
  return command.seconds > 0.18 ? `${buttons} · ${command.seconds}s` : buttons;
}

function acceptsHoldWords(words, hold, uncertain, confidence) {
  const { connector, duration, units } = hold.groups;
  const durationWord = words.at(units ? -2 : -1);
  // A bare “for” or “to” could be the start of a phrase cut off by a pause.
  const relaxDuration = Boolean(connector || units) || !['for', 'to'].includes(duration);
  const minimum = Math.min(confidence, HOLD_WORD_CONFIDENCE);
  if (uncertain.every(word => word.conf >= minimum &&
      (word === words[0] || (word === durationWord && relaxDuration)))) return true;

  // Preserve the existing recovery for one uncertain button or filler word.
  const [word] = uncertain;
  const margin = spokenButtons.has(word.word) ? 0.2 : 0.1;
  return uncertain.length === 1 && word !== durationWord && word.conf >= confidence - margin;
}

export function recognizeCommand(transcript, config) {
  if (!transcript.words.length) return null;
  const command = parseCommand(transcript.text);
  const confidence = config.minWordConfidence;
  if (command) {
    const uncertain = transcript.words.filter(word => !(word.conf >= confidence));
    if (!uncertain.length) return command;
    if (confidence < 1) {
      const hold = holdPattern.exec(normalized(transcript.text));
      if (hold && acceptsHoldWords(transcript.words, hold, uncertain, confidence)) return command;
    }
  }

  const alternatives = transcript.alternatives;
  if (transcript.words.length !== 1 || !alternatives?.length || confidence === 1) return null;
  // Vosk ranks alternatives by decoder score. Only a close match can recover a single button tap.
  const minimumScore = alternatives[0].confidence - 4 * (1 - confidence);
  const candidate = alternatives.find(({ text, confidence }) =>
    confidence >= minimumScore && spokenButtons.has(text));
  return candidate ? sequence([spokenButtons.get(candidate.text)]) : null;
}
