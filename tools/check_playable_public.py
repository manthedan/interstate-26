#!/usr/bin/env python3
"""Audit a clean source tree before building. No Git checkout required."""
import hashlib
from pathlib import Path, PurePosixPath
import re

# Split literal examples so that this file passes its own audit.
PRIVATE = re.compile(
    rb'/(?:home|Users)/|[a-z]:[\\/]Users[\\/]|tail[n]et|\.ts\.net\b|'
    rb'/tmp/i[7]6(?!-playable-overlay")|interstate76[-]wt|WORK[L]OG|HAND[O]FF|'
    rb'(?:^|[\s/"\x27`@])[\w.-]+\.(?:local|lan|internal|home\.arpa)(?=$|[\s:/"\x27`])|'
    rb'yu' rb'kon|dd' rb'bb|game-data[/]extracted|ghidra[-]proj-|'
    rb'[\w.+%-]+@[\w.-]+\.[a-z]{2,}|'
    rb'\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))'
    rb'(?:\.\d{1,3}){2,3}\b', re.I)
FORBIDDEN = re.compile(
    r'roanish|open76|lzo|softfloat|functions\.c|^(?:lib/|tools/oracle/|src/(?!native/))', re.I)
# The only pictures allowed, used by the README. They show game art, so each one is pinned.
SCREENSHOTS = {
    'docs/screenshots/1997-vs-hd.jpg':
        'e1dfb8b027330bd388e0624b6c7941ebc2d7b9a4425ab3623621efc34d5368d1',
    'docs/screenshots/comic-style.jpg':
        'e2a5026ed24463b5d9572b90cf20b43dc882d1a9cd2a08cb82ed78024e7a9010',
    'docs/screenshots/nitro-snow.jpg':
        '1471878d192f973e49a6f9c3caf50daa74cb1ec5dbc5c66c46b441d0d4d2436d',
    'docs/screenshots/target-destroyed.jpg':
        '1151c8efaa16bc1cb7793f51e7d35bf5f7d40ff44548d6ab0b70aa2f85eb50a2',
    'docs/screenshots/telephone-pole.jpg':
        '8e035c7f9f9cee3fcd91af2add9f337d5cab3a66f3c6671d5a9a775e60604a11',
}
LGPL = 'dc626520dcd53a22f727af3ee42c770e56c97a64fe3adb063799d8ab032fe551'


def audit(files):
    listed = files['PUBLIC_FILES.txt'].decode().splitlines()
    if listed != sorted(files):
        raise SystemExit(f'Unexpected or missing sources: {set(listed) ^ files.keys()}')
    for name, data in files.items():
        if name in SCREENSHOTS:
            if hashlib.sha256(data).hexdigest() != SCREENSHOTS[name]:
                raise SystemExit(f'Unapproved picture: {name}')
            continue
        p = PurePosixPath(name)
        if (not name or any(ord(c) < 32 for c in name)
                or p.is_absolute() or '..' in p.parts or str(p) != name or '\\' in name
                or '.git' in p.parts or FORBIDDEN.search(name)
                or (name not in ('LICENSE', '.gitignore', 'third_party/libsmacker/COPYING')
                    and name not in ('tsconfig.json', 'tsconfig.server.json', 'tsconfig.emit.json')
                    and not re.fullmatch(r'types/[a-z-]+\.d\.ts', name)
                    and p.suffix not in ('.c', '.h', '.py', '.mjs', '.mts', '.html', '.sh', '.md', '.txt', '.yml'))):
            raise SystemExit(f'Forbidden path: {name}')
        if b'\0' in data or data.startswith((b'MZ', b'\x7fELF', b'SMK2', b'SMK4', b'ZFSF', b'\x89PNG')):
            raise SystemExit(f'Binary content: {name}')
        data.decode('utf-8')
        if PRIVATE.search(name.encode()) or PRIVATE.search(data):
            raise SystemExit(f'Private marker: {name}')
    for name in ('LICENSES/LGPL-2.1-or-later.txt', 'third_party/libsmacker/COPYING'):
        if hashlib.sha256(files[name]).hexdigest() != LGPL:
            raise SystemExit(f'Invalid LGPL text: {name}')
    if (b'Copyright (c) 2026 manthedan' not in files['LICENSE']
            or b'Permission is hereby granted' not in files['LICENSE']
            or b'LGPL-2.1-or-later' not in files['THIRD-PARTY.md']
            or b'Modified 2026-12-13' not in files['third_party/libsmacker/smacker.c']):
        raise SystemExit('Missing license notices')
    print(f'PASS {len(files)} source files, {sum(map(len, files.values())):,} bytes')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    files = {}
    for entry in root.rglob('*'):
        name = entry.relative_to(root)
        if name.parts[0] == '.git':
            continue
        if entry.is_symlink() or not (entry.is_dir() or entry.is_file()):
            raise SystemExit(f'Unsafe entry: {name}')
        if entry.is_file():
            files[name.as_posix()] = entry.read_bytes()
    audit(files)
