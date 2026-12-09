# Troubleshooting

## Discord

| Symptom | Check |
| --- | --- |
| Slash commands are missing | Verify the dedicated bot is installed in the configured guild with `bot` and `applications.commands`. Look for “Discord bot ready for the configured server” on the host. Check that the guild ID came from **Copy Server ID**. |
| Discord reports a disallowed intent | Remove `PLAYER_ROLE_IDS` and use explicit IDs, or enable **Server Members Intent** on the Bot tab and restart. |
| Bot cannot join voice | Use a regular voice channel and check View Channel/Connect overrides and voice capacity. The host must be able to reach Discord's Voice Gateway and send/receive Discord's UDP voice traffic. |
| Voice connects but no commands execute | Run `/pokemon status`. Verify recognition is active, you are opted in, you are speaking in the configured channel and you are eligible under the current mode. The host can run `node src/index.js --check-voice` for its installed voice version, DAVE binding and encryption support. |
| Recognition is offline | Verify `VOSK_MODEL` points to the extracted directory containing `am`, `conf`, and `graph`. Verify `PYTHON_BIN` points to the Python where requirements were installed. Read the latest host error. The bot retries recognition while the adventure is running. |
| Words are repeatedly missed | Say **“Alpha”**, **“right”**, or another command on its own. Give individual commands about a second apart. Check whether your avatar lights up when you speak in Discord and check `/pokemon status` for voice captures. |
| Several people said opposite commands | In anarchy, accepted commands play one at a time. Use democracy or single-controller mode when the group needs coordination. Say **“stop”** to release active movement and clear waiting input. |
| Bot disconnected from voice | A transient interruption pauses the emulator until the voice client reconnects. If the socket is offline after retries or a move/kick, an admin can rejoin the configured voice channel and issue `/pokemon resume`. |

When testing Discord reception, compare slash status and host logs while two different human users speak. A reported connection-ready state proves voice negotiation reached Discord's ready state. Recognized commands from both microphones demonstrate receive/decrypt. [Discord voice documentation](https://docs.discord.com/developers/topics/voice-connections)

## Viewer

| Symptom | Check |
| --- | --- |
| Link opens only on the host | `127.0.0.1` is loopback. Set `WATCH_PUBLIC_URL` to a shared HTTPS origin and proxy that origin to the bot. |
| Viewer keeps reconnecting | Verify the browser address exactly matches `WATCH_PUBLIC_URL`, including port. The reverse proxy should forward the `/live` WebSocket upgrade and preserve the request origin. Clear proxy or idle-timeout issues before changing the codec. |
| Watch link expired | Get a fresh link through `/pokemon watch`. The signing key is process-local and tickets last up to 12 hours. |
| Codec unavailable or blank on one browser | Use an up-to-date Chrome or Edge. Try preview on the host first. A paused or stopped game is indicated on the player. |
| Float window unavailable | Options depend on the browser and OS. Use desktop Chrome or Edge with a secure origin, or the browser's built-in video pop-out if offered. Windowed or borderless MapleStory works with normal desktop windows. |
| Game sound is silent | Click **Unmute game** in the viewer after opening it. Also check `GAME_AUDIO=1` on the host. Discord continues to handle your voice separately. |
| Viewer delay grows | Check upload capacity, TCP loss, number of viewers, and host CPU. Reopening the link resynchronizes to the latest fragment. Running on a separate host removes most rendering and recognition load from the MapleStory computer. |

## Core and saves

- If the ROM is rejected, check it is your uncompressed GBA file. For native load errors, verify 64-bit Python and the matching libretro mGBA `.dll` or `.so`, with absolute paths if useful. Point `CORE_PATH` at the core rather than the RetroArch executable.
- A second bot using the same ROM and data folder will receive a lock error. Stop the first instance. The operating system releases the lock when a worker exits, including on failure. The lock file can remain in the directory.
- If `/pokemon resume` loads an older checkpoint, open host logs. An invalid newest archive is skipped. A change to the core's bytes causes a battery-only boot, so use the original core binary to resume an exact state. `game.sav` remains exportable as a normal cartridge save.
- If saving fails, stop issuing inputs until disk space and permissions are corrected, then use `/pokemon save` again. If stop cannot write a checkpoint, the runner can remain paused to allow a retry. Keep the journal on a local persistent disk or mounted volume with reliable locking and atomic rename.
- To restore a particular snapshot manually, stop the bot and copy the whole current ROM folder to a safe location. Make a separate `DATA_DIR`, with the same ROM-hash subdirectory, and copy the chosen checkpoint archive there. Point the bot at that separate data directory with the same ROM and core. Keep the original data directory intact for rollback.
- To start clean, choose a new data directory and leave `IMPORT_SAV` unset. To import a standard cartridge save, set `IMPORT_SAV` once into a new data directory, start the game and create a checkpoint. Use the same cartridge revision as the save.
