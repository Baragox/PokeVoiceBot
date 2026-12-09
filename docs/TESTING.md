# Testing and acceptance

## Repeat the local tests

From the project folder, after installing the normal runtime dependencies:

```bash
npm test
```

The native integration suite uses a small original GBA fixture and synthesized English speech. Generate the fixture with the optional assembler dependency, and use system FFmpeg with `flite` plus FFprobe. `TEST_BROWSER` is optional. Set it to a Chromium binary with H.264/AAC support to include actual browser decoding.

```bash
.venv/bin/python -m pip install keystone-engine==0.9.2
.venv/bin/python scripts/make-test-rom.py /tmp/voice-test.gba

export PYTHON_BIN=.venv/bin/python
export TEST_CORE=assets/mgba_libretro.so
export TEST_ROM=/tmp/voice-test.gba
export TEST_VOSK_MODEL=assets/vosk-model-small-en-us-0.15
export TEST_BROWSER=/path/to/chromium
npm run test:integration

.venv/bin/python scripts/make-test-rom.py --flash /tmp/voice-test-flash.gba
TEST_ROM=/tmp/voice-test-flash.gba TEST_FLASH=1 npm run test:integration
```

The core is supplied through `TEST_CORE`. The suite creates and discards a separate temporary data directory. Use the generated fixture for the automated suite because assertions read the fixture's button mask and counter from SRAM. Use the regular `npm run preview` command to check an actual cartridge.

## Initial build results

All 11 unit tests passed. Both integration cases passed with each of the SRAM and 128 KiB flash cartridge fixtures. The test host was Debian 13 x86-64 with Node 24.22.3, Python 3.12.16, PyAV 19.0.2, Vosk small English 0.15, libretro mGBA `0.11-205-1cf9aba`, and Chrome for Testing `158.0.8127.107`. The official Linux model and core download script also completed. Node found Davey 0.1.12 and native AES-GCM.

| Test area | Result |
| --- | --- |
| Spoken grammar and authorization | Unit tests passed for all ten buttons, bounds, unrelated and low-confidence speech, missing authorization and viewer link authentication. |
| Multiplayer and cancellation | Unit tests passed for serialized contradictory commands, per-user limits, majority and tie voting, designated control, turn rotation, queued cancellation and paused input. |
| Headless mGBA | Integration verified all ten physical buttons by reading the fixture's actual battery bytes. Also covered tap repetition, B+direction, cancel while held and neutral input while paused. |
| Persistence | Integration verified a second writer was blocked, clean stop, same-core exact resume, working cartridge writes after state restore, forced process death, and fallback from a damaged generation. |
| Voice to live video | Synthetic utterances from two identities travelled through real Opus decode, Vosk, arbitration and mGBA. A sample of ordinary conversation and an unauthorized speaker caused no inputs. Chromium decoded the live H.264 stream and opened the video in a Document Picture-in-Picture window. FFmpeg decoded non-silent AAC from the game. |
| Service interruption | The suite simulates Discord voice disconnect/reconnect events and exercises a real Vosk worker restart. |
| Remaining live acceptance | Discord gateway/DAVE receive with real accounts, a full original Pokémon cartridge session, WAN viewing latency, native desktop Windows plus MapleStory focus and resource use, and container deployment. |

For two injected utterances, the last command was visible in Chromium about 1.7–2.1 seconds after the end of injection over loopback. This includes recognition, command scheduling, encoding and playback. The fixtures averaged about 127 kb/s of socket media payload. The backend resident memory sample was about 300 MiB combined, excluding Chromium. The quiet, mostly static fixture is not representative of an entire game or a WAN connection.

The fixture is an independently created ARM program that changes its screen colour in response to each GBA button, writes the button mask and counter to its battery memory, and plays a quiet tone. The speech input is synthesized and enters through a test receiver as separate Opus streams. Discord identity and UDP media, real players' accents, the production HTTPS route, and a full commercial cartridge run need the checks below.

## Latency update

In a paced loopback test, six individual commands reached the emulator input queue 0.28–0.40 seconds after the last voiced packet. The changed game frame was visible in Chromium in 0.53–0.69 seconds. The test included a quieter “Alpha” and continuous background audio after speech. It measured the local pipeline from Opus capture through browser playback. Live Discord transport, host load and the active control mode affect what players see.

## First live guild session

1. Use a separate test voice channel and a fresh data folder. Ask two authorized speakers and one spectator to join. Verify `/pokemon start` reports a fresh game and opens the intro on two separate browsers.
2. Make sure both authorized players opt in and the spectator can watch without opting in. Speak in normal conversation before commands, then try directions, all four face/shoulder letters through their phonetic aliases, Start and Select. Check that only opted-in speakers can act. Time a few spoken commands through to the browser on both connections.
3. Try incompatible simultaneous directions first in anarchy, then democracy. Test designated control, turn rotation, and a long hold followed by Stop. Mention a command word in a full sentence and check that it leaves the game idle.
4. Select a starter through spoken inputs, use the game's own Save menu, write a host checkpoint, then stop and resume through Discord. Confirm the starter and game position persist. Repeat after a bot restart. Use a test copy for any forced-kill check.
5. Try leaving and rejoining voice while other participants are watching. Test the watch link from a different network. Enter PiP in Chrome or Edge, click back into windowed or borderless MapleStory and check that keyboard focus remains on the game during voice commands.
6. Record CPU/RAM/upload usage on the intended host and note speech misses specific to your group. Check microphone pickup and compare the speech backends before changing the command grammar.
