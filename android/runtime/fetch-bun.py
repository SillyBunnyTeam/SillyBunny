#!/usr/bin/env python3
"""Bun runtime fetcher, ELF auditor, and stager for the SillyBunny Android APK.

Stages official first-party Android Bun binaries (bun-v1.4.5+ `bun-linux-aarch64-android.zip` and
`bun-linux-x64-android.zip`) in the format `RuntimePackagingPlugin` verifies:
    <output>/<abi>/libbun.so
    <output>/bun.json  ->  {"schema": 1, "version": "<version>",
                            "abis": {"<abi>": {"sha256": "<hex>", "size": <bytes>}},
                            "source": {...}}

Usage:
    fetch-bun.py --from-lock [--if-pinned] [--abi ABI]... [--offline] [--mirror-only] [--output DIR]
    fetch-bun.py --fetch-release VERSION [--abi ABI]... [--output DIR] [--expected-sha256 ABI=HEX]...
    fetch-bun.py --local ABI=PATH... --version VERSION [--output DIR]
    fetch-bun.py --audit ABI=PATH

--from-lock stages the Bun that android/runtime.lock pins (with --if-pinned, a lock that pins none stages nothing
and exits 0, so one command serves both locks). Each archive is read by its pinned SHA-256 from the
download cache that sources.py fills, from the input mirror first, and the extracted binary must match the pinned
SHA-256 and size. --fetch-release downloads an unpinned release instead and verifies every downloaded archive
against Bun's official `SHASUMS256.txt` (and any caller-supplied `--expected-sha256` pin). Archives are extracted
safely without traversal or symlinks, and the binary is audited against Android's 64-bit / 16 KB page-size /
Bionic ABI rules before anything is staged. Standard library only.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import stat
import struct
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent
BUN_OUT = ROOT / 'bun-out'
RUNTIME_LOCK = ROOT.parent / 'runtime.lock'
SOURCES_LOCK = ROOT / 'sources.lock'
CACHE = ROOT / 'cache' / 'sources'
DEFAULT_VERSION = '1.4.5'

_SPEC = importlib.util.spec_from_file_location('runtime_sources', ROOT / 'sources.py')
sources = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(sources)

SEMVER = re.compile(r'([0-9]+)\.([0-9]+)\.([0-9]+)\Z')
HASH = re.compile(r'[0-9a-f]{64}\Z')
RELEASE_BASE_URL = 'https://github.com/oven-sh/bun/releases/download'

# Supported 64-bit Android ABIs and their official Bun release archive names.
ABIS = {
    'arm64-v8a': {
        'machine': 183,
        'machineName': 'EM_AARCH64',
        'bits': 64,
        'interpreter': '/system/bin/linker64',
        'asset': 'bun-linux-aarch64-android.zip',
        'member': 'bun-linux-aarch64-android/bun',
    },
    'x86_64': {
        'machine': 62,
        'machineName': 'EM_X86_64',
        'bits': 64,
        'interpreter': '/system/bin/linker64',
        'asset': 'bun-linux-x64-android.zip',
        'member': 'bun-linux-x64-android/bun',
    },
}

PAGE = 0x4000
MAX_ANDROID_API = 29  # Must stay <= app minSdk (29) so the binary runs on Android 10+.
ALLOWED_NEEDED = {'libc.so', 'libm.so', 'libdl.so', 'liblog.so'}
MAX_ARCHIVE_BYTES = 160 * 1024 * 1024
MAX_BINARY_BYTES = 256 * 1024 * 1024

ET_DYN = 3
PT_LOAD, PT_DYNAMIC, PT_INTERP, PT_NOTE = 1, 2, 3, 4
PT_GNU_STACK, PT_GNU_RELRO = 0x6474E551, 0x6474E552
PF_X = 1
DT_NULL, DT_NEEDED, DT_STRTAB, DT_STRSZ, DT_TEXTREL, DT_FLAGS, DT_FLAGS_1 = 0, 1, 5, 10, 22, 30, 0x6FFFFFFB
DF_TEXTREL = 0x4
DF_1_PIE = 0x08000000

FILE = 'file'
BUN_OUT_LAYOUT = {'bun.json': FILE, **{abi: {'libbun.so': FILE} for abi in ABIS}}


class BunError(ValueError):
    def __init__(self, code, **details):
        super().__init__(code)
        self.code = code
        self.details = details


def fail(code, **details):
    raise BunError(code, **details)


def sha256_file(path):
    digest = hashlib.sha256()
    size = 0
    with Path(path).open('rb') as handle:
        while True:
            chunk = handle.read(1 << 20)
            if not chunk:
                break
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def check_output(output, layout):
    """Refuse to replace a directory that holds unexpected files or is an ancestor of cwd."""
    target = Path(output)
    resolved = target.resolve()
    cwd = Path.cwd().resolve()
    if resolved == cwd or resolved in cwd.parents or resolved == resolved.parent:
        fail('unsafe-output', path=str(target))
    if target.is_symlink():
        fail('unsafe-output', path=str(target))
    if not target.exists():
        return
    if not target.is_dir():
        fail('unsafe-output', path=str(target))

    def verify_dir(directory, spec):
        for entry in directory.iterdir():
            if entry.is_symlink() or entry.name not in spec:
                fail('unsafe-output', path=str(entry))
            expected = spec[entry.name]
            if expected == FILE:
                if not entry.is_file():
                    fail('unsafe-output', path=str(entry))
            else:
                if not entry.is_dir():
                    fail('unsafe-output', path=str(entry))
                verify_dir(entry, expected)

    verify_dir(target, layout)


def audit_elf(path, abi, max_api=MAX_ANDROID_API):
    """Audits one Android Bun ELF binary against 64-bit, 16 KB PT_LOAD, PIE, and Bionic rules."""
    if abi not in ABIS:
        fail('unsupported-abi', abi=abi)
    spec = ABIS[abi]
    binary = Path(path)
    if not binary.is_file() or binary.is_symlink():
        fail('missing-binary', path=str(binary))
    size = binary.stat().st_size
    if size < 64 or size > MAX_BINARY_BYTES:
        fail('invalid-binary-size', path=str(binary), size=size)

    data = binary.read_bytes()
    if data[:4] != b'\x7fELF':
        fail('not-elf', abi=abi)
    if data[4] != 2 or data[5] != 1:
        fail('elf-format', abi=abi, elfClass=data[4], endian=data[5])

    e_type, e_machine = struct.unpack_from('<HH', data, 16)
    if e_type != ET_DYN:
        fail('elf-not-dyn', abi=abi, type=e_type)
    if e_machine != spec['machine']:
        fail('elf-machine', abi=abi, found=e_machine, expected=spec['machine'])

    e_phoff, = struct.unpack_from('<Q', data, 32)
    e_phentsize, e_phnum = struct.unpack_from('<HH', data, 54)
    if e_phentsize < 56 or e_phoff + e_phentsize * e_phnum > len(data):
        fail('elf-phdr-bounds', abi=abi)

    loads = []
    interpreter = None
    dynamic_segment = None
    has_gnu_stack = False
    stack_executable = False
    has_relro = False
    android_apis = []

    for index in range(e_phnum):
        offset = e_phoff + index * e_phentsize
        p_type, p_flags, p_offset, p_vaddr, _p_paddr, p_filesz, p_memsz, p_align = struct.unpack_from('<IIQQQQQQ', data, offset)
        if p_type == PT_LOAD:
            if p_align < PAGE or (p_vaddr - p_offset) % p_align != 0:
                fail('elf-16kb-alignment', abi=abi, offset=p_offset, vaddr=p_vaddr, align=p_align)
            loads.append({'offset': p_offset, 'vaddr': p_vaddr, 'filesz': p_filesz, 'memsz': p_memsz, 'align': p_align})
        elif p_type == PT_INTERP:
            raw_interp = data[p_offset:p_offset + p_filesz].split(b'\x00', 1)[0]
            interpreter = raw_interp.decode('ascii', errors='replace')
        elif p_type == PT_DYNAMIC:
            dynamic_segment = (p_offset, p_filesz)
        elif p_type == PT_GNU_STACK:
            has_gnu_stack = True
            stack_executable = bool(p_flags & PF_X)
        elif p_type == PT_GNU_RELRO:
            has_relro = True
        elif p_type == PT_NOTE:
            pos = p_offset
            end = min(len(data), p_offset + p_filesz)
            while pos + 12 <= end:
                namesz, descsz, ntype = struct.unpack_from('<III', data, pos)
                pos += 12
                name_end = pos + namesz
                desc_start = (name_end + 3) & ~3
                desc_end = desc_start + descsz
                if desc_end > end:
                    break
                name = data[pos:name_end].rstrip(b'\x00')
                if name == b'Android' and ntype == 1 and descsz >= 4:
                    api, = struct.unpack_from('<I', data, desc_start)
                    android_apis.append(api)
                pos = (desc_end + 3) & ~3

    if not loads:
        fail('elf-no-loads', abi=abi)
    if interpreter != spec['interpreter']:
        fail('elf-interpreter', abi=abi, found=interpreter, expected=spec['interpreter'])
    if not has_gnu_stack or stack_executable:
        fail('elf-executable-stack', abi=abi, hasStack=has_gnu_stack, executable=stack_executable)
    if not android_apis or any(api < 21 or api > max_api for api in android_apis):
        fail('elf-android-api', abi=abi, api=android_apis, maxApi=max_api)
    if dynamic_segment is None:
        fail('elf-no-dynamic', abi=abi)

    def vaddr_to_offset(vaddr):
        for seg in loads:
            if seg['vaddr'] <= vaddr < seg['vaddr'] + seg['filesz']:
                return seg['offset'] + (vaddr - seg['vaddr'])
        return None

    dyn_off, dyn_sz = dynamic_segment
    needed_offsets = []
    strtab_vaddr = None
    strtab_size = 0
    has_textrel = False
    flags_1 = 0

    for pos in range(dyn_off, min(len(data), dyn_off + dyn_sz) - 15, 16):
        d_tag, d_val = struct.unpack_from('<qQ', data, pos)
        if d_tag == DT_NULL:
            break
        if d_tag == DT_NEEDED:
            needed_offsets.append(d_val)
        elif d_tag == DT_STRTAB:
            strtab_vaddr = d_val
        elif d_tag == DT_STRSZ:
            strtab_size = d_val
        elif d_tag == DT_TEXTREL:
            has_textrel = True
        elif d_tag == DT_FLAGS and (d_val & DF_TEXTREL):
            has_textrel = True
        elif d_tag == DT_FLAGS_1:
            flags_1 = d_val

    if has_textrel:
        fail('elf-textrel', abi=abi)
    if not (flags_1 & DF_1_PIE):
        fail('elf-not-pie', abi=abi, flags1=flags_1)
    if strtab_vaddr is None or strtab_size <= 0:
        fail('elf-no-strtab', abi=abi)

    strtab_off = vaddr_to_offset(strtab_vaddr)
    if strtab_off is None or strtab_off + strtab_size > len(data):
        fail('elf-strtab-bounds', abi=abi)
    strtab = data[strtab_off:strtab_off + strtab_size]

    needed = []
    for name_off in needed_offsets:
        if name_off >= len(strtab):
            fail('elf-needed-bounds', abi=abi)
        raw_name = strtab[name_off:].split(b'\x00', 1)[0].decode('ascii', errors='replace')
        needed.append(raw_name)

    disallowed = sorted(set(needed) - ALLOWED_NEEDED)
    if disallowed:
        fail('elf-disallowed-needed', abi=abi, disallowed=disallowed, needed=needed)

    digest, _ = sha256_file(binary)
    return {
        'abi': abi,
        'androidApi': android_apis[0],
        'hasRelro': has_relro,
        'interpreter': interpreter,
        'loadAlignMin': min(seg['align'] for seg in loads),
        'needed': sorted(needed),
        'pie': True,
        'sha256': digest,
        'size': size,
    }


def parse_shasums(text):
    """Parses Bun's SHASUMS256.txt (`<sha256>  <filename>` or `<sha256> <filename>`)."""
    sums = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        parts = stripped.split()
        if len(parts) != 2:
            continue
        digest, name = parts[0].lower(), parts[1].lstrip('*')
        if HASH.match(digest):
            sums[name] = digest
    return sums


def download_file(url, dest, max_bytes):
    request = urllib.request.Request(url, headers={'User-Agent': 'SillyBunny-Android-Runtime-Fetcher/1'})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            digest = hashlib.sha256()
            written = 0
            with Path(dest).open('wb') as out:
                while True:
                    chunk = response.read(1 << 16)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > max_bytes:
                        fail('download-too-large', url=url, limit=max_bytes)
                    digest.update(chunk)
                    out.write(chunk)
            return digest.hexdigest(), written
    except urllib.error.URLError as error:
        fail('download-failed', url=url, reason=str(error))


def extract_bun_from_zip(archive_path, member_name, dest_path):
    with zipfile.ZipFile(archive_path, 'r') as zf:
        infos = [info for info in zf.infolist() if not info.is_dir()]
        matches = [info for info in infos if info.filename == member_name]
        if len(matches) != 1:
            fail('unexpected-zip-layout', expected=member_name, entries=[i.filename for i in infos])
        info = matches[0]
        # Refuse symlinks (Unix mode 0120000) or oversized binaries.
        unix_mode = (info.external_attr >> 16) & 0o170000
        if unix_mode == stat.S_IFLNK:
            fail('zip-symlink', member=member_name)
        if info.file_size <= 0 or info.file_size > MAX_BINARY_BYTES:
            fail('invalid-binary-size', member=member_name, size=info.file_size)
        dest = Path(dest_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info, 'r') as src, dest.open('wb') as dst:
            shutil.copyfileobj(src, dst, length=1 << 20)
        os.chmod(dest, 0o755)
    return dest


def write_bun_out(output, version, staged_files, source):
    """Atomically replaces `<output>` with `<abi>/libbun.so` and `bun.json`."""
    check_output(output, BUN_OUT_LAYOUT)
    target = Path(output)
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix='.bun-out-staging-', dir=target.parent))
    try:
        abi_records = {}
        for abi, binary in sorted(staged_files.items()):
            audit = audit_elf(binary, abi)
            dest = staging / abi / 'libbun.so'
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(binary, dest)
            abi_records[abi] = {'sha256': audit['sha256'], 'size': audit['size']}
        manifest = {
            'schema': 1,
            'version': version,
            'abis': abi_records,
            'source': source,
        }
        (staging / 'bun.json').write_text(json.dumps(manifest, indent=4, sort_keys=True) + '\n', encoding='utf-8')
        backup = None
        if target.exists():
            backup = target.parent / f'.bun-out-old-{os.getpid()}'
            if backup.exists():
                shutil.rmtree(backup)
            target.rename(backup)
        try:
            staging.rename(target)
        except OSError:
            if backup and backup.exists():
                backup.rename(target)
            raise
        if backup and backup.exists():
            shutil.rmtree(backup)
        return abi_records
    except Exception:
        if staging.exists():
            shutil.rmtree(staging)
        raise


def fetch_release(version, abis, output, expected_sha256=None, base_url=RELEASE_BASE_URL):
    if not SEMVER.match(version):
        fail('invalid-version', version=version)
    expected_sha256 = expected_sha256 or {}
    tag = f'bun-v{version}'
    with tempfile.TemporaryDirectory(prefix='bun-fetch-') as work_str:
        work = Path(work_str)
        shasums_url = f'{base_url}/{tag}/SHASUMS256.txt'
        shasums_path = work / 'SHASUMS256.txt'
        download_file(shasums_url, shasums_path, max_bytes=1024 * 1024)
        sums = parse_shasums(shasums_path.read_text(encoding='utf-8'))

        staged_files = {}
        archives_meta = {}
        for abi in sorted(set(abis)):
            spec = ABIS[abi]
            asset = spec['asset']
            expected = sums.get(asset)
            if not expected:
                fail('missing-shasum', asset=asset, tag=tag)
            if abi in expected_sha256 and expected_sha256[abi].lower() != expected:
                fail('pinned-sha256-mismatch', abi=abi, expected=expected_sha256[abi], shasums=expected)
            archive_url = f'{base_url}/{tag}/{asset}'
            archive_path = work / asset
            actual_sha, archive_size = download_file(archive_url, archive_path, max_bytes=MAX_ARCHIVE_BYTES)
            if actual_sha != expected:
                fail('archive-sha256-mismatch', asset=asset, expected=expected, actual=actual_sha)
            extracted = extract_bun_from_zip(archive_path, spec['member'], work / abi / 'bun')
            staged_files[abi] = extracted
            archives_meta[abi] = {
                'asset': asset,
                'sha256': actual_sha,
                'size': archive_size,
                'url': archive_url,
            }

        source = {
            'kind': 'github-release',
            'repository': 'https://github.com/oven-sh/bun',
            'tag': tag,
            'archives': archives_meta,
        }
        records = write_bun_out(output, version, staged_files, source)
        return records, source


def fetch_from_lock(abis, output, runtime_lock=RUNTIME_LOCK, sources_lock=SOURCES_LOCK, cache=CACHE,
                    offline=False, mirror_only=False):
    """Stages the Bun that runtime.lock pins. Both locks are validated as a pair first, then every archive is read by
    its pinned SHA-256 (the input mirror first, then the origin, unless offline) and the binary inside it must have
    the pinned SHA-256 and size."""
    runtime = sources.load_json(runtime_lock)
    lock = sources.load_json(sources_lock)
    sources.validate_sources(lock, runtime, sources.digest(runtime_lock))
    pin = runtime['bun']
    if pin is None:
        fail('bun-unpinned')
    if mirror_only and 'mirror' not in runtime:
        fail('mirror-unset')
    selected = sorted(set(abis))
    for abi in selected:
        if abi not in pin['archives']:
            fail('abi-not-pinned', abi=abi)
    store = sources.Cache(Path(cache) / 'objects', offline, mirror=runtime.get('mirror', {}).get('repository'),
                          mirror_only=mirror_only)
    with tempfile.TemporaryDirectory(prefix='bun-lock-') as work_str:
        work = Path(work_str)
        staged_files = {}
        archives_meta = {}
        for abi in selected:
            archive = pin['archives'][abi]
            origin = lock['bun']['archives'][abi]
            path = store.get(origin['url'], origin['sha256'])
            if path.stat().st_size != archive['size']:
                fail('archive-size-mismatch', abi=abi, expected=archive['size'], actual=path.stat().st_size)
            extracted = extract_bun_from_zip(path, archive['member'], work / abi / 'bun')
            digest, size = sha256_file(extracted)
            if digest != archive['binarySha256']:
                fail('binary-sha256-mismatch', abi=abi, expected=archive['binarySha256'], actual=digest)
            if size != archive['binarySize']:
                fail('binary-size-mismatch', abi=abi, expected=archive['binarySize'], actual=size)
            staged_files[abi] = extracted
            archives_meta[abi] = {**archive, 'url': origin['url']}
        source = {
            'kind': 'lock',
            'repository': pin['source']['repository'],
            'tag': pin['source']['tag'],
            'commit': pin['source']['commit'],
            'webkit': dict(pin['source']['webkit']),
            'archives': archives_meta,
        }
        records = write_bun_out(output, pin['version'], staged_files, source)
        return records, source


def abi_value(value):
    abi, sep, raw = value.partition('=')
    if not sep or abi not in ABIS or not raw:
        raise argparse.ArgumentTypeError('expected ABI=VALUE where ABI is arm64-v8a or x86_64')
    return abi, raw


def main(arguments=None):
    parser = argparse.ArgumentParser(description='Audit and stage optional Android Bun runtime binaries.')
    parser.add_argument('--output', type=Path, default=BUN_OUT, help='Output directory (default: android/runtime/bun-out).')
    parser.add_argument('--version', default=DEFAULT_VERSION, help=f'Bun semver for --local (default: {DEFAULT_VERSION}).')
    parser.add_argument('--abi', action='append', choices=sorted(ABIS), help='ABI to stage with --from-lock or --fetch-release (repeatable; default: arm64-v8a).')
    parser.add_argument('--expected-sha256', action='append', type=abi_value, help='Optional archive SHA-256 pin as ABI=HEX.')
    parser.add_argument('--offline', action='store_true', help='With --from-lock: never download; read only archives that are already in the cache.')
    parser.add_argument('--mirror-only', action='store_true', help='With --from-lock: read archives only from the GHCR mirror that runtime.lock names, never from their origin.')
    parser.add_argument('--if-pinned', action='store_true', help='With --from-lock: stage nothing, and succeed, when runtime.lock pins no Bun.')
    parser.add_argument('--runtime-lock', type=Path, default=RUNTIME_LOCK, help='With --from-lock: use this path for runtime.lock instead of android/runtime.lock.')
    parser.add_argument('--sources-lock', type=Path, default=SOURCES_LOCK, help='With --from-lock: use this path for sources.lock instead of android/runtime/sources.lock.')
    parser.add_argument('--cache', type=Path, default=CACHE, help='With --from-lock: use this directory as the download cache instead of android/runtime/cache/sources.')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--from-lock', action='store_true', help='Stage the Bun that android/runtime.lock pins, from the download cache and the input mirror.')
    mode.add_argument('--fetch-release', metavar='VERSION', help='Download and verify official bun-vVERSION Android zip(s).')
    mode.add_argument('--local', action='append', type=abi_value, help='Stage local Android bun binary as ABI=PATH (repeatable).')
    mode.add_argument('--audit', type=abi_value, help='Audit one Android bun binary as ABI=PATH.')
    args = parser.parse_args(arguments)
    if not args.from_lock and (args.offline or args.mirror_only or args.if_pinned):
        parser.error('--offline, --mirror-only and --if-pinned need --from-lock')
    if args.from_lock and args.expected_sha256:
        parser.error('--expected-sha256 cannot be used with --from-lock: the lock pins every digest')
    if args.offline and args.mirror_only:
        parser.error('--offline and --mirror-only cannot be combined')

    if args.audit:
        abi, binary_path = args.audit
        print(json.dumps(audit_elf(binary_path, abi), sort_keys=True))
        return

    if args.local:
        if not SEMVER.match(args.version):
            fail('invalid-version', version=args.version)
        locals_map = {abi: Path(p) for abi, p in args.local}
        if len(locals_map) != len(args.local):
            fail('duplicate-abi')
        source = {'kind': 'local'}
        records = write_bun_out(args.output, args.version, locals_map, source)
        print(json.dumps({'output': str(args.output), 'version': args.version, 'abis': records, 'source': 'local'}, sort_keys=True))
        return

    selected = sorted(set(args.abi or ['arm64-v8a']))
    if args.from_lock:
        if args.if_pinned and sources.load_json(args.runtime_lock)['bun'] is None:
            print(json.dumps({'output': str(args.output), 'version': None, 'abis': {}, 'source': None}, sort_keys=True))
            return
        records, source = fetch_from_lock(selected, args.output, args.runtime_lock, args.sources_lock, args.cache,
                                          args.offline, args.mirror_only)
        version = source['tag'].removeprefix('bun-v')
        print(json.dumps({'output': str(args.output), 'version': version, 'abis': records, 'source': source['kind']}, sort_keys=True))
        return
    pins = {}
    for abi, hex_digest in (args.expected_sha256 or []):
        if not HASH.match(hex_digest.lower()):
            fail('invalid-sha256', abi=abi, sha256=hex_digest)
        pins[abi] = hex_digest.lower()
    records, source = fetch_release(args.fetch_release, selected, args.output, expected_sha256=pins)
    print(json.dumps({'output': str(args.output), 'version': args.fetch_release, 'abis': records, 'source': source['kind']}, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (BunError, sources.SourceError) as error:
        print('fetch-bun.py failed:', file=sys.stderr)
        print(json.dumps({'code': error.code, **error.details}, sort_keys=True, default=str), file=sys.stderr)
        sys.exit(1)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        print('fetch-bun.py failed:', file=sys.stderr)
        print(json.dumps({'code': type(error).__name__, 'message': str(error)}, sort_keys=True), file=sys.stderr)
        sys.exit(1)
