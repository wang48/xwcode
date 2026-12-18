"""Inspect a running XW Code instance, or explicitly launch a development fixture on macOS."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import secrets
import socket
import statistics
import subprocess
import sys
import tempfile
import time

if sys.platform != 'darwin':
    sys.exit('This probe requires the macOS proc_pid_rusage API.')

ROOT = Path(__file__).resolve().parents[1]
ELECTRON = ROOT / 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'
LIB = ctypes.CDLL('/usr/lib/libproc.dylib')


def process_kind(pid, root):
    if pid == root:
        return 'main'
    # Use Electron's helper executable names. Never emit paths, environment
    # variables, page URLs or command-line arguments from a user's session.
    path = ctypes.create_string_buffer(4096)
    if LIB.proc_pidpath(pid, path, len(path)) > 0:
        name = os.path.basename(path.value)
        if name.endswith(b' Helper (GPU)'):
            return 'gpu'
        if name.endswith(b' Helper (Renderer)'):
            return 'renderer'
        if name.endswith(b' Helper'):
            return 'helper'  # Some releases share this binary with the GPU.
    return 'other'


def sample(root, breakdown=None):
    # Query only descendants of this copy of Electron, never command lines.
    children = (ctypes.c_int * 256)()
    footprint = rss = count = 0
    pending = [root]
    while pending:
        pid = pending.pop()
        n = LIB.proc_listchildpids(pid, children, ctypes.sizeof(children))
        if n > 0:
            pending.extend(p for p in children[:n] if p > 0)
        # rusage_info_v2 starts with a 16-byte UUID, then uint64_t counters.
        info = (ctypes.c_uint64 * 20)()
        if LIB.proc_pid_rusage(pid, 2, ctypes.byref(info)) == 0:
            footprint += info[9]
            rss += info[8]
            count += 1
            if breakdown is not None:
                breakdown.append(dict(kind=process_kind(pid, root), pid=pid, footprintMiB=round(info[9] / 2**20, 1),
                                      rssMiB=round(info[8] / 2**20, 1)))
        elif pid == root:
            raise RuntimeError('Unable to measure the Electron process')
    return round(footprint / 2**20, 1), round(rss / 2**20, 1), count


def measure(profile, case, seconds, turns, visible, shared_texture=False):
    env = {k: os.environ[k] for k in ('PATH', 'TMPDIR', 'LANG') if k in os.environ}
    env.update(HOME=str(profile), DSH_DESKTOP_USER_DATA=str(profile),
               DSH_DESKTOP_NO_STUB_FALLBACK='1', XW_MEM_CASE=case, XW_MEM_TURNS=str(turns))
    for key in ('DSH_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DSH_HOST_CWD'):
        (profile / key).mkdir()
        env[key] = str(profile / key)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    local = case == 'local'
    settings = {
        'network': dict(port=port, enabled=False, address=''),
        'credentials': dict(account='isolated-test@local.dsh', password=secrets.token_hex(20), configured=True),
        'resume': dict(destination='local' if local else f'http://127.0.0.1:{port}', running=local),
    }
    for name, value in settings.items():
        (profile / f'{name}.json').write_text(json.dumps(value))

    with (profile / 'electron.log').open('wb') as log:
        launched = time.monotonic()
        switches = [] if visible else ['--no-startup-window', '--disable-background-networking']
        display = ['--xw-memory-visible' if visible else '--xw-memory-offscreen']
        if shared_texture:
            display.append('--xw-memory-shared-texture')
        app = subprocess.Popen([ELECTRON, *switches, ROOT / 'verify/memory-workload.cjs', *display], cwd=ROOT,
                               env=env, stdout=log, stderr=log)
        try:
            ready = profile / 'memory-ready'
            started = None
            samples = []
            peak = [0, 0]
            peak_at = 0
            peak_processes = 0
            next_sample = 0
            while True:
                now = time.monotonic()
                if app.poll() is not None or (started is None and now - launched > 90):
                    raise RuntimeError(f'{case} failed to start. Check Web and Host resources.')
                if started is None and ready.exists():
                    started = now
                elapsed = now - started if started is not None else -1
                values = sample(app.pid)
                # Capture short-lived renderer and service overlap before the window
                # settles. Keep this peak separate from steady-state samples.
                if elapsed <= 5:
                    if values[0] > peak[0]:
                        peak_at, peak_processes = round(now - launched, 2), values[2]
                    peak = [max(peak[i], values[i]) for i in (0, 1)]
                if elapsed >= next_sample or elapsed >= seconds:
                    samples.append([round(elapsed, 2), *values])
                    next_sample += 1
                if elapsed >= seconds:
                    break
                time.sleep(0.025 if elapsed < 5 else min(1, max(0.01, next_sample - elapsed)))
            if local and not (profile / 'connected').exists():
                raise RuntimeError('The local Host disconnected during sampling')
            result = dict(**json.loads(ready.read_text()), case=case, turns=turns if case == 'chat' else None,
                          columns=['seconds', 'footprintMiB', 'rssMiB', 'processes'], samples=samples,
                          readySeconds=round(started - launched, 2), startupPeak=peak,
                          footprintPeakSeconds=peak_at, processesAtPeak=peak_processes,
                          steady=[statistics.median(row[i] for row in samples[-5:]) for i in (1, 2)])
            if case == 'tray':
                result['released'] = (profile / 'released').exists()
            print(json.dumps(result), flush=True)
        finally:
            if app.poll() is None:
                app.terminate()
                try:
                    app.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('--pid', type=int, help='Sample an existing process tree without activating it')
    target.add_argument('--launch', nargs='+', choices=['login', 'local', 'tray', 'chat', 'images', 'catalog'],
                        help='Run each case in an isolated, offscreen development instance')
    parser.add_argument('--visible', action='store_true', help='Show real windows instead of rendering offscreen')
    parser.add_argument('--shared-texture', action='store_true', help='Release each offscreen GPU frame without reading a bitmap')
    parser.add_argument('--breakdown', action='store_true', help='With --pid, include memory per process')
    parser.add_argument('--seconds', type=int, default=40)
    parser.add_argument('--turns', type=int, default=600)
    args = parser.parse_args()
    if args.shared_texture and (args.visible or args.pid is not None):
        parser.error('--shared-texture requires an offscreen --launch.')
    if args.seconds < 5 or args.turns < 1:
        parser.error('Use at least 5 seconds and one turn.')
    if args.pid is not None:
        if args.pid <= 0:
            parser.error('Expected a positive PID')
        for second in range(args.seconds):
            details = [] if args.breakdown else None
            footprint, rss, count = sample(args.pid, details)
            row = dict(second=second, footprintMiB=footprint, rssMiB=rss, processes=count)
            if details is not None:
                row['breakdown'] = details
            print(json.dumps(row), flush=True)
            if second + 1 < args.seconds:
                time.sleep(1)
        sys.exit(0)
    if args.breakdown:
        parser.error('--breakdown requires --pid.')
    if 'tray' in args.launch and (not args.visible or args.seconds < 36):
        parser.error('Tray tests require --visible and at least 36 seconds.')
    for case in args.launch:
        with tempfile.TemporaryDirectory(prefix='xw-memory-') as folder:
            measure(Path(folder).resolve(), case, args.seconds, args.turns, args.visible, args.shared_texture)
