import { EndBehaviorType } from '@discordjs/voice';
import OpusScript from 'opusscript';

const PCM_BYTES_PER_SECOND = 16000 * 2;
const MAX_PCM = PCM_BYTES_PER_SECOND * 5;
const MIN_PCM = PCM_BYTES_PER_SECOND * 0.18;
const END_OF_SPEECH_MS = 180;
const SUBSCRIPTION_SILENCE_MS = 370;
const QUIET_TAIL_BYTES = PCM_BYTES_PER_SECOND * END_OF_SPEECH_MS / 1000;
const LEAD_IN_BYTES = PCM_BYTES_PER_SECOND * 0.25;
const QUIET_RMS = 75;

function rootMeanSquare(pcm) {
  let sum = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    sum += sample * sample;
  }
  return Math.sqrt(sum / (pcm.length / 2));
}

// Opus packets contain a multiple of three frames at 48 kHz. Combining each
// group of three stereo frames produces one 16 kHz mono frame for Vosk.
export function mono16k(stereo) {
  const out = Buffer.allocUnsafe(Math.floor(stereo.length / 12) * 2);
  for (let i = 0, j = 0; j < out.length; i += 12, j += 2) {
    const sum = stereo.readInt16LE(i) + stereo.readInt16LE(i + 2) +
      stereo.readInt16LE(i + 4) + stereo.readInt16LE(i + 6) +
      stereo.readInt16LE(i + 8) + stereo.readInt16LE(i + 10);
    out.writeInt16LE(Math.trunc(sum / 6), j);
  }
  return out;
}

export class VoiceCollector {
  constructor(receiver, mayRecord, received, logError) {
    this.receiver = receiver;
    this.received = received;
    this.logError = logError;
    this.mayRecord = mayRecord;
    this.captures = new Map();
    this.counts = { captures: 0, packets: 0, utterances: 0, tooLong: 0 };
    this.onSpeaking = id => this.start(id);
    receiver.speaking.on('start', this.onSpeaking);
  }

  start(id) {
    if (this.captures.has(id) || this.captures.size >= 8 || !this.mayRecord(id)) return;
    let decoder;
    let stream;
    try {
      decoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
      stream = this.receiver.subscribe(id, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: SUBSCRIPTION_SILENCE_MS },
      });
    } catch (error) {
      decoder?.delete();
      this.logError(error);
      return;
    }
    const capture = {
      stream, pieces: [], size: 0, quietTail: 0, voiced: false, overLimit: false, segmented: false,
      noiseRms: 0, peakRms: 0, endpoint: null,
    };
    const submit = () => {
      // Dispatch each bounded utterance and reuse the subscription while RTP continues.
      clearTimeout(capture.endpoint);
      capture.endpoint = null;
      capture.segmented = true;
      const pcm = !capture.overLimit && capture.size >= MIN_PCM && this.mayRecord(id)
        ? Buffer.concat(capture.pieces, capture.size) : null;
      capture.pieces = [];
      capture.size = 0;
      capture.quietTail = 0;
      capture.voiced = false;
      capture.overLimit = false;
      capture.peakRms = 0;
      if (pcm) {
        this.counts.utterances++;
        this.received(id, pcm);
      }
    };
    const waitForEndpoint = () => {
      if (capture.endpoint) capture.endpoint.refresh();
      else capture.endpoint = setTimeout(submit, END_OF_SPEECH_MS);
    };
    const finish = deliver => {
      if (this.captures.get(id) !== capture) return;
      this.captures.delete(id);
      clearTimeout(capture.limit);
      clearTimeout(capture.endpoint);
      decoder.delete();
      if (deliver && (capture.voiced || !capture.segmented)) submit();
    };
    this.captures.set(id, capture);
    this.counts.captures++;
    capture.limit = setTimeout(() => this.drop(id), 5600);
    stream.on('data', packet => {
      if (!this.mayRecord(id)) {
        this.drop(id);
        return;
      }
      try {
        const pcm = mono16k(Buffer.from(decoder.decode(packet)));
        if (!pcm.length) return;
        this.counts.packets++;
        capture.limit.refresh();
        const rms = rootMeanSquare(pcm);
        // A bounded noise floor lets quiet room audio end a louder utterance.
        const threshold = Math.min(QUIET_RMS * 2,
          Math.max(QUIET_RMS, capture.noiseRms * 1.25, capture.peakRms / 8));
        const quiet = rms <= threshold;
        if (quiet) capture.noiseRms += (rms - capture.noiseRms) / 4;
        else capture.peakRms = Math.max(capture.peakRms, rms);
        if (quiet && !capture.voiced) {
          // Keep a short lead-in even if a microphone sends quiet packets continuously.
          while (capture.pieces.length && capture.size + pcm.length > LEAD_IN_BYTES) {
            capture.size -= capture.pieces.shift().length;
          }
          capture.pieces.push(pcm);
          capture.size += pcm.length;
          if (!capture.segmented) waitForEndpoint();
          return;
        }

        capture.voiced = true;
        capture.quietTail = quiet ? capture.quietTail + pcm.length : 0;
        if (!capture.overLimit) {
          capture.size += pcm.length;
          if (capture.size > MAX_PCM) {
            capture.overLimit = true;
            capture.pieces = [];
            this.counts.tooLong++;
          } else {
            capture.pieces.push(pcm);
          }
        }
        if (capture.quietTail >= QUIET_TAIL_BYTES) submit();
        else if (!quiet) waitForEndpoint();
      } catch (error) {
        this.logError(error);
        this.drop(id);
      }
    });
    stream.on('error', error => { this.logError(error); finish(false); });
    stream.once('end', () => finish(true));
    stream.once('close', () => finish(false));
  }

  drop(id) {
    this.captures.get(id)?.stream.destroy();
  }

  clear() {
    for (const id of this.captures.keys()) this.drop(id);
  }

  close() {
    this.receiver.speaking.off('start', this.onSpeaking);
    this.clear();
  }
}
