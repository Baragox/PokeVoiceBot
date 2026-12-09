"""The only process allowed to run the emulator or write the save journal."""
import argparse
import json
import os
import queue
import struct
import sys
import threading
import time
from pathlib import Path

from .core import BUTTONS, Core
from .media import Media
from .saves import Saves, sha256

MAX_HOLD_SECONDS = 10


def packet_writer():
    # Keep any output from a native dependency away from the protocol pipe.
    pipe = os.fdopen(os.dup(sys.stdout.fileno()), "wb", buffering=65536)
    sys.stdout.flush()
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

    def emit(kind, body):
        if kind == b"J":
            body = json.dumps(body, ensure_ascii=True).encode()
        pipe.write(struct.pack(">cI", kind, len(body)))
        pipe.write(body)
        pipe.flush()

    return emit


def read_commands(inbox):
    # A raw reader does not hold Python's buffered stdin lock during shutdown.
    with os.fdopen(0, "rb", buffering=0, closefd=False) as pipe:
        while line := pipe.readline():
            try:
                inbox.put_nowait(json.loads(line))
            except ValueError:
                continue
            except queue.Full:
                print("Emulator command pipe is full", file=sys.stderr)
                break
    inbox.put(None)


class InputSequence:
    def __init__(self, request, fps):
        buttons, count, seconds = (request["buttons"], request["repeat"], request["seconds"])
        rapid_tap = request.get("rapidTap", False)
        if not 1 <= len(buttons) <= 2 or any(button not in BUTTONS for button in buttons):
            raise ValueError("Invalid GBA button")
        if not isinstance(count, int) or not 1 <= count <= 5 or not 0.03 <= seconds <= MAX_HOLD_SECONDS:
            raise ValueError("Input duration or repeat count exceeds its bound")
        if count > 1 and seconds > 0.3:
            raise ValueError("Only short taps can repeat")
        if not isinstance(rapid_tap, bool) or (rapid_tap and (buttons != ["A"] or count != 1)):
            raise ValueError("Timed taps require one A button")
        self.id = request["id"]
        self.mask = sum(1 << BUTTONS[button] for button in set(buttons))
        duration_frames = max(2, round(seconds * fps))
        if rapid_tap:
            self.on = max(2, round(0.05 * fps))
            self.off = max(2, round(0.075 * fps))
            self.total = duration_frames + self.off
        else:
            self.on = duration_frames
            self.off = max(2, round(0.13 * fps))
            self.total = count * (self.on + self.off)
        self.frame = 0

    def next_mask(self):
        offset = self.frame
        self.frame += 1
        if offset >= self.total - self.off:
            return 0
        return self.mask if offset % (self.on + self.off) < self.on else 0


class Game:
    def __init__(self, core, saves, media, emit, interval):
        self.core = core
        self.saves = saves
        self.media = media
        self.emit = emit
        self.interval = interval
        self.paused = True
        self.finished = False
        self.active = None
        self.checkpoint_due = time.monotonic() + interval
        self.battery_due = time.monotonic() + 2
        self.last_sample = None
        self.save_error = None

    def checkpoint(self, battery=None):
        stamp = self.saves.checkpoint(self.core, battery)
        self.checkpoint_due = time.monotonic() + self.interval
        self.save_error = None
        self.emit(b"J", {"event": "saved", "time": stamp})
        return stamp

    def cancel(self):
        if self.active:
            self.emit(b"J", {"reply": self.active.id, "result": {"executed": False}})
            self.active = None

    def receive(self, request):
        result = None
        try:
            if request is None:
                self.cancel()
                if self.core.frame is not None:
                    self.checkpoint()
                self.finished = True
                return
            action = request["action"]
            if action == "input":
                if self.paused or self.active:
                    raise ValueError("Game is paused or busy")
                self.active = InputSequence(request, self.core.fps)
                return
            if action == "cancel":
                self.cancel()
            elif action == "paused":
                self.paused = bool(request["value"])
                if self.paused:
                    self.cancel()
            elif action == "save":
                result = self.checkpoint()
            elif action == "shutdown":
                self.cancel()
                if self.core.frame is not None:
                    self.checkpoint()
                self.finished = True
            else:
                raise ValueError("Unknown worker command")
            self.emit(b"J", {"reply": request["id"], "result": result})
        except (OSError, ValueError, KeyError, TypeError) as error:
            if request is None:
                raise
            self.emit(b"J", {"reply": request.get("id"), "error": str(error)})

    def frame(self):
        current = self.active
        screen, pcm = self.core.run(current.next_mask() if current else 0)
        self.media.push(screen, pcm)
        if current and current.frame == current.total:
            self.active = None
            self.emit(b"J", {"reply": current.id, "result": {"executed": True}})

    def periodic(self, now):
        if self.core.frame is None or (now < self.battery_due and now < self.checkpoint_due):
            return
        battery = self.core.battery()
        stable_change = battery != self.saves.last_battery and battery == self.last_sample
        self.last_sample = battery
        self.battery_due = now + 2
        if stable_change or now >= self.checkpoint_due:
            if self.active:
                # Snapshot at neutral input. Recheck after this sequence, including its release.
                self.battery_due = now + 0.2
                if now >= self.checkpoint_due:
                    self.checkpoint_due = now + 0.2
                return
            try:
                self.checkpoint(battery)
            except (OSError, ValueError) as error:
                if self.save_error != str(error):
                    self.save_error = str(error)
                    self.emit(b"J", {"event": "save-error", "error": self.save_error})
                self.checkpoint_due = now + min(10, self.interval)

    def run(self):
        inbox = queue.Queue(maxsize=32)
        threading.Thread(target=read_commands, args=(inbox,), daemon=True).start()
        period = 1 / self.core.fps
        deadline = time.monotonic()
        while not self.finished:
            delay = 0.2 if self.paused else max(0, deadline - time.monotonic())
            try:
                self.receive(inbox.get(timeout=delay))
            except queue.Empty:
                pass
            now = time.monotonic()
            if self.finished:
                break
            if self.paused:
                deadline = now
            elif now >= deadline:
                self.frame()
                deadline = max(deadline + period, now - period * 2)
            self.periodic(now)


def main():
    parser = argparse.ArgumentParser()
    for arg in ("core", "rom", "data"):
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument("--import-sav", type=Path)
    parser.add_argument("--interval", type=int, default=30)
    parser.add_argument("--keep", type=int, default=30)
    parser.add_argument("--battery-only", action="store_true")
    parser.add_argument("--mute", action="store_true")
    args = parser.parse_args()
    emit = packet_writer()
    saves = core = media = None
    try:
        rom = args.rom.resolve(strict=True)
        library = args.core.resolve(strict=True)
        if rom.suffix.lower() != ".gba" or not 192 <= rom.stat().st_size <= 32 * 1024 * 1024:
            raise ValueError("ROM_PATH must be a supplied, uncompressed GBA file up to 32 MiB")
        saves = Saves(args.data, sha256(rom), sha256(library), args.keep, not args.battery_only)
        core = Core(library, rom, saves.directory)
        source = saves.restore(core, args.import_sav)
        media = Media(core.fps, core.sample_rate, emit, not args.mute)
        game = Game(core, saves, media, emit, args.interval)
        emit(b"J", {"event": "ready", "rom": rom.stem, "core": core.version, "restored": source,
                    "lastSave": saves.last_save})
        game.run()
    except (Exception, KeyboardInterrupt) as error:
        if not isinstance(error, BrokenPipeError):
            print(f"Emulator: {type(error).__name__}: {error}", file=sys.stderr)
        try:
            emit(b"J", {"event": "fatal", "error": str(error)})
        except BrokenPipeError:
            pass
        return 1
    finally:
        try:
            if media and media.frame_count:
                media.close()
        finally:
            if core:
                core.close()
            if saves:
                saves.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
