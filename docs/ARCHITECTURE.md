# Architecture

```mermaid
flowchart TD
    A["Discord voice and slash commands"] --> B["DAVE voice receiver"]
    A --> D["Session and command arbitration"]
    B --> C["Local English speech worker"]
    C --> D
    D --> E["mGBA worker"]
    E --> F["Atomic save journal"]
    E --> G["H.264 and AAC encoder"]
    G --> H["Read-only WebSocket viewer"]
    H --> I["Browser or floating window"]
```

| Boundary | Protocol and responsibilities |
| --- | --- |
| Discord → Node | Discord Gateway for guild/voice state and interactions, REST for guild-scoped command registration, Voice Gateway v8 plus encrypted UDP for media. DAVE is negotiated by the pinned voice package. |
| Receiver → recognizer | One receive stream per eligible Discord user. Opus is decoded to 48 kHz stereo and downsampled to 16 kHz mono. About 180 ms of quiet or a gap in packets ends an utterance. Node sends bounded PCM to a separate Vosk process over a length-prefixed pipe. The worker reuses its warmed decoders and resets recognition between utterances. |
| Recognizer → game | The recognizer amplifies quiet audio with a bounded gain. Node matches the complete utterance to a command and considers a close decoder alternative for short, single-word button commands. It checks opt-in, configured authorization and live voice membership. The recognition epoch invalidates old work on pause, disconnect or control changes. |
| Game controller → worker | A bounded FIFO and one active input sequence. Node sends newline-delimited JSON over stdin. Responses and media are tagged, length-prefixed messages on stdout. The worker polls libretro directly on each emulated frame. A tap has a deliberate release interval. |
| Game → viewer | PyAV scales 240×160 using nearest-neighbor sampling to 480×320, produces H.264 at approximately 30 fps and optionally stereo AAC, and emits independently joinable fragments about every 100 ms. The WebSocket sends a shared initialization segment plus continuing media. The browser plays near the live edge and catches up when playback falls behind. |
| Audio and input isolation | Gameplay sound travels to the browser, and Discord voice input travels to local recognition. Console buttons go directly into the emulator. The playback window has no gameplay keyboard bindings, keyboard injection, virtual device, overlay hook, or game-process access. |

The mGBA loop is the authoritative state. Everyone watches the same encoder and timeline. A viewer can join during a game and receive the most recent independently playable fragment. Backpressure closes a slow socket rather than making the runner accumulate frames. The browser reconnects, receives fresh media headers, and seeks near the live edge. Single-monitor mode uses Chromium's Document Picture-in-Picture where supported and standard video PiP as a fallback.

## Control and access

The application targets one guild and one ROM. The administrator chooses an allowed voice channel by joining it before starting or resuming. One voice channel hosts the shared adventure at a time. Only an administrator can start, pause, resume, stop, change mode or assign a controller. Player authorization is distinct from watching access. An authorized player explicitly opts in before their voice is decoded. Ineligible audio is ignored at the subscription boundary, and channel and mode eligibility are checked again before execution.

The queue caps total waiting work and pending work per player. Speech is bounded to five seconds, rate limited, and recognized one utterance at a time. A short strict grammar reduces accidental activations. Per-user streams prevent overlapping speakers from being mixed together. The recognizer still serializes inference to bound CPU use. Queue order is acceptance time after recognition. The system drops stale work and clears active input on Stop, blocked turns, pause, voice loss and shutdown. The viewer receives game status and, if configured, recent whitelisted actions and Discord usernames. Raw audio and arbitrary transcript text stay in process memory.

The read-only viewer accepts a short, signed bearer ticket from `/pokemon watch`. The ticket travels in the URL fragment, so it stays out of the viewer's HTTP request URI. Authentication occurs in the WebSocket before media is sent. The process holds the signing key in memory, restricts the WebSocket Origin to `WATCH_PUBLIC_URL`, caps connections and bytes waiting to send, and periodically pings clients. Serve it behind HTTPS for remote access. Anyone with a valid bearer link can watch until expiration.

## Persistence and recovery

A ROM content hash selects a dedicated journal. An OS-level file lock allows one worker to write that journal. A checkpoint contains metadata, standard battery RAM, and the optional emulator state from the same emulator thread. It is written to a temporary file, flushed, and published by atomic rename. Each generation is independently readable. The standard `game.sav` mirror is updated after the journal commit. Keep the whole directory for recovery, along with the original core build.

The worker resumes from the newest readable generation, with a battery fallback on a core build change. A damaged generation can be skipped. Graceful shutdown commits before stopping. A voice interruption clears pending commands and pauses emulation until voice is ready. Rejoins are bounded, with explicit admin `/pokemon resume` available after exhaustion or a moderator disconnect. If Vosk exits, the game and viewer can keep running and the bot retries recognition. If the emulation worker exits unexpectedly, `/pokemon resume` starts a new worker from the journal.

## Future extensions

1. Run the configured guild acceptance test with two speakers. Record human command accuracy and stream latency on the intended network.
2. Trial an in-Discord Activity around the same media source. The Activity version needs its own Discord SDK initialization, mapped WebSocket endpoint, Activity-specific viewer authorization, and testing of each Discord client's layout. The external floating window already works through the supplied browser app.
3. Add an optional faster-whisper or later Vosk-compatible multilingual model after validating command parsing with Hebrew speakers.
4. Add read-only game-state adapters for specific ROM builds. Verify the game fingerprint and read known state fields in the emulator before selecting an item, move or party member. Require verified menu state, produce a bounded sequence of console inputs and check the result. See the [research report](RESEARCH.md).
5. Once state adapters are tested, add optional party overlays and event announcements. Additional channels require per-session authorization, viewer routes and save directories. Additional console generations require a new emulator adapter and button map. Participation stats, achievements and an admin dashboard can build on accepted commands and state events.
