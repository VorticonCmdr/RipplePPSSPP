"""Build RipplePPSSPP from the pinned PPSSPP submodule and the ordered patches.

  build.py setup     install the pinned Emscripten SDK and Ninja into .tools/
  build.py source    recreate build/src from vendor/ppsspp plus patches/
  build.py native    build the unpatched native reference (headless and unit tests)
  build.py wasm      build the patched headless core for Node
  build.py web       build the browser core into build/web
  build.py nativegl  build the native reference with OpenGL, for checks/pictures.mjs (macOS)
  build.py export    write the commits in build/src back to patches/

build/src is a scratch Git repository with one commit per patch. Edit and commit
there, then export.
"""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
VENDOR = ROOT / 'vendor/ppsspp'
SOURCE = ROOT / 'build/src'
PATCHES = ROOT / 'patches'
TOOLS = ROOT / '.tools'
EMSDK = TOOLS / 'emsdk'
EMSCRIPTEN_VERSION = '7.0.5'
NINJA_VERSION = '1.13.2'
# What the headless core needs. The other submodules are for frontends we do not build.
SUBMODULES = '''SDL/macOS assets/debugger ext/OpenXR-SDK ext/SPIRV-Cross ext/aemu_postoffice ext/armips
ext/cpu_features ext/discord-rpc ext/freetype ext/glslang ext/libchdr ext/lua ext/miniupnp ext/nanosvg
ext/rapidjson ext/rcheevos ext/zstd pspautotests'''.split()
OPTIONS = ['-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', '-DHEADLESS=ON', '-DHEADLESS_CROSS=ON', '-DUNITTEST=ON',
           '-DUSE_FFMPEG=OFF', '-DUSE_DISCORD=OFF', '-DUSE_MINIUPNPC=OFF', '-DUSE_SYSTEM_LIBPNG=OFF']
# Not needed for Wasm. Running the tests also leaves logs in pspautotests.
NOT_COPIED = ('.git', '*.framework', 'pspautotests')
GIT = ['git', '-c', 'user.name=RipplePPSSPP', '-c', 'user.email=noreply@localhost',
       '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false']


def sh(*command, cwd=ROOT, env=None, **kwargs):
    return subprocess.run([str(c) for c in command], cwd=cwd, env=env, check=True, **kwargs)


def git(*args):
    return sh(*GIT, *args, cwd=SOURCE, stdout=subprocess.PIPE, text=True).stdout


def environment():
    env = dict(os.environ)
    env['PATH'] = os.pathsep.join([str(TOOLS / 'ninja/bin'), str(EMSDK / 'upstream/emscripten'), env['PATH']])
    env['EM_CONFIG'] = str(EMSDK / '.emscripten')
    return env


def setup(args):
    sh('git', 'submodule', 'update', '--init', '--depth', '1', 'vendor/ppsspp')
    sh('git', 'submodule', 'update', '--init', '--recursive', '--depth', '1', '--jobs', '6', *SUBMODULES, cwd=VENDOR)
    if not EMSDK.exists():
        sh('git', 'clone', '-q', '--depth', '1', '--branch', EMSCRIPTEN_VERSION,
           'https://github.com/emscripten-core/emsdk.git', EMSDK)
    sh(EMSDK / 'emsdk', 'install', EMSCRIPTEN_VERSION)
    sh(EMSDK / 'emsdk', 'activate', EMSCRIPTEN_VERSION)
    sh(sys.executable, '-m', 'pip', 'install', '-q', '--upgrade', '--target', TOOLS / 'ninja', '--no-deps',
       '--only-binary=:all:', f'ninja=={NINJA_VERSION}')


def source(args):
    if SOURCE.exists():
        if not args.force and (git('status', '--porcelain') or exported() != current()):
            raise SystemExit('build/src has changes that are not in patches/. Run "build.py export", or pass --force.')
        shutil.rmtree(SOURCE)
    SOURCE.parent.mkdir(exist_ok=True)
    shutil.copytree(VENDOR, SOURCE, symlinks=True, ignore=shutil.ignore_patterns(*NOT_COPIED))
    git('init', '-q')
    (SOURCE / '.git/info/attributes').write_text('* -text\n')
    git('add', '-A', '-f', '.')
    git('commit', '-q', '-m', 'Pinned PPSSPP')
    git('tag', 'base')
    for patch in sorted(PATCHES.glob('*.patch')):
        git('am', '-q', '--keep-cr', patch)
    print(f'build/src is ready with {len(list(PATCHES.glob("*.patch")))} patches')


def current():
    text = git('format-patch', '--stdout', '--zero-commit', '--full-index', '--no-signature', '-N', 'base..HEAD')
    return significant(text)


def exported():
    return significant('\n'.join(p.read_bytes().decode() for p in sorted(PATCHES.glob('*.patch'))))


def significant(text):
    # Dates change on every rebase, and blank lines only separate the patches.
    return [line for line in text.splitlines() if line and not line.startswith('Date: ')]


def export(args):
    if git('status', '--porcelain'):
        raise SystemExit('Commit the changes in build/src first.')
    PATCHES.mkdir(exist_ok=True)
    for old in PATCHES.glob('*.patch'):
        old.unlink()
    print(git('format-patch', '-o', PATCHES, '--zero-commit', '--full-index', '--no-signature', '-N', 'base..HEAD'), end='')


def native(args):
    env = environment()
    out = ROOT / 'build/native'
    if not (out / 'build.ninja').exists():
        sh('cmake', '-S', VENDOR, '-B', out, *OPTIONS, env=env)
    sh('ninja', '-C', out, f'-j{args.jobs}', 'PPSSPPHeadless', 'PPSSPPUnitTest', env=env)


def nativegl(args):
    env = environment()
    out = ROOT / 'build/native-gl'
    if not (out / 'build.ninja').exists():
        # Without HEADLESS_CROSS, headless gets a window system and with it OpenGL.
        options = [option for option in OPTIONS if 'HEADLESS_CROSS' not in option and 'UNITTEST' not in option]
        sh('cmake', '-S', VENDOR, '-B', out, *options, env=env)
    sh('ninja', '-C', out, f'-j{args.jobs}', 'PPSSPPHeadless', env=env)


def emscripten(args, target):
    env = environment()
    out = ROOT / 'build/wasm'
    if not SOURCE.exists():
        source(args)
    host = f'-DRIPPLE_HOST={ROOT / "host"}'
    if not (out / 'build.ninja').exists() or 'RIPPLE_HOST' not in (out / 'CMakeCache.txt').read_text():
        sh('emcmake', 'cmake', '-S', SOURCE, '-B', out, *OPTIONS, '-DUSE_NO_MMAP=ON', host, env=env)
    # The Node program is a classic script, unlike the ES modules our own package.json announces.
    (out / 'package.json').write_text('{"type": "commonjs"}\n')
    sh('ninja', '-C', out, f'-j{args.jobs}', target, env=env)


def wasm(args):
    emscripten(args, 'PPSSPPHeadless')


def web(args):
    emscripten(args, 'rippleppsspp')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=('setup', 'source', 'native', 'nativegl', 'wasm', 'web', 'export'))
    parser.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument('--force', action='store_true', help='source: discard changes in build/src')
    args = parser.parse_args()
    globals()[args.step](args)


if __name__ == '__main__':
    main()
