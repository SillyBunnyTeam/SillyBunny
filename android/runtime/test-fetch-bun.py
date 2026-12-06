#!/usr/bin/env python3
"""Unit tests for android/runtime/fetch-bun.py."""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
import struct
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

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


class FromLockTests(unittest.TestCase):
    """--from-lock against copies of the committed locks whose Bun archives are small fixtures."""

    def setUp(self):
        cache = ROOT / 'cache'
        cache.mkdir(exist_ok=True)
        scratch = tempfile.TemporaryDirectory(prefix='fetch-bun-tests-', dir=cache)
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.elfs = {
            'arm64-v8a': build_synthetic_android_elf(machine=183, android_api=28),
            'x86_64': build_synthetic_android_elf(machine=62, android_api=29),
        }
        self.cache = self.directory / 'cache'
        self.store = sources.Cache(self.cache / 'objects', offline=True)
        self.zips = {abi: self.archive(abi, elf) for abi, elf in self.elfs.items()}
        self.runtime = json.loads((ROOT.parent / 'runtime.lock').read_text(encoding='utf-8'))
        self.lock = json.loads((ROOT / 'sources.lock').read_text(encoding='utf-8'))
        for abi in self.elfs:
            self.pin(abi, self.zips[abi], self.elfs[abi])
        self.save()
        self.output = self.directory / 'bun-out'
        self.mirror = mock.patch.object(fetch_bun.sources, 'mirror_blob', return_value=False)
        self.mirror.start()
        self.addCleanup(self.mirror.stop)
        origin = mock.patch.object(fetch_bun.sources, 'run', side_effect=AssertionError('the origin was contacted'))
        origin.start()
        self.addCleanup(origin.stop)

    def archive(self, abi, elf):
        member = fetch_bun.ABIS[abi]['member']
        with io.BytesIO() as stream:
            with zipfile.ZipFile(stream, 'w') as archive:
                archive.writestr(member.split('/')[0] + '/', b'')
                archive.writestr(member, elf)
            return stream.getvalue()

    def pin(self, abi, archive, binary, store=True):
        sha256 = hashlib.sha256(archive).hexdigest()
        self.runtime['bun']['archives'][abi].update(
            sha256=sha256, size=len(archive), binarySha256=hashlib.sha256(binary).hexdigest(), binarySize=len(binary))
        self.lock['bun']['archives'][abi]['sha256'] = sha256
        if store:
            self.store.store(archive)

    def save(self):
        runtime = (json.dumps(self.runtime, indent=4) + '\n').encode('utf-8')
        self.runtime_path = self.directory / 'runtime.lock'
        self.runtime_path.write_bytes(runtime)
        self.lock['runtimeLockSha256'] = hashlib.sha256(runtime).hexdigest()
        self.sources_path = self.directory / 'sources.lock'
        self.sources_path.write_text(json.dumps(self.lock, indent=4) + '\n', encoding='utf-8')

    def stage(self, abis=('arm64-v8a',), **kwargs):
        return fetch_bun.fetch_from_lock(abis, self.output, self.runtime_path, self.sources_path, self.cache, **kwargs)

    def command(self, *arguments):
        stream = io.StringIO()
        with contextlib.redirect_stdout(stream):
            fetch_bun.main(['--runtime-lock', str(self.runtime_path), '--sources-lock', str(self.sources_path),
                            '--cache', str(self.cache), '--output', str(self.output), *arguments])
        return json.loads(stream.getvalue())

    def assert_bun_error(self, code, callback, *arguments, **kwargs):
        with self.assertRaises((fetch_bun.BunError, fetch_bun.sources.SourceError)) as caught:
            callback(*arguments, **kwargs)
        self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_stages_each_pinned_binary_and_records_the_lock_in_bun_json(self):
        records, source = self.stage(('x86_64', 'arm64-v8a'), offline=True)
        pins = self.runtime['bun']['archives']
        for abi, elf in self.elfs.items():
            self.assertEqual((self.output / abi / 'libbun.so').read_bytes(), elf)
            self.assertEqual(records[abi], {'sha256': pins[abi]['binarySha256'], 'size': pins[abi]['binarySize']})
        manifest = json.loads((self.output / 'bun.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest, {'schema': 1, 'version': '1.4.5', 'abis': records, 'source': source})
        self.assertEqual(source['kind'], 'lock')
        self.assertEqual({key: source[key] for key in ('repository', 'tag', 'commit', 'webkit')},
                         self.runtime['bun']['source'])
        self.assertEqual(source['archives'], {abi: {**pins[abi], 'url': self.lock['bun']['archives'][abi]['url']}
                                              for abi in self.elfs})

    def test_the_command_line_stages_arm64_by_default_and_the_requested_abis_otherwise(self):
        result = self.command('--from-lock', '--offline')
        self.assertEqual((result['version'], result['source'], sorted(result['abis'])), ('1.4.5', 'lock', ['arm64-v8a']))
        self.assertEqual(sorted(path.name for path in self.output.iterdir()), ['arm64-v8a', 'bun.json'])
        result = self.command('--from-lock', '--offline', '--abi', 'x86_64', '--abi', 'arm64-v8a')
        self.assertEqual(sorted(result['abis']), ['arm64-v8a', 'x86_64'])

    def test_offline_with_an_empty_cache_fails_closed_and_keeps_the_previous_output(self):
        self.stage(offline=True)
        before = (self.output / 'bun.json').read_bytes()
        (self.store.directory / self.lock['bun']['archives']['arm64-v8a']['sha256']).unlink()
        error = self.assert_bun_error('offline-cache-miss', self.stage, offline=True)
        self.assertEqual(error.details['sha256'], self.lock['bun']['archives']['arm64-v8a']['sha256'])
        self.assertEqual((self.output / 'bun.json').read_bytes(), before)
        self.assertEqual((self.output / 'arm64-v8a' / 'libbun.so').read_bytes(), self.elfs['arm64-v8a'])

    def test_a_cache_miss_reads_the_mirror_before_the_origin(self):
        pin = self.lock['bun']['archives']['arm64-v8a']
        (self.store.directory / pin['sha256']).unlink()

        def serve(repository, sha256, destination):
            self.assertEqual((repository, sha256), (self.runtime['mirror']['repository'], pin['sha256']))
            Path(destination).write_bytes(self.zips['arm64-v8a'])
            return True

        with mock.patch.object(fetch_bun.sources, 'mirror_blob', side_effect=serve):
            self.stage()
        self.assertTrue((self.output / 'arm64-v8a' / 'libbun.so').is_file())

    def test_mirror_only_never_falls_back_to_the_origin(self):
        (self.store.directory / self.lock['bun']['archives']['arm64-v8a']['sha256']).unlink()
        self.assert_bun_error('mirror-miss', self.stage, mirror_only=True)
        del self.runtime['mirror']
        self.save()
        self.assert_bun_error('mirror-unset', self.stage, mirror_only=True)

    def test_an_archive_that_is_not_the_pinned_one_is_refused(self):
        pin = self.lock['bun']['archives']['arm64-v8a']
        (self.store.directory / pin['sha256']).write_bytes(self.zips['x86_64'])
        self.assert_bun_error('sha256-mismatch', self.stage, offline=True)
        self.assertFalse(self.output.exists())

    def test_a_download_with_other_bytes_than_the_pin_is_refused_and_not_cached(self):
        pin = self.lock['bun']['archives']['arm64-v8a']
        (self.store.directory / pin['sha256']).unlink()

        def other_bytes(arguments, **kwargs):
            Path(arguments[arguments.index('--output') + 1]).write_bytes(self.zips['x86_64'])

        with mock.patch.object(fetch_bun.sources, 'run', side_effect=other_bytes):
            self.assert_bun_error('sha256-mismatch', self.stage)
        self.assertFalse((self.store.directory / pin['sha256']).exists())

    def test_the_archive_size_and_the_binary_must_match_the_pin(self):
        original = copy.deepcopy(self.runtime)
        for field, value, code in (('size', 1, 'archive-size-mismatch'),
                                   ('binarySha256', '0' * 64, 'binary-sha256-mismatch'),
                                   ('binarySize', 1, 'binary-size-mismatch')):
            with self.subTest(field=field):
                self.runtime = copy.deepcopy(original)
                self.runtime['bun']['archives']['arm64-v8a'][field] = value
                self.save()
                self.assert_bun_error(code, self.stage, offline=True)
                self.assertFalse(self.output.exists())

    def test_another_binary_inside_the_pinned_archive_is_refused(self):
        other = build_synthetic_android_elf(machine=183, android_api=29)
        archive = self.archive('arm64-v8a', other)
        self.pin('arm64-v8a', archive, self.elfs['arm64-v8a'])
        self.runtime['bun']['archives']['arm64-v8a']['binarySha256'] = hashlib.sha256(self.elfs['arm64-v8a']).hexdigest()
        self.save()
        self.assert_bun_error('binary-sha256-mismatch', self.stage, offline=True)

    def test_a_binary_that_the_elf_audit_rejects_is_not_staged_even_when_pinned(self):
        bad = build_synthetic_android_elf(machine=183, load_align=0x1000)
        self.pin('arm64-v8a', self.archive('arm64-v8a', bad), bad)
        self.save()
        self.assert_bun_error('elf-16kb-alignment', self.stage, offline=True)
        self.assertFalse(self.output.exists())

    def test_an_archive_without_the_pinned_member_is_refused(self):
        with io.BytesIO() as stream:
            with zipfile.ZipFile(stream, 'w') as archive:
                archive.writestr('bun-linux-aarch64-android/other', self.elfs['arm64-v8a'])
            self.pin('arm64-v8a', stream.getvalue(), self.elfs['arm64-v8a'])
        self.save()
        self.assert_bun_error('unexpected-zip-layout', self.stage, offline=True)

    def test_an_abi_that_the_lock_does_not_pin_is_refused_before_anything_is_read(self):
        self.assert_bun_error('abi-not-pinned', self.stage, ('arm64-v8a', 'riscv64'), offline=True)
        self.assertFalse(self.output.exists())
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
            self.command('--from-lock', '--abi', 'riscv64')
        self.assertEqual(caught.exception.code, 2)

    def test_a_null_pin_has_nothing_to_stage(self):
        self.runtime['bun'] = self.lock['bun'] = None
        self.save()
        self.assert_bun_error('bun-unpinned', self.stage, offline=True)

    def test_if_pinned_stages_a_pinned_bun_and_leaves_a_null_pin_alone(self):
        result = self.command('--from-lock', '--if-pinned', '--offline', '--abi', 'arm64-v8a')
        self.assertEqual((result['source'], sorted(result['abis'])), ('lock', ['arm64-v8a']))
        self.assertTrue((self.output / 'arm64-v8a' / 'libbun.so').is_file())
        self.runtime['bun'] = self.lock['bun'] = None
        self.save()
        stale = self.output / 'bun.json'
        before = stale.read_bytes()
        result = self.command('--from-lock', '--if-pinned', '--offline')
        self.assertEqual(result, {'output': str(self.output), 'version': None, 'abis': {}, 'source': None})
        self.assertEqual(stale.read_bytes(), before)
        self.assert_bun_error('bun-unpinned', self.stage, offline=True)

    def test_if_pinned_needs_the_lock_mode(self):
        for arguments in (('--fetch-release', '1.4.5', '--if-pinned'), ('--audit', 'arm64-v8a=x', '--if-pinned')):
            with self.subTest(arguments=arguments):
                with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
                    self.command(*arguments)
                self.assertEqual(caught.exception.code, 2)

    def test_locks_that_disagree_are_refused(self):
        self.lock['bun']['archives']['arm64-v8a']['sha256'] = '0' * 64
        self.sources_path.write_text(json.dumps(self.lock, indent=4) + '\n', encoding='utf-8')
        self.assert_bun_error('bun-archive-pin', self.stage, offline=True)

    def test_options_of_the_lock_mode_are_refused_in_the_other_modes(self):
        for arguments in (('--fetch-release', '1.4.5', '--offline'), ('--fetch-release', '1.4.5', '--mirror-only'),
                          ('--from-lock', '--offline', '--mirror-only'),
                          ('--from-lock', '--expected-sha256', 'arm64-v8a=' + 'a' * 64),
                          ('--from-lock', '--audit', 'arm64-v8a=x')):
            with self.subTest(arguments=arguments):
                with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
                    self.command(*arguments)
                self.assertEqual(caught.exception.code, 2)

    def test_the_audit_and_local_modes_still_work(self):
        binary = self.directory / 'bun'
        binary.write_bytes(self.elfs['arm64-v8a'])
        stream = io.StringIO()
        with contextlib.redirect_stdout(stream):
            fetch_bun.main(['--audit', f'arm64-v8a={binary}'])
        self.assertEqual(json.loads(stream.getvalue())['sha256'], hashlib.sha256(self.elfs['arm64-v8a']).hexdigest())
        result = self.command('--local', f'arm64-v8a={binary}')
        self.assertEqual(result['source'], 'local')
        self.assertEqual(json.loads((self.output / 'bun.json').read_text(encoding='utf-8'))['source'], {'kind': 'local'})


class FetchPrebuiltTests(unittest.TestCase):
    """fetch-prebuilt.sh with every other helper replaced by a stub that logs its arguments."""

    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='fetch-prebuilt-tests-', dir=self.cache_root())
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        runtime = self.directory / 'android' / 'runtime'
        runtime.mkdir(parents=True)
        (runtime / 'fetch-prebuilt.sh').write_bytes((ROOT / 'fetch-prebuilt.sh').read_bytes())
        self.log = self.directory / 'log'
        stub = '#!/usr/bin/env python3\nimport os, sys\nopen(os.environ["STUB_LOG"], "a").write(os.path.basename(sys.argv[0]) + " " + " ".join(sys.argv[1:]) + "\\n")\n'
        for name in ('fetch-node.py', 'build-npm.py', 'fetch-bun.py'):
            (runtime / name).write_text(stub, encoding='utf-8')
        for name in ('fetch-termux.sh', 'build-sources.sh'):
            (runtime / name).write_text('#!/usr/bin/env bash\necho "$(basename "$0") $*" >> "$STUB_LOG"\n', encoding='utf-8')
        bin_directory = self.directory / 'bin'
        bin_directory.mkdir()
        for name in ('patchelf', 'oras', 'zstd'):
            (bin_directory / name).write_text('#!/bin/sh\n', encoding='utf-8')
            (bin_directory / name).chmod(0o755)
        self.environment = {**os.environ, 'STUB_LOG': str(self.log), 'PATH': f'{bin_directory}:{os.environ["PATH"]}'}

    @staticmethod
    def cache_root():
        cache = ROOT / 'cache'
        cache.mkdir(exist_ok=True)
        return cache

    def lock(self, bun):
        (self.directory / 'android' / 'runtime.lock').write_text(json.dumps({'schema': 1, 'bun': bun}), encoding='utf-8')

    def run_script(self, *arguments):
        result = subprocess.run(['bash', str(self.directory / 'android' / 'runtime' / 'fetch-prebuilt.sh'), *arguments],
                                env=self.environment, capture_output=True, text=True, check=False)
        lines = self.log.read_text(encoding='utf-8').splitlines() if self.log.exists() else []
        return result, [line for line in lines if line.startswith('fetch-bun.py')]

    def test_a_pinned_bun_is_staged_from_the_lock_for_every_staged_abi(self):
        self.lock({'version': '1.4.5'})
        result, bun = self.run_script('--abi', 'arm64-v8a', '--abi', 'x86_64')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(bun, ['fetch-bun.py --from-lock --abi arm64-v8a --abi x86_64'])

    def test_mirror_only_reaches_the_pinned_bun_too(self):
        self.lock({'version': '1.4.5'})
        result, bun = self.run_script('--mirror-only')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(bun, ['fetch-bun.py --from-lock --mirror-only --abi arm64-v8a'])

    def test_local_node_builds_take_the_abis_of_their_specs(self):
        self.lock({'version': '1.4.5'})
        result, bun = self.run_script('--local-node', 'x86_64=/tmp/libnode.so')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(bun, ['fetch-bun.py --from-lock --abi x86_64'])

    def test_without_a_pin_bun_is_not_staged_unless_a_release_is_asked_for(self):
        self.lock(None)
        result, bun = self.run_script()
        self.assertEqual((result.returncode, bun), (0, []), result.stderr)
        self.assertNotIn('pins Bun', result.stderr)
        result, bun = self.run_script('--with-bun', '1.4.4')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(bun, ['fetch-bun.py --fetch-release 1.4.4 --abi arm64-v8a'])
        self.assertNotIn('which the lock does not check', result.stderr)

    def test_a_release_that_is_asked_for_replaces_the_pin_and_says_so(self):
        self.lock({'version': '1.4.5'})
        result, bun = self.run_script('--with-bun')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(bun, ['fetch-bun.py --fetch-release 1.4.5 --abi arm64-v8a'])
        self.assertIn('pins Bun; --with-bun stages Bun 1.4.5, which the lock does not check', result.stderr)

    def test_an_unreadable_lock_stops_the_script_before_any_bun_is_staged(self):
        (self.directory / 'android' / 'runtime.lock').write_text('{', encoding='utf-8')
        result, bun = self.run_script()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(bun, [])
        self.assertIn('cannot read the Bun pin', result.stderr)

    def test_the_usage_text_describes_the_default_and_the_option(self):
        result = subprocess.run(['bash', str(ROOT / 'fetch-prebuilt.sh'), '--help'], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0)
        self.assertIn('instead of the Bun that android/runtime.lock pins', result.stdout)
        self.assertIn('bun-out', result.stdout)

if __name__ == '__main__':
    unittest.main()
