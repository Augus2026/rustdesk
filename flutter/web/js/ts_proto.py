#!/usr/bin/env python

import os
import shutil
import subprocess
import sys


ROOT = os.getcwd()
PROTO_DIR = os.path.abspath(os.path.join(ROOT, '..', '..', '..', 'libs', 'hbb_common', 'protos'))
SRC_DIR = os.path.join(ROOT, 'src')
PROTOC = shutil.which('protoc')
GENERATED_FILES = [
    os.path.join(SRC_DIR, 'rendezvous.ts'),
    os.path.join(SRC_DIR, 'message.ts'),
]


def plugin_path():
    if os.name == 'nt':
        return r'.\node_modules\.bin\protoc-gen-ts_proto.cmd'
    return './node_modules/.bin/protoc-gen-ts_proto'


def run(proto_name):
    cmd = [
        PROTOC,
        '--ts_proto_opt=esModuleInterop=true',
        '--ts_proto_opt=snakeToCamel=false',
        f'--plugin=protoc-gen-ts_proto={plugin_path()}',
        '-I',
        PROTO_DIR,
        f'--ts_proto_out={SRC_DIR}',
        proto_name,
    ]
    print(' '.join(f'"{part}"' if ' ' in str(part) else str(part) for part in cmd))
    subprocess.run(cmd, check=True)


def main():
    if not PROTOC:
        if all(os.path.exists(path) for path in GENERATED_FILES):
            print('protoc not found; reusing existing generated TypeScript files.')
            return
        print('protoc not found and generated TypeScript files are missing.', file=sys.stderr)
        sys.exit(1)

    run('rendezvous.proto')
    run('message.proto')


if __name__ == '__main__':
    main()
