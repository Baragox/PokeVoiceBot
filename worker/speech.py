"""Local, stateless per-utterance Vosk recognition. Raw audio stays in memory."""
from array import array
import json
import struct
import sys
import time
import wave
from pathlib import Path

from vosk import KaldiRecognizer, Model, SetLogLevel

SAMPLE_RATE = 16000
MAX_BYTES = SAMPLE_RATE * 2 * 5
SHORT_UTTERANCE_BYTES = SAMPLE_RATE * 2 * 3 // 2
TARGET_PEAK = 10000
MAX_GAIN = 12
END_PADDING = bytes(3200)


def amplify_quiet_audio(audio):
    samples = array("h", audio)
    peak = max(map(abs, samples), default=0)
    if peak == 0 or peak >= TARGET_PEAK:
        return audio
    gain = min(MAX_GAIN, TARGET_PEAK / peak)
    return array("h", (round(sample * gain) for sample in samples)).tobytes()


def recognize(recognizer, audio):
    recognizer.Reset()
    words = []
    for offset in range(0, len(audio), 4000):
        if recognizer.AcceptWaveform(audio[offset:offset + 4000]):
            words.extend(json.loads(recognizer.Result()).get("result", []))
    # Give the decoder context for the final consonants.
    if recognizer.AcceptWaveform(END_PADDING):
        words.extend(json.loads(recognizer.Result()).get("result", []))
    words.extend(json.loads(recognizer.FinalResult()).get("result", []))
    return words


def short_alternatives(recognizer, audio):
    recognizer.Reset()
    recognizer.AcceptWaveform(audio + END_PADDING)
    return json.loads(recognizer.FinalResult()).get("alternatives", [])


def main(model_path):
    SetLogLevel(-1)
    model = Model(model_path)
    recognizer = KaldiRecognizer(model, SAMPLE_RATE)
    recognizer.SetWords(True)
    alternatives = KaldiRecognizer(model, SAMPLE_RATE)
    alternatives.SetMaxAlternatives(2)
    # Exercise the common button words before accepting anyone's commands.
    with wave.open(str(Path(__file__).with_name("speech-warmup.wav")), "rb") as sample:
        warmup = sample.readframes(sample.getnframes())
    for decoder in (recognizer, alternatives):
        decoder.AcceptWaveform(warmup)
        decoder.FinalResult()
    print(json.dumps({"ready": True}), flush=True)
    pipe = sys.stdin.buffer
    while header := pipe.read(4):
        size, = struct.unpack(">I", header)
        if size > MAX_BYTES or size % 2:
            raise ValueError("Invalid PCM request size")
        audio = pipe.read(size)
        if len(audio) != size:
            break
        start = time.monotonic()
        audio = amplify_quiet_audio(audio)
        words = recognize(recognizer, audio)
        result = {"text": " ".join(word["word"] for word in words), "words": words}
        if size <= SHORT_UTTERANCE_BYTES and len(words) == 1:
            result["alternatives"] = short_alternatives(alternatives, audio)
        result["ms"] = round((time.monotonic() - start) * 1000)
        print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
