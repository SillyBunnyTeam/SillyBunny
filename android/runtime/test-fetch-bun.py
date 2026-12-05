#!/usr/bin/env python3
"""Unit tests for android/runtime/fetch-bun.py."""
import hashlib
import importlib.util
import json
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('fetch_bun', ROOT / 'fetch-bun.py')
fetch_bun = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fetch_bun)
SOURCES_SPEC = importlib.util.spec_from_file_location('runtime_sources', ROOT / 'sources.py')
sources = importlib.util.module_from_spec(SOURCES_SPEC)
SOURCES_SPEC.loader.exec_module(sources)


def build_synthetic_android_elf(
    *,
    machine=183,
    elf_class=2,
    e_type=3,
    interpreter=b'/system/bin/linker64\x00',
    load_align=0x4000,
    load_vaddr_delta=0,
    stack_flags=6,
    android_api=28,
    needed=(b'libc.so', b'libm.so', b'libdl.so'),
    flags_1=0x08000000,
    textrel=False,
):
    """Builds a minimal valid little-endian ELF64 binary for exercising fetch-bun.py's ELF auditor."""
    phnum = 5  # INTERP, LOAD, DYNAMIC, GNU_STACK, NOTE
    ehdr_size = 64
    phdr_size = 56
    interp_off = ehdr_size + phnum * phdr_size
    note_off = (interp_off + len(interpreter) + 7) & ~7

    # Android NT_VERSION note: namesz=8 ("Android\0"), descsz=4 (api), type=1.
    note = struct.pack('<III', 8, 4, 1) + b'Android\x00' + struct.pack('<I', android_api)
    strtab_off = (note_off + len(note) + 7) & ~7

    strtab = bytearray(b'\x00')
    needed_offs = []
    for lib in needed:
        needed_offs.append(len(strtab))
        strtab.extend(lib + b'\x00')

    dyn_off = (strtab_off + len(strtab) + 7) & ~7
    dyn_entries = [(fetch_bun.DT_NEEDED, off) for off in needed_offs]
    dyn_entries.append((fetch_bun.DT_STRTAB, strtab_off))
    dyn_entries.append((fetch_bun.DT_STRSZ, len(strtab)))
    dyn_entries.append((fetch_bun.DT_FLAGS_1, flags_1))
    if textrel:
        dyn_entries.append((fetch_bun.DT_TEXTREL, 0))
    dyn_entries.append((fetch_bun.DT_NULL, 0))
    dyn_bytes = b''.join(struct.pack('<qQ', tag, val) for tag, val in dyn_entries)

    total_size = dyn_off + len(dyn_bytes)
    buf = bytearray(total_size)

    # ELF64 header
    buf[0:4] = b'\x7fELF'
    buf[4] = elf_class
    buf[5] = 1  # little endian
    buf[6] = 1
    struct.pack_into('<HHIQQQIHHHHHH', buf, 16, e_type, machine, 1, 0, ehdr_size, 0, 0, ehdr_size, phdr_size, phnum, 0, 0, 0)

    def write_phdr(idx, p_type, p_flags, p_offset, p_vaddr, p_filesz, p_memsz, p_align):
        struct.pack_into(
            '<IIQQQQQQ',
            buf,
            ehdr_size + idx * phdr_size,
            p_type,
            p_flags,
            p_offset,
            p_vaddr,
            p_vaddr,
            p_filesz,
            p_memsz,
            p_align,
        )

    write_phdr(0, fetch_bun.PT_INTERP, 4, interp_off, interp_off, len(interpreter), len(interpreter), 1)
    write_phdr(1, fetch_bun.PT_LOAD, 5, 0, load_vaddr_delta, total_size, total_size, load_align)
    write_phdr(2, fetch_bun.PT_DYNAMIC, 6, dyn_off, dyn_off, len(dyn_bytes), len(dyn_bytes), 8)
    write_phdr(3, fetch_bun.PT_GNU_STACK, stack_flags, 0, 0, 0, 0, 0)
    write_phdr(4, fetch_bun.PT_NOTE, 4, note_off, note_off, len(note), len(note), 4)

    buf[interp_off:interp_off + len(interpreter)] = interpreter
    buf[note_off:note_off + len(note)] = note
    buf[strtab_off:strtab_off + len(strtab)] = strtab
    buf[dyn_off:dyn_off + len(dyn_bytes)] = dyn_bytes
    return bytes(buf)


class FetchBunTests(unittest.TestCase):
    def test_release_archive_names_agree_with_the_ones_the_lock_validator_requires(self):
        self.assertEqual(set(fetch_bun.ABIS), set(sources.BUN_ARCHIVES))
        for abi, spec in sources.BUN_ARCHIVES.items():
            self.assertEqual({'asset': fetch_bun.ABIS[abi]['asset'], 'member': fetch_bun.ABIS[abi]['member']}, spec)
        self.assertEqual(fetch_bun.MAX_BINARY_BYTES, sources.BUN_MAX_BINARY_BYTES)

    def test_committed_locks_pin_a_bun_that_the_validator_accepts(self):
        runtime = sources.load_json(ROOT.parent / 'runtime.lock')
        lock = sources.load_json(ROOT / 'sources.lock')
        sources.validate_sources(lock, runtime, sources.digest(ROOT.parent / 'runtime.lock'))
        self.assertEqual(runtime['bun']['version'], fetch_bun.DEFAULT_VERSION)

    def test_audit_accepts_valid_16kb_aligned_android_arm64_and_x64_elfs(self):
        with tempfile.TemporaryDirectory() as tmp:
            arm64 = Path(tmp) / 'bun-arm64'
            arm64.write_bytes(build_synthetic_android_elf(machine=183, android_api=28))
            result = fetch_bun.audit_elf(arm64, 'arm64-v8a')
            self.assertEqual(result['abi'], 'arm64-v8a')
            self.assertEqual(result['androidApi'], 28)
            self.assertEqual(result['loadAlignMin'], 0x4000)
            self.assertEqual(result['needed'], ['libc.so', 'libdl.so', 'libm.so'])

            x64 = Path(tmp) / 'bun-x64'
            x64.write_bytes(build_synthetic_android_elf(machine=62, android_api=29))
            result_x64 = fetch_bun.audit_elf(x64, 'x86_64')
            self.assertEqual(result_x64['abi'], 'x86_64')
            self.assertEqual(result_x64['androidApi'], 29)

    def test_audit_rejects_4kb_alignment_disallowed_needed_api30_and_non_pie(self):
        cases = [
            ('elf-16kb-alignment', {'load_align': 0x1000}),
            ('elf-16kb-alignment', {'load_align': 0x4000, 'load_vaddr_delta': 0x1000}),
            ('elf-disallowed-needed', {'needed': (b'libc.so', b'libstdc++.so.6')}),
            ('elf-android-api', {'android_api': 30}),
            ('elf-not-pie', {'flags_1': 0}),
            ('elf-executable-stack', {'stack_flags': 7}),
            ('elf-textrel', {'textrel': True}),
            ('elf-interpreter', {'interpreter': b'/lib64/ld-linux-x86-64.so.2\x00'}),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            for idx, (expected_code, kwargs) in enumerate(cases):
                path = Path(tmp) / f'bad-{idx}'
                path.write_bytes(build_synthetic_android_elf(**kwargs))
                with self.assertRaises(fetch_bun.BunError) as ctx:
                    fetch_bun.audit_elf(path, 'arm64-v8a')
                self.assertEqual(ctx.exception.code, expected_code, f'case {idx} kwargs={kwargs}')

    def test_write_bun_out_and_unsafe_output_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_bin = tmp_dir / 'bun'
            raw = build_synthetic_android_elf(machine=183, android_api=28)
            src_bin.write_bytes(raw)
            out_dir = tmp_dir / 'bun-out'

            records = fetch_bun.write_bun_out(out_dir, '1.4.5', {'arm64-v8a': src_bin}, {'kind': 'local'})
            self.assertEqual(records['arm64-v8a']['sha256'], hashlib.sha256(raw).hexdigest())
            self.assertTrue((out_dir / 'arm64-v8a' / 'libbun.so').is_file())
            manifest = json.loads((out_dir / 'bun.json').read_text(encoding='utf-8'))
            self.assertEqual(manifest['schema'], 1)
            self.assertEqual(manifest['version'], '1.4.5')

            # Stray files in output directory must be refused before overwriting.
            (out_dir / 'unexpected.txt').write_text('keep me', encoding='utf-8')
            with self.assertRaises(fetch_bun.BunError) as ctx:
                fetch_bun.write_bun_out(out_dir, '1.4.5', {'arm64-v8a': src_bin}, {'kind': 'local'})
            self.assertEqual(ctx.exception.code, 'unsafe-output')

    def test_parse_shasums_and_safe_zip_extraction(self):
        digest = 'a' * 64
        parsed = fetch_bun.parse_shasums(f'{digest}  bun-linux-aarch64-android.zip\n')
        self.assertEqual(parsed, {'bun-linux-aarch64-android.zip': digest})

        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / 'bun.zip'
            payload = build_synthetic_android_elf(machine=183)
            with zipfile.ZipFile(archive, 'w') as zf:
                zf.writestr('bun-linux-aarch64-android/bun', payload)
            out = fetch_bun.extract_bun_from_zip(archive, 'bun-linux-aarch64-android/bun', Path(tmp) / 'out' / 'bun')
            self.assertEqual(out.read_bytes(), payload)

    def test_bun_notices_component_verifies_committed_license_provenance(self):
        notices_spec = importlib.util.spec_from_file_location('notices', Path(__file__).parent / 'notices.py')
        notices = importlib.util.module_from_spec(notices_spec)
        notices_spec.loader.exec_module(notices)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            bun_dir = tmp_dir / 'bun-out'
            bun_dir.mkdir()
            (bun_dir / 'bun.json').write_text(
                json.dumps({
                    'schema': 1,
                    'version': '1.4.5',
                    'source': {'kind': 'github-release', 'repository': 'https://github.com/oven-sh/bun'},
                    'abis': {},
                }),
                encoding='utf-8',
            )
            item = notices.bun_component(bun_dir, Path(__file__).parent / 'licenses' / 'bun')
            self.assertEqual(item['id'], 'bun')
            self.assertEqual(item['section'], 'bun')
            self.assertEqual(item['version'], '1.4.5')
            self.assertEqual(item['spdx'], 'MIT AND LGPL-2.1-only')
            self.assertEqual(item['sourceUrl'], 'https://github.com/oven-sh/bun')
            self.assertEqual(len(item['licenses']), 1)
            self.assertIn(b'JavaScriptCore', item['licenses'][0]['contents'])

            # Tampered license text must fail closed against provenance.json.
            tampered = tmp_dir / 'bad-licenses'
            tampered.mkdir()
            (tampered / 'provenance.json').write_bytes(
                (Path(__file__).parent / 'licenses' / 'bun' / 'provenance.json').read_bytes()
            )
            (tampered / 'LICENSE.md').write_text('tampered', encoding='utf-8')
            with self.assertRaises(notices.NoticesError) as ctx:
                notices.bun_component(bun_dir, tampered)
            self.assertEqual(ctx.exception.code, 'bun-license-sha256')


if __name__ == '__main__':
    unittest.main()
