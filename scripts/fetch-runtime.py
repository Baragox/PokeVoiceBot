"""Install the official Vosk model and the Libretro-hosted mGBA binary locally."""
import argparse
import hashlib
import platform
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

VOSK_NAME = "vosk-model-small-en-us-0.15"
VOSK_SOURCE = "https://alphacephei.com/vosk/models/" + VOSK_NAME + ".zip"
VOSK_SHA256 = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"


def fetch(url, local):
    print(f"Downloading {url}", flush=True)
    with urllib.request.urlopen(url, timeout=60) as response, local.open("wb") as output:
        shutil.copyfileobj(response, output)
    with local.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def install_model(folder, work):
    model = folder / VOSK_NAME
    if model.is_dir():
        return
    archive = work / "vosk.zip"
    if fetch(VOSK_SOURCE, archive) != VOSK_SHA256:
        raise ValueError("Vosk archive does not match the tested model checksum")
    with zipfile.ZipFile(archive) as bundle:
        for name in bundle.namelist():
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts or "\\" in name or path.parts[0] != VOSK_NAME:
                raise ValueError("Unexpected Vosk archive layout")
        bundle.extractall(work)
    shutil.move(work / VOSK_NAME, model)


def install_core(folder, work):
    system = platform.system()
    if system not in ("Windows", "Linux") or platform.machine().lower() not in ("amd64", "x86_64"):
        raise ValueError("Use RetroArch's mGBA core downloader or a trusted manual installation on this platform")
    extension = "dll" if system == "Windows" else "so"
    name = f"mgba_libretro.{extension}"
    local = folder / name
    if local.exists():
        return
    archive = work / "mgba.zip"
    url = f"https://buildbot.libretro.com/nightly/{system.lower()}/x86_64/latest/{name}.zip"
    digest = fetch(url, archive)
    with zipfile.ZipFile(archive) as bundle, bundle.open(name) as source, (work / name).open("wb") as dest:
        shutil.copyfileobj(source, dest)
    shutil.move(work / name, local)
    print(f"mGBA archive SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", type=Path, default=Path("assets"))
    parser.add_argument("--only", choices=("core", "model"))
    args = parser.parse_args()
    args.dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".runtime-", dir=args.dir) as temp:
        work = Path(temp)
        if args.only != "model":
            install_core(args.dir, work)
        if args.only != "core":
            install_model(args.dir, work)
    print(f"Runtime assets are ready in {args.dir}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print(f"Runtime setup failed: {error}", file=sys.stderr)
        sys.exit(1)
