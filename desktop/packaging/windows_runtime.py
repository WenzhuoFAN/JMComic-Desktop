"""Build the self-contained Windows x64 engine on any host with Python and pip.

Run with --check PATH to recheck the packaged resources/engine directory.
On Windows, verification also launches the embedded interpreter.
"""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "build/windows-cache"
DEST = ROOT / "build/windows-python"

# https://www.python.org/downloads/release/python-31411/
VERSION = "3.14.11"
EMBED = f"python-{VERSION}-embed-amd64.zip"
EMBED_SHA = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
PATHS = "python314.zip\n.\nLib/site-packages\n"

# Exact Windows wheels, including transitive dependencies. Only pefile is
# imported on the build host. It is not distributed with the application.
PEFILE = "pefile-2024.8.26-py3-none-any.whl"
WHEELS = {
    PEFILE: "76f8b485dcd3b1bb8166f1128d395fa3d87af26360c2358fb75b80019b957c6f",
    "certifi-2026.11.20-py3-none-any.whl": "7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f",
    "cffi-2.1.1-cp314-cp314-win_amd64.whl": "3222ba5d678f80a030e6afbcc33dc1ae5cb45facabb61cee2c7016b8432fde48",
    "curl_cffi-0.17.1-cp310-abi3-win_amd64.whl": "ee47c4c8ae6a5e5893f99008648a6f1cc744ba5d8a42526395597775de589dd6",
    "pillow-13.0.0-cp314-cp314-win_amd64.whl": "f7cbb7a64e7ec664775195e4f81923bc8a93d9451b963f844e59118f63147a7a",
    "pycparser-3.12-py3-none-any.whl": "a076f3f489b39b43ed13563a1dafe42447445bec2e294154ec5c57fcdda4c85e",
    "pycryptodome-4.8.0-cp39-abi3-win_amd64.whl": "c8898b32d09d64b8101f02092f398e4754436a979c3d2a7897cfa8af2bccf008",
    "pyyaml-6.0.5-cp314-cp314-win_amd64.whl": "141dbb7ddd9207ca020721adc8e4ab8ace1e05303a9c92d0d22f1a40201d30e1",
}


def valid(name, digest):
    file = CACHE / name
    return file.is_file() and hashlib.sha256(file.read_bytes()).hexdigest() == digest


def fetch():
    CACHE.mkdir(parents=True, exist_ok=True)
    if not valid(EMBED, EMBED_SHA):
        with urlopen(f"https://www.python.org/ftp/python/{VERSION}/{EMBED}", timeout=90) as response:
            (CACHE / EMBED).write_bytes(response.read())
        if not valid(EMBED, EMBED_SHA):
            raise ValueError(f"Checksum mismatch: {EMBED}")

    if not all(valid(name, digest) for name, digest in WHEELS.items()):
        pins = CACHE / "windows-requirements.txt"
        pins.write_text("".join(
            f"{name.split('-')[0]}=={name.split('-')[1]} --hash=sha256:{digest}\n"
            for name, digest in WHEELS.items()
        ), encoding="ascii")
        subprocess.run([
            sys.executable, "-m", "pip", "download", "--dest", str(CACHE),
            "--platform=win_amd64", "--implementation=cp", "--python-version=3.14",
            "--abi=cp314", "--only-binary=:all:", "--require-hashes", "-r", str(pins),
        ], check=True)
        for name, digest in WHEELS.items():
            if not valid(name, digest):
                raise ValueError(f"Missing or incorrect wheel: {name}")


def check_binaries(runtime):
    sys.path.insert(0, str(CACHE / PEFILE))
    import pefile

    system = set("""
        advapi32.dll bcrypt.dll crypt32.dll gdi32.dll iphlpapi.dll kernel32.dll
        normaliz.dll ole32.dll oleaut32.dll propsys.dll psapi.dll rpcrt4.dll
        user32.dll version.dll winmm.dll ws2_32.dll
    """.split())
    directories = [pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_" + entry]
                   for entry in ("IMPORT", "DELAY_IMPORT", "EXPORT")]
    exports = {}
    dependencies = []
    files = [p for p in runtime.rglob("*") if p.suffix.lower() in {".pyd", ".exe", ".dll"}]
    for file in files:
        with pefile.PE(str(file), fast_load=True) as pe:
            if pe.FILE_HEADER.Machine != 0x8664 or pe.OPTIONAL_HEADER.Magic != 0x20B:
                raise ValueError(f"Expected x64 PE32+: {file}")
            pe.parse_data_directories(directories=directories)
            if file.suffix.lower() == ".dll":
                exports[file.name.lower()] = {s.name for s in pe.DIRECTORY_ENTRY_EXPORT.symbols}
            for table in ("DIRECTORY_ENTRY_IMPORT", "DIRECTORY_ENTRY_DELAY_IMPORT"):
                for entry in getattr(pe, table, ()):
                    dll = entry.dll.decode("ascii").lower()
                    if dll not in system and not dll.startswith("api-ms-win-"):
                        dependencies.append((file, dll, {s.name for s in entry.imports}))

    for file, dll, names in dependencies:
        if dll not in exports or not names <= exports[dll]:
            raise ValueError(f"Missing or incompatible DLL: {file.name} -> {dll}")
    print(f"Verified {len(files)} x64 binaries and {len(dependencies)} bundled DLL links")


def check(runtime, packaged=False):
    source_worker = ROOT / "desktop/engine/worker.py"
    worker = runtime / "worker.py" if packaged else source_worker
    if packaged and worker.read_bytes() != source_worker.read_bytes():
        raise ValueError("Packaged worker differs from source")
    if (runtime / "python314._pth").read_text("ascii") != PATHS:
        raise ValueError("Unexpected embedded Python search path")

    # Compare the installed files to the pinned archives. This also catches
    # missing certificates, licenses and DLLs skipped by packaging filters.
    packages = runtime / "Lib/site-packages"
    for name in [EMBED, *WHEELS]:
        if name == PEFILE:
            continue
        base = runtime if name == EMBED else packages
        with ZipFile(CACHE / name) as archive:
            for member in archive.infolist():
                if member.is_dir() or member.filename == "python314._pth":
                    continue
                target = base / member.filename
                if target.read_bytes() != archive.read(member):
                    raise ValueError(f"Installed file differs from {name}: {target}")

    for source in (ROOT / "src/jmcomic").rglob("*.py"):
        if (packages / source.relative_to(ROOT / "src")).read_bytes() != source.read_bytes():
            raise ValueError(f"Outdated jmcomic source: {source}")
    if (runtime / "LICENSE-jmcomic.txt").read_bytes() != (ROOT / "LICENSE").read_bytes():
        raise ValueError("Incorrect jmcomic license")
    check_binaries(runtime)
    if os.name == "nt":
        subprocess.run([str(runtime / "python.exe"), "-B", "-X", "utf8",
                        str(worker), "--self-test"], cwd=runtime, check=True)


def build():
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        runtime = Path(temp) / "engine"
        with ZipFile(CACHE / EMBED) as archive:
            archive.extractall(runtime)
        (runtime / "python314._pth").write_text(PATHS, encoding="ascii")
        packages = runtime / "Lib/site-packages"
        for name in WHEELS:
            if name != PEFILE:
                with ZipFile(CACHE / name) as archive:
                    archive.extractall(packages)
        shutil.copytree(ROOT / "src/jmcomic", packages / "jmcomic",
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store"))
        shutil.copyfile(ROOT / "LICENSE", runtime / "LICENSE-jmcomic.txt")
        check(runtime)
        if DEST.exists():
            shutil.rmtree(DEST)
        runtime.rename(DEST)
    print(f"Built CPython {VERSION} (win_amd64): {DEST}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", type=Path, help="Verify an existing Windows engine directory")
    args = parser.parse_args()
    fetch()
    if args.check:
        check(args.check.resolve(), packaged=True)
    else:
        build()
