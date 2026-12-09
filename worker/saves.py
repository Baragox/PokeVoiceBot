"""The per-ROM journal stores in-game SRAM and an optional same-frame state."""
import datetime as dt
import hashlib
import json
import os
import sys
import tempfile
import time
import zipfile

import portalocker


def sha256(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def atomic_write(target, write):
    fd, name = tempfile.mkstemp(prefix=".writing-", dir=target.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            write(handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, target)
        if os.name != "nt":
            directory = os.open(target.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if os.path.exists(name):
            os.unlink(name)


class Saves:
    def __init__(self, folder, rom_hash, core_hash, keep, states):
        self.directory = folder / rom_hash
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = portalocker.Lock(self.directory / "session.lock", timeout=0)
        try:
            self.lock.acquire()
        except portalocker.exceptions.LockException as error:
            raise ValueError("This ROM's data directory is already in use by another process") from error
        self.rom_hash = rom_hash
        self.core_hash = core_hash
        self.keep = keep
        self.states = states
        self.last_save = None
        self.last_battery = b""
        generations = self.generations()
        latest = generations[0].stem.removeprefix("checkpoint-") if generations else ""
        self.generation = int(latest) if latest.isdecimal() else 0

    def generations(self):
        return sorted(self.directory.glob("checkpoint-*.zip"), reverse=True)

    def restore(self, core, import_path):
        generations = self.generations()
        for path in generations:
            try:
                with zipfile.ZipFile(path) as archive:
                    for entry in archive.infolist():
                        if entry.file_size > 8 * 1024 * 1024:
                            raise ValueError("Oversized checkpoint entry")
                    meta = json.loads(archive.read("info.json"))
                    if meta["rom"] != self.rom_hash or meta["version"] != 1:
                        raise ValueError("Checkpoint identity mismatch")
                    battery = archive.read("game.sav")
                    state = archive.read("state.bin")
                if not battery and not state:
                    raise ValueError("Empty checkpoint")
                # Use the battery even when a build change makes the state incompatible.
                core.load_battery(battery)
                loaded_state = self.states and meta["core"] == self.core_hash and core.load_state(state)
                if battery:
                    core.load_battery(battery)
                if not loaded_state and not battery:
                    raise ValueError("State is unavailable and checkpoint has no battery save")
                self.last_save = meta["time"]
                self.last_battery = battery
                return "state" if loaded_state else "battery"
            except (OSError, ValueError, KeyError, TypeError, RuntimeError, zipfile.BadZipFile) as error:
                print(f"Recovery skipped {path.name}: {error}", file=sys.stderr)
        battery_path = self.directory / "game.sav"
        if battery_path.is_file():
            self.last_battery = battery_path.read_bytes()
            if not self.last_battery:
                raise ValueError("The existing battery save is empty")
            core.load_battery(self.last_battery)
            return "battery"
        if generations:
            raise ValueError("Existing checkpoint files could not be recovered. Preserve the directory for repair.")
        if import_path:
            self.last_battery = import_path.read_bytes()
            if not self.last_battery:
                raise ValueError("The supplied import save is empty")
            core.load_battery(self.last_battery)
            return "import"
        self.last_battery = core.battery()
        return "fresh"

    def checkpoint(self, core, battery=None):
        battery = core.battery() if battery is None else battery
        state = core.save_state() if self.states else b""
        if not battery and not state:
            raise ValueError("The core has no save data yet")
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        metadata = {"version": 1, "rom": self.rom_hash, "core": self.core_hash, "time": stamp}
        self.generation = max(time.time_ns(), self.generation + 1)
        generation = self.directory / f"checkpoint-{self.generation:020d}.zip"

        def write_checkpoint(handle):
            with zipfile.ZipFile(handle, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
                archive.writestr("info.json", json.dumps(metadata))
                archive.writestr("game.sav", battery)
                archive.writestr("state.bin", state)

        atomic_write(generation, write_checkpoint)
        self.last_save = stamp
        self.last_battery = battery
        # Every generation is self-contained. This second file is a cartridge-save export.
        if battery:
            exported = self.directory / "game.sav"
            try:
                if not exported.exists() or exported.read_bytes() != battery:
                    atomic_write(exported, lambda handle: handle.write(battery))
            except OSError as error:
                print(f"Checkpoint committed, but game.sav export failed: {error}", file=sys.stderr)
        for old in self.generations()[self.keep:]:
            try:
                old.unlink()
            except OSError as error:
                print(f"Could not retire {old.name}: {error}", file=sys.stderr)
        return stamp

    def close(self):
        self.lock.release()
