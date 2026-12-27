#!/usr/bin/env python3
"""version.json of a release, from the version's section of CHANGELOG.md.

make-manifest.py CHANGELOG.md VERSION IMAGE OUT.json
make-manifest.py --notes CHANGELOG.md VERSION     the section itself
"""
import hashlib, json, os, re, sys

BOARD = 'imou,hx21'
SECTIONS = ('New', 'Fixed', 'Security')


def section(path, version):
    text = open(path, encoding='utf-8').read()
    m = re.search(r'^## %s - (\d{4}-\d\d-\d\d)\n(.*?)(?=^## |\Z)' % re.escape(version), text, re.M | re.S)
    if not m:
        sys.exit(f'CHANGELOG.md has no section "## {version} - YYYY-MM-DD"')
    return m.group(1), m.group(2).strip()


def main():
    if sys.argv[1] == '--notes':
        print(section(sys.argv[2], sys.argv[3])[1])
        return
    log, version, image, out = sys.argv[1:]
    date, body = section(log, version)
    notes, head = {}, None
    for line in body.splitlines():
        if line.startswith('### '):
            head = line[4:].strip()
            if head not in SECTIONS:
                sys.exit(f'unknown heading "{head}": use {", ".join(SECTIONS)}')
        elif line.startswith('- ') and head:
            notes.setdefault(head, []).append(line[2:].strip())
    if not notes:
        sys.exit('the section lists no changes')
    data = open(image, 'rb').read()
    json.dump({'version': version, 'date': date, 'board': BOARD, 'file': os.path.basename(image),
               'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'notes': notes},
              open(out, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)


if __name__ == '__main__':
    main()
