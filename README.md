# Voice Plays GBA

Play one shared Game Boy Advance adventure using spoken commands in a Discord voice channel. The bot runs an administrator-supplied GBA cartridge dump through headless mGBA. Players use Discord for their microphones and open the live game video from `/pokemon watch`. Chrome and Edge can float the game above a windowed MapleStory client.

Pokémon Emerald and FireRed are the intended games. A new ROM-specific data directory starts at the game's introduction. Returning to the same ROM and data directory restores the shared progress. The project includes source, dependency locks, setup scripts, and an original test cartridge generator. Supply your own GBA game file.

## Windows quick start

1. Install 64-bit [Node.js 24 LTS](https://nodejs.org/en/download) and [Python 3.12](https://www.python.org/downloads/) with the Windows `py` launcher. Extract the project and open PowerShell in the folder with this README.
2. Create a dedicated application in the [Discord Developer Portal](https://discord.com/developers/applications). Complete the setup below.
3. Run the setup script. It installs Node and Python dependencies, downloads the libretro mGBA core and the small local English Vosk model, and makes `.env` if needed.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
   ```

4. Put your legally obtained `.gba` file in `roms`. Edit `.env` and set `ROM_PATH`, `DISCORD_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_VOICE_CHANNEL_ID`, and at least one of `PLAYER_USER_IDS` or `PLAYER_ROLE_IDS`. For a group on different networks, set up the HTTPS viewer described below. Keep the token in your local `.env`.
5. Double-click `Start-PokeVoiceBot.bat` in the project folder, or open PowerShell there and run the following command.

   ```powershell
   npm.cmd start
   ```

6. Join one of the configured Discord voice channels. An administrator runs `/pokemon start`. Each controller uses `/pokemon join` once per session, and each viewer uses `/pokemon watch`. Say **“right”** or **“Alpha”** on its own. Use **Float window** once and return focus to MapleStory. See the [voice command reference](docs/VOICE-COMMANDS.md).

To offer the same save in multiple voice channels, put their IDs on one comma-separated `DISCORD_VOICE_CHANNEL_ID` line. The bot joins the administrator's channel when they start or resume. To move the shared game, run `/pokemon stop`, join the other channel, and run `/pokemon resume`.

Run `npm.cmd run preview` to verify your own cartridge, save folder, and local viewer before adding Discord credentials. The printed link opens on the host. The preview's console can issue the same phrases as text for setup diagnostics and offers `:pause`, `:resume`, `:save`, `:status`, and `:quit`. Set `WATCH_PUBLIC_URL=http://127.0.0.1:8787` for this local check unless your HTTPS route is already live.

## Discord Developer Portal

| Step | Setting |
| --- | --- |
| Application | Create an application for this project. On **Bot**, create or reset its bot token and put it into the host's `.env`. |
| Installation | Enable **Guild Install** and add the `bot` and `applications.commands` scopes under its install settings. Use the application install link with a person who can install apps to the server. |
| Bot permissions | Give the bot **View Channel** and **Connect** in the voice channel. Allow it to see and respond in the text channel you use for the slash commands. A regular, non-Stage voice channel is required. |
| Privileged intents | With explicit player user IDs, leave privileged intents off. If you configure `PLAYER_ROLE_IDS`, enable **Server Members Intent** on the Bot tab so the bot can react to role revocation. |
| IDs | Turn on **Developer Mode** in Discord's Advanced settings and use **Copy Server ID**, **Copy Channel ID**, and the relevant **Copy User ID** or **Copy Role ID** actions. |
| Administrators | Users with **Manage Server** or an ID in `ADMIN_USER_IDS` can manage the game. Controllers also need a configured player user ID or role and must opt in from the game channel. |

The bot registers `/pokemon` in the configured guild when it starts. Use its dedicated application token because registration replaces that application's guild commands. [Discord's bot setup guide](https://docs.discord.com/developers/quick-start/getting-started)

## What runs on the host

| Component | Role |
| --- | --- |
| Node 24 | Discord bot, authorization, arbitration, tokenized viewer, and process supervision |
| Python 3.12+ on a supported 64-bit host | Two workers for mGBA/PyAV and Vosk |
| mGBA libretro core | Direct gamepad input, video, audio, battery RAM, state snapshots |
| Browser | Read-only H.264/AAC over WebSocket, standard playback, optional floating window |
| Persistent data folder | Atomic checkpoint journal and cartridge `game.sav` export per ROM |

Try an existing PC first for **$0 in application or speech API fees**. A dedicated PC is a good fit if the Windows gaming PC is load-sensitive. Use a recent 64-bit CPU, start with at least 2 logical cores and 2 GB of spare RAM, and allow several hundred MB for models, runtimes and game data. Budget 2 vCPU and 4 GB for a VPS if running the stack and TLS proxy together. These are planning estimates. [Research and hosting comparison](docs/RESEARCH.md)

## Let friends reach the viewer

The default URL is loopback and works on the host. For a group, publish an HTTPS origin that reaches the viewer.

### Tailscale Funnel on Windows

1. Install Tailscale on the PC that runs the bot and sign in. [Tailscale Windows setup](https://tailscale.com/docs/install/windows)
2. Open Administrator PowerShell and start Funnel. Approve it in your browser if prompted. [Tailscale Funnel setup](https://tailscale.com/docs/features/tailscale-funnel)

   ```powershell
   & "$env:ProgramFiles\Tailscale\tailscale.exe" funnel --bg 8787
   ```

3. Set `WATCH_PUBLIC_URL` in your local `.env` to the HTTPS address printed by Funnel. The settings below use the default viewer port.

   ```dotenv
   WATCH_BIND=127.0.0.1
   WATCH_PORT=8787
   WATCH_PUBLIC_URL=https://your-device.your-tailnet.ts.net
   ```

4. Double-click `Start-PokeVoiceBot.bat` in the project folder. Friends in the game voice channel can run `/pokemon watch` and open the link in Chrome or Edge.

The background Funnel resumes sharing when Tailscale restarts. Keep the host online and start the bot after Windows restarts. [Funnel restart behavior](https://tailscale.com/docs/reference/tailscale-cli/funnel#effects-of-rebooting-and-restarting)

### Caddy reverse proxy

Run Caddy on the same host as the bot. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

1. Point a DNS hostname such as `play.example.com` at that host. On a home connection, forward TCP ports **80 and 443** to Caddy if your ISP gives you a routable address. A VPS avoids home NAT restrictions.
2. Leave `WATCH_BIND=127.0.0.1`, set `WATCH_PUBLIC_URL=https://play.example.com`, and adapt this Caddyfile to your hostname.

   ```caddyfile
   play.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

3. Restart the bot. Friends use `/pokemon watch` from the voice channel. Open the link in Chrome or Edge, and use **Float window**. In-game audio starts muted and can be enabled in the viewer.

Caddy proxies WebSocket upgrades automatically. Discord voice needs outbound access to Discord's gateway and Discord voice UDP. A remotely reachable viewer only needs the HTTPS entry point. The watch link is a read-only bearer link, lasts up to 12 hours, and expires if the bot process restarts. Keep it within your group. A link holder can still watch until expiry if they leave the voice channel. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

The host can also manually share the viewer window in Discord as a normal user if the group wants to use Discord's native stream view. Open the viewer first and select its window in **Share Your Screen**. [Discord Go Live instructions](https://support.discord.com/hc/en-us/articles/360040816151-Go-Live-and-Screen-Share)

## Linux or Docker

On Linux x86-64, install Node 24+ and Python 3.12+ with `venv`. Run the following commands from the project folder.

```bash
bash scripts/setup.sh
# Edit .env and place your cartridge dump under roms/
npm start
```

You can install a working core manually through RetroArch's core downloader and set `CORE_PATH` to its absolute path. Keep a copy of the binary used with your saves. The setup scripts use the official Libretro buildbot's current core, so builds can change over time. Neither RetroArch's UI nor a controller is required to run the bot. [RetroArch core installation](https://docs.libretro.com/guides/download-cores/)

For Docker on a Linux x86-64 host, download the **Linux** runtime assets first and put your GBA game in `roms`. Edit `.env` as for Linux. Use a private registry or build locally so the image does not carry a token or game file.

```bash
python3 scripts/fetch-runtime.py
docker build -t voice-plays-gba .
docker volume create voice-gba-data
docker run -d --name voice-plays-gba --restart unless-stopped \
  --env-file .env \
  -e PYTHON_BIN=/opt/venv/bin/python -e WATCH_BIND=0.0.0.0 -e WATCH_PORT=8787 \
  -e CORE_PATH=/assets/mgba_libretro.so -e ROM_PATH=/roms/your-dump.gba \
  -e VOSK_MODEL=/assets/vosk-model-small-en-us-0.15 -e DATA_DIR=/data \
  -v "$PWD/assets:/assets:ro" -v "$PWD/roms:/roms:ro" -v voice-gba-data:/data \
  -p 127.0.0.1:8787:8787 voice-plays-gba
```

For Docker, set `WATCH_PUBLIC_URL` to the URL that opens in the viewers' browsers. Mount any optional `IMPORT_SAV` file separately. A default named volume copies the image's writable `/data` directory. When using a bind mount for saves, grant the image's `node` user write access to it.

## Saves and recovery

- Save through Pokémon's own **Save** menu for a normal cartridge save. **“Save the game”** or `/pokemon save` creates a host checkpoint of the current position.
- Each checkpoint is one self-contained, atomically written archive in `DATA_DIR/<ROM SHA-256>/`. The default interval is 30 seconds. A stable change to battery RAM can trigger an earlier checkpoint. A clean stop saves before the worker exits. The journal retains the most recent 30 generations by default.
- `/pokemon resume` finds the newest readable generation. It restores the exact emulator state when the core binary matches. Cartridge SRAM is available across compatible core builds. The worker writes a standard `game.sav` export. After a hard kill since the last checkpoint, recent action may need replaying.
- To keep long-term backups, stop the bot and copy the ROM's whole data directory and the associated core build separately. Review recovery in [Troubleshooting](docs/TROUBLESHOOTING.md) before editing or moving existing saves. A new `DATA_DIR` with the same ROM and no `IMPORT_SAV` starts a separate fresh game.

## Project map

| Path | Contents |
| --- | --- |
| `src/` | Discord commands, capture, arbitration, watcher, Node-to-Python interface |
| `worker/` | Local speech, libretro frontend, video encoding and save journal |
| `viewer/` | Live player and floating window |
| `scripts/` | Windows/Linux setup, runtime downloads and test cartridge |
| `tests/` | Parser, authorization, arbitration, voice and audiovisual pipeline tests |
| [Architecture](docs/ARCHITECTURE.md) | Data paths, control modes, failure behavior and future extensions |
| [Research](docs/RESEARCH.md) | Feasibility, existing projects, APIs, speech and hosting |
| [Testing](docs/TESTING.md) | Commands, test results and the live Discord acceptance checklist |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Voice, viewer, setup and save recovery |

Use a private voice channel and a separate test application for the first live session. `/pokemon status` shows voice, viewing, control and save status. The bot decodes audio only for opted-in, eligible people and runs the recognizer in memory. It stores game saves, with recent accepted commands and usernames held in memory when enabled.
