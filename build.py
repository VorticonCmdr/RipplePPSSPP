"""Build RipplePPSSPP from the pinned PPSSPP submodule and the ordered patches.

  build.py setup     install the pinned Emscripten SDK and Ninja into .tools/
  build.py source    recreate build/src from vendor/ppsspp plus patches/
  build.py native    build the unpatched native reference (headless and unit tests)
  build.py wasm      build the patched headless core for Node
  build.py web       build the browser core into build/web
  build.py site      collect the website for a plain file server in build/site
  build.py nativegl  build the native reference with OpenGL, for checks/pictures.mjs (macOS)
  build.py export    write the commits in build/src back to patches/

build/src is a scratch Git repository with one commit per patch. Edit and commit
there, then export.
"""

import argparse
import hashlib
import os
from pathlib import Path
import re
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
           '-DUSE_FFMPEG=ON', '-DUSE_DISCORD=OFF', '-DUSE_MINIUPNPC=OFF', '-DUSE_SYSTEM_LIBPNG=OFF']
# Not needed for Wasm. Running the tests also leaves logs in pspautotests.
NOT_COPIED = ('.git', '*.framework', 'pspautotests')
# Where visitors find the source code of the site, such as 'https://github.com/<name>/<repository>'.
# The GPL asks for it, so set it before publishing.
SOURCE_URL = 'https://github.com/VorticonCmdr/RipplePPSSPP'
# These keep their addresses in every release. All other files go into folders named after their contents.
FIXED = ('index.html', 'license.html', 'isolate.js', 'sw.js')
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


def site(args):
    out = ROOT / 'build/site'
    core = {name: scrub((ROOT / 'build/web' / name).read_bytes())
            for name in ('rippleppsspp.js', 'rippleppsspp.wasm', 'rippleppsspp.data', 'jpn0.pgf', 'kr0.pgf')}
    app = {path.name: path.read_bytes() for path in sorted((ROOT / 'web').iterdir())
           if path.name != 'serve.js' and not path.name.startswith('.')}
    pages = {name: app.pop(name) for name in FIXED}

    # A page names the folders of its own release, so a cached file can never meet one of another release.
    core_folder = folder('core', core)
    app['core.js'] = swap(app['core.js'], "'./build/", f"'../{core_folder}/")
    app_folder = folder('app', app)
    if b"'./core.js', location.href" in app['player.js']:
        app['player.js'] = swap(app['player.js'], "'./core.js', location.href", f"'./{app_folder}/core.js', location.href")
    pages['license.html'] = swap(pages['license.html'], '<!-- build.py site describes the source of the build here. -->',
                                 source_notice())
    for name in ('index.html', 'license.html'):
        for file in app:
            pages[name] = re.sub(rb'((?:src|href)=")(?:\./)?' + re.escape(file.encode()) + b'"',
                                 rb'\g<1>' + f'{app_folder}/{file}"'.encode(), pages[name])

    if out.exists():
        shutil.rmtree(out)
    pages['LICENSE.TXT'] = (ROOT / 'LICENSE.TXT').read_bytes()
    for parent, files in ((out, pages), (out / app_folder, app), (out / core_folder, core)):
        parent.mkdir()
        for name, data in files.items():
            (parent / name).write_bytes(data)
    print(f'build/site is ready: {app_folder} and {core_folder}')


def folder(name, files):
    digest = hashlib.sha256()
    for file, data in sorted(files.items()):
        digest.update(f'{file} {len(data)}\n'.encode() + data)
    return f'{name}-{digest.hexdigest()[:12]}'


def swap(data, old, new):
    if data.count(old.encode()) != 1:
        raise SystemExit(f'site: expected exactly one {old!r} in web/. Adapt build.py to the change.')
    return data.replace(old.encode(), new.encode())


def scrub(data):
    # Asserts and the asset package name files by their full path, which would publish the builder's user name.
    # WebAssembly needs a replacement of the same length.
    path = str(ROOT).encode()
    return data.replace(path, (b'/ripple' + b'_' * len(path))[:len(path)])


def source_notice():
    def ask(*command):
        return sh('git', *command, stdout=subprocess.PIPE, text=True).stdout.strip()
    commit, pin = ask('rev-parse', 'HEAD'), ask('rev-parse', 'HEAD:vendor/ppsspp')
    changed = bool(ask('status', '--porcelain'))
    if changed:
        print(f'WARNING: there are uncommitted changes, so commit {commit[:12]} is not the source of this site.')
    build = f'<code>{commit}</code>{" with uncommitted changes" if changed else ""}'
    if SOURCE_URL:
        build = f'<a href="{SOURCE_URL.rstrip("/")}/tree/{commit}">Source code of this build</a>: commit {build}'
    else:
        print('WARNING: SOURCE_URL in build.py is not set, so the site has no link to its source code.\n'
              '         The GPL requires offering it. Set the address before publishing.')
        build = f'This is a test build of commit {build}. The address of its source code is not set yet'
    return (f'<p>{build}. It is based on PPSSPP commit '
            f'<a href="https://github.com/hrydgard/ppsspp/tree/{pin}"><code>{pin[:12]}</code></a>.</p>')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=('setup', 'source', 'native', 'nativegl', 'wasm', 'web', 'site', 'export'))
    parser.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument('--force', action='store_true', help='source: discard changes in build/src')
    args = parser.parse_args()
    globals()[args.step](args)


if __name__ == '__main__':
    main()
