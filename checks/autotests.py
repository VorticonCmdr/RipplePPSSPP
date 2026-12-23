"""Run pspautotests in the native and Wasm headless builds and compare the outcomes.

Tests run in batches first, each batch with a fresh memory stick. Every test that did not
pass runs again alone, so a crash or leftover file cannot cause a failure in another test.
Only an explicit "passed!" line counts as a pass, never an exit code.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import perf_counter

ROOT = Path(__file__).resolve().parent.parent
PPSSPP = ROOT / 'vendor/ppsspp'
TESTS = PPSSPP / 'pspautotests/tests'
# Need sockets, or several instances talking to each other. Networking is out of scope.
EXCLUDED = ('net/',)


def upstream_lists():
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('ppsspp_test', PPSSPP / 'test.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def command(build):
    if build == 'native':
        return [ROOT / 'build/native/PPSSPPHeadless']
    nodes = sorted((ROOT / '.tools/emsdk/node').glob('*/bin/node'))
    return [nodes[-1] if nodes else 'node', ROOT / 'build/wasm/PPSSPPHeadless.js']


def program(test):
    prx = TESTS / f'{test}.prx'
    return prx if prx.exists() else TESTS / f'{test}.elf'


def batch(build, tests, cpu, timeout):
    """The tests that passed. Says nothing about why the others did not."""
    with TemporaryDirectory() as memstick:
        try:
            done = subprocess.run(
                [*command(build), '--root', PPSSPP / 'pspautotests', '--compare', f'--cpu={cpu}',
                 '--graphics=software', f'--timeout-wall={timeout}', f'--memstick={memstick}', '@-'],
                input='\n'.join(str(program(t)) for t in tests).encode(),
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout * 3)
            output = done.stdout
        except subprocess.TimeoutExpired as e:
            output = e.stdout or b''
    lines = {line.strip() for line in output.decode(errors='replace').splitlines()}
    return [t for t in tests if f"{program(t).with_suffix('')} - passed!" in lines]


def run(build, test, flags, cpu, timeout):
    prx = program(test)
    started = perf_counter()
    with TemporaryDirectory() as memstick:
        try:
            done = subprocess.run(
                [*command(build), '--root', PPSSPP / 'pspautotests', '--compare', f'--cpu={cpu}',
                 '--graphics=software', f'--timeout-wall={timeout}', f'--memstick={memstick}', *flags, prx],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout + 10)
            output, code = done.stdout.decode(errors='replace'), done.returncode
        except subprocess.TimeoutExpired as e:
            output, code = (e.stdout or b'').decode(errors='replace'), 'killed'
    if ' - passed!' in output and '1 tests passed, 0 tests failed' in output:
        status = 'pass'
    elif code == 'killed' or 'TIMEOUT' in output:
        status = 'timeout'
    elif 'tests failed' in output:
        status = 'fail'
    else:
        status = 'crash'
    return {'test': test, 'status': status, 'code': code, 'seconds': round(perf_counter() - started, 2),
            'output': '' if status == 'pass' else output[-4000:]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', nargs='*', help='only tests starting with one of these')
    parser.add_argument('--builds', default='native,wasm')
    parser.add_argument('--cpu', default='ir', choices=('ir', 'interpreter', 'jit'))
    parser.add_argument('--jobs', type=int, default=6)
    parser.add_argument('--batch', type=int, default=12)
    parser.add_argument('--isolate', action='store_true', help='run every test alone from the start')
    parser.add_argument('--timeout', type=int, default=20)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()

    upstream = upstream_lists()
    names = [t for t in dict.fromkeys(upstream.tests_good) if not t.startswith(EXCLUDED)]
    if args.prefix:
        names = [t for t in names if t.startswith(tuple(args.prefix))]
    results = {}
    for build in args.builds.split(','):
        started = perf_counter()
        with ThreadPoolExecutor(args.jobs) as pool:
            plain = [] if args.isolate else [t for t in names if not upstream.flags_for(t)]
            batches = [plain[i:i + args.batch] for i in range(0, len(plain), args.batch)]
            passed = {t for tests in pool.map(lambda b: batch(build, b, args.cpu, args.timeout), batches) for t in tests}
            alone = [t for t in names if t not in passed]
            rows = pool.map(lambda t: run(build, t, upstream.flags_for(t) or [], args.cpu, args.timeout), alone)
            found = {r['test']: r for r in rows}
            results[build] = {t: found.get(t) or {'test': t, 'status': 'pass', 'output': ''} for t in names}
        counts = {}
        for r in results[build].values():
            counts[r['status']] = counts.get(r['status'], 0) + 1
        print(f'{build:7}{len(names)} tests in {perf_counter() - started:.0f} s:', counts, flush=True)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(results, indent=1) + '\n')
    if {'native', 'wasm'} <= results.keys():
        different = [t for t in names if results['native'][t]['status'] != results['wasm'][t]['status']]
        for t in different:
            print(f"  {t}: native {results['native'][t]['status']}, wasm {results['wasm'][t]['status']}")
        print(f'{len(different)} outcomes differ')
        return bool(different)
    return any(r['status'] != 'pass' for rows in results.values() for r in rows.values())


if __name__ == '__main__':
    sys.exit(main())
