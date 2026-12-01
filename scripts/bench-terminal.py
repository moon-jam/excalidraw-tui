#!/usr/bin/env python3
# Compares excalidraw-tui with Excalidraw in terminal-browser (github.com/zenbu-labs/terminal-browser),
# a Chromium in the terminal, end to end in a real kitty window: the same drags as
# scripts/bench.ts, a right-click menu, and help dialog wheel ticks, timed from writing the
# input to the first kitty graphics command the editor writes back, with CPU and the physical
# footprint of every process of each editor. Python, because it needs a pseudo-terminal between
# kitty and the editor, which Node cannot open without a native module.
#
# macOS, kitty, and terminal-browser on PATH. Run `npm run build` first, then
# `python3 scripts/bench-terminal.py`. It opens its own kitty window, runs the cases there in
# turn, and prints medians with ranges; `--rounds N` and `--cases a,b` narrow it, and
# `--terminal ghostty`, `wezterm`, or `iterm` runs them in that terminal instead.
import argparse, fcntl, functools, http.server, json, os, pty, re, select, shlex, shutil, signal
import statistics, struct, subprocess, sys, tempfile, termios, threading, time, tty

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURE = os.path.join(REPO, "tests/fixtures/one-box.excalidraw")
TB_PATH = "/Caskroom/terminal-browser/"
# terminal-browser redraws its window border, ten thin images, every 0.1 s in this setup.
BORDER = {(2770, 15), (2800, 31), (46, 1614), (21, 15), (25, 15)}
APC = re.compile(rb"\x1b_G([^;\x1b]*)")
PAGE = """import React from "react";
import { createRoot } from "react-dom/client";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import drawing from "./one-box.json";
window.EXCALIDRAW_ASSET_PATH = "/";
createRoot(document.getElementById("root")).render(
  <div style={{ position: "fixed", inset: 0 }}>
    <Excalidraw initialData={{ elements: drawing.elements }} theme="dark" excalidrawAPI={(api) => { window.api = api; }} />
  </div>,
);
"""


def cases(work, port):
    run = os.path.join(work, "run.excalidraw")
    cli = ["node", os.path.join(REPO, "dist/cli.js")]
    bun = shutil.which("bun") or os.path.expanduser("~/.bun/bin/bun")
    return {
        "tui": ("tui", cli + [run]),
        "tui-60": ("tui", cli + ["--max-fps", "60", run]),
        "tui-nocap": ("tui", cli + ["--max-fps", "0", run]),
        "tui-bun": ("tui", [bun] + cli[1:] + [run]),
        "tb-excalidraw.com": ("tb", ["terminal-browser", "open", "https://excalidraw.com/", "--no-merge"]),
        "tb-localhost": ("tb", ["terminal-browser", "open", f"http://127.0.0.1:{port}/", "--no-merge"]),
    }


def build_page(work):
    # The same @excalidraw/excalidraw that excalidraw-tui bundles, with nothing else.
    page = os.path.join(work, "page")
    os.makedirs(page)
    with open(os.path.join(page, "main.jsx"), "w") as f:
        f.write(PAGE)
    shutil.copy(FIXTURE, os.path.join(page, "one-box.json"))
    out = os.path.join(page, "out")
    shutil.copytree(os.path.join(REPO, "node_modules/@excalidraw/excalidraw/dist/prod/fonts"), os.path.join(out, "fonts"))
    with open(os.path.join(out, "index.html"), "w") as f:
        f.write('<!doctype html><meta charset="utf-8"><title>Excalidraw</title><link rel="stylesheet" href="main.css">'
                '<body style="margin:0"><div id="root"></div><script type="module" src="main.js"></script>')
    subprocess.run(
        ["npx", "esbuild", os.path.join(page, "main.jsx"), "--bundle", "--minify", "--splitting", "--format=esm",
         "--conditions=production", f"--outdir={out}", "--define:process.env.NODE_ENV=\"production\"",
         "--define:process.env.IS_PREACT=\"false\"", "--loader:.json=json", "--loader:.woff2=file",
         "--jsx=automatic", "--log-level=error"],
        cwd=REPO, env={**os.environ, "NODE_PATH": os.path.join(REPO, "node_modules")}, check=True,
    )
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=out)
    handler.log_message = lambda *args: None
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def terminal_browser(*args):
    # Without a terminal and kitty's window variables: terminal-browser asks kitty about its
    # window through the terminal, and the answer would go to the editor instead.
    env = {k: v for k, v in os.environ.items() if not k.startswith("KITTY_WINDOW") and k != "KITTY_LISTEN_ON"}
    options = dict(stdin=subprocess.DEVNULL, start_new_session=True, env=env, capture_output=True, text=True, timeout=30)
    key = re.search(r"^(\d+-\d+)", subprocess.run(["terminal-browser", "ls", "--all"], **options).stdout, re.M)
    if not key:
        return ""
    return subprocess.run(["terminal-browser", "action", "--browser", key.group(1), "--", *args], **options).stdout.strip()


class Session:
    def __init__(self, kind, command):
        self.kind, self.command = kind, command
        self.rows, self.cols, self.xpix, self.ypix = struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8))
        self.pid, self.master = pty.fork()
        if self.pid == 0:
            os.execvp(command[0], command)
        fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack("HHHH", self.rows, self.cols, self.xpix, self.ypix))
        self.lock = threading.Lock()
        self.frames = []
        self.modes = set()
        self.last_output = time.monotonic()
        self.phase = "open"
        self.memory = {}
        self.by_process = {}
        self.done = threading.Event()
        for target in (self.pump_out, self.pump_in, self.sample):
            threading.Thread(target=target, daemon=True).start()

    def pump_out(self):
        tail = b""
        while not self.done.is_set():
            if not select.select([self.master], [], [], 0.1)[0]:
                continue
            try:
                data = os.read(self.master, 1 << 20)
            except OSError:
                return
            if not data:
                return
            now = time.monotonic()
            os.write(1, data)
            chunk = tail + data
            with self.lock:
                for match in APC.finditer(chunk):
                    keys = match.group(1)
                    if match.start() < len(tail) or b"a=q" in keys or b"a=d" in keys:
                        continue
                    size = tuple(int(m.group(1)) for m in re.finditer(rb"(?:^|,)[sv]=(\d+)", keys))
                    if size not in BORDER:
                        self.frames.append(now)
                for mode, pattern in (("pixels", rb"\x1b\[\?1016h"), ("keys", rb"\x1b\[>\d+u")):
                    if re.search(pattern, chunk):
                        self.modes.add(mode)
            self.last_output = now
            tail = chunk[-256:]

    def pump_in(self):
        while not self.done.is_set():
            if select.select([0], [], [], 0.1)[0]:
                os.write(self.master, os.read(0, 65536))

    def pids(self):
        listing = subprocess.run(["ps", "-axo", "pid=,ppid=,args="], capture_output=True, text=True).stdout
        procs = [(int(p), int(pp), a) for p, pp, a in (r.split(None, 2) for r in listing.splitlines() if len(r.split(None, 2)) == 3)]
        pids = {self.pid}
        for _ in range(4):
            pids |= {p for p, pp, _ in procs if pp in pids}
        if self.kind == "tb":
            pids |= {p for p, _, a in procs if TB_PATH in a and "agent-browser" not in a and not re.search(r"main\.js (ls|action|shutdown)", a)}
        return sorted(pids)

    def sample(self):
        while not self.done.is_set():
            out = subprocess.run(["footprint"] + [x for p in self.pids() for x in ("-p", str(p))], capture_output=True, text=True).stdout
            total = 0.0
            for name, value, unit in re.findall(r"^(.*?) \[\d+\]: .*?Footprint: ([\d.]+) (KB|MB|GB)", out, re.M):
                mb = float(value) * {"KB": 1 / 1024, "MB": 1, "GB": 1024}[unit]
                total += mb
                if self.phase == "drag":
                    self.by_process[name.strip()] = max(self.by_process.get(name.strip(), 0), round(mb))
            if total:
                self.memory.setdefault(self.phase, []).append(total)
            time.sleep(0.3)

    def cpu(self, pids):
        out = subprocess.run(["ps", "-o", "time=", "-p", ",".join(map(str, pids))], capture_output=True, text=True).stdout
        return sum(sum(float(part) * 60 ** i for i, part in enumerate(reversed(t.split(":")))) for t in out.split())

    def mouse(self, button, x, y, end="M"):
        # x and y are fractions of the window.
        px, py = (x * self.xpix, y * self.ypix) if "pixels" in self.modes else (x * self.cols, y * self.rows)
        os.write(self.master, f"\x1b[<{button};{int(px) + 1};{int(py) + 1}{end}".encode())

    def key(self, kitty, legacy):
        os.write(self.master, kitty if "keys" in self.modes else legacy)

    def timed(self, send):
        quiet = time.monotonic()
        while time.monotonic() - self.last_output < 0.05 and time.monotonic() - quiet < 1:
            time.sleep(0.002)
        with self.lock:
            before = len(self.frames)
        sent = time.monotonic()
        send()
        while time.monotonic() - sent < 1:
            with self.lock:
                if len(self.frames) > before:
                    return (self.frames[before] - sent) * 1000
            time.sleep(0.0005)
        return None

    def close(self):
        self.done.set()
        try:
            os.killpg(os.getpgid(self.pid), signal.SIGTERM)
        except OSError:
            pass


def median(values):
    got = sorted(v for v in values if v is not None)
    return {"ms": round(got[len(got) // 2], 1) if got else None, "missed": len(values) - len(got)}


def measure(name, kind, command):
    s = Session(kind, command)
    result = {"case": name, "window": f"{s.xpix}x{s.ypix}"}
    try:
        started = time.monotonic()
        if kind == "tui":
            while not s.frames and time.monotonic() - started < 30:
                time.sleep(0.01)
        else:
            ready = lambda: terminal_browser("eval", '!!document.querySelector("canvas.interactive")') == "true"
            while not ready() and time.monotonic() - started < 60:
                time.sleep(0.3)
            if "excalidraw.com" in command[2]:
                elements = json.dumps(json.dumps(json.load(open(FIXTURE))["elements"]))
                terminal_browser("eval", f'localStorage.setItem("excalidraw", {elements}); localStorage.setItem("excalidraw-state", JSON.stringify({{theme: "dark"}})); location.reload(); 1')
                time.sleep(1)
                while not ready() and time.monotonic() - started < 90:
                    time.sleep(0.3)
        result["open_ms"] = round((time.monotonic() - started) * 1000)
        time.sleep(3)
        # A click on the empty canvas gives the page the keyboard.
        s.mouse(0, 0.9, 0.85)
        s.mouse(0, 0.9, 0.85, "m")
        time.sleep(0.5)

        s.phase = "drag"
        pids = s.pids()
        s.key(b"\x1b[114u\x1b[114;1:3u", b"r")
        time.sleep(0.2)
        s.mouse(0, 0.376, 0.32)
        drag = [s.timed(lambda i=i: s.mouse(32, 0.376 + i * 0.0025, 0.32 + i * 0.0019)) for i in range(1, 121)]
        s.mouse(0, 0.677, 0.551, "m")
        time.sleep(0.3)
        s.key(b"\x1b[114u\x1b[114;1:3u", b"r")
        time.sleep(0.2)
        s.mouse(0, 0.585, 0.19)
        cpu, t0, n = s.cpu(pids), time.monotonic(), 0
        while time.monotonic() - t0 < 5:
            n += 1
            s.mouse(32, 0.585 + (n % 300) * 0.00084, 0.19 + (n % 150) * 0.00128)
            while time.monotonic() < t0 + n / 120:
                time.sleep(0.0005)
        t1 = time.monotonic()
        cpu = s.cpu(pids) - cpu
        s.mouse(0, 0.75, 0.38, "m")
        with s.lock:
            times = [t for t in s.frames if t0 <= t <= t1]
        bursts = sum(1 for a, b in zip([-1.0] + times, times) if b - a > 0.003)
        s.phase = "after"
        time.sleep(2)

        menu = []
        for _ in range(10):
            menu.append(s.timed(lambda: (s.mouse(2, 0.5, 0.75), s.mouse(2, 0.5, 0.75, "m"))))
            time.sleep(0.4)
            s.key(b"\x1b[27u\x1b[27;1:3u", b"\x1b")
            time.sleep(0.4)
        s.key(b"\x1b[63;2u\x1b[63;2:3u", b"?")
        time.sleep(1.5)
        wheel = [s.timed(lambda i=i: s.mouse(65 if i // 10 % 2 == 0 else 64, 0.5, 0.5)) for i in range(30)]
        s.key(b"\x1b[27u\x1b[27;1:3u", b"\x1b")
        time.sleep(0.5)

        mean = lambda phase: round(statistics.mean(s.memory.get(phase, [0])))
        result.update(
            drag=median(drag), fps=round(bursts / (t1 - t0)), cpu=round(cpu / (t1 - t0) * 100),
            menu=median(menu), help_wheel=median(wheel),
            memory_open=mean("open"), memory_drag=mean("drag"), memory_peak=round(max(s.memory.get("drag", [0]))),
            memory_by_process=s.by_process,
        )
        if kind == "tb":
            time.sleep(1)
            check = "window.api.getSceneElements().length" if "127.0.0.1" in command[2] else 'JSON.parse(localStorage.getItem("excalidraw")).filter(e => !e.isDeleted).length'
            result["elements"] = terminal_browser("eval", check)
        else:
            s.key(b"\x1b[115;5u\x1b[115;5:3u", b"\x13")
            time.sleep(1.5)
            result["elements"] = len([e for e in json.load(open(command[-1]))["elements"] if not e.get("isDeleted")])
    except Exception as error:
        result["error"] = repr(error)
    finally:
        s.close()
    return result


def inside(args):
    work = tempfile.mkdtemp(prefix="bench-terminal-")
    port = build_page(work)
    table = cases(work, port)
    names = args.cases.split(",")
    saved = termios.tcgetattr(0)
    tty.setraw(0)
    try:
        with open(args.results, "w") as out:
            for round_ in range(args.rounds):
                for k in range(len(names)):
                    name = names[(round_ + k) % len(names)]
                    kind, command = table[name]
                    shutil.copy(FIXTURE, os.path.join(work, "run.excalidraw"))
                    out.write(json.dumps(measure(name, kind, command)) + "\n")
                    out.flush()
                    subprocess.run(["terminal-browser", "shutdown"], capture_output=True)
                    subprocess.run(["pkill", "-f", os.path.join(REPO, "dist/cli.js")], capture_output=True)
                    time.sleep(1)
                    os.write(1, b"\x1b[?1016l\x1b[?1006l\x1b[?1003l\x1b[<u\x1b_Ga=d\x1b\\\x1b[?1049l\x1b[?25h\x1b[2J")
                    time.sleep(2)
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)
        shutil.rmtree(work, ignore_errors=True)
        # Ghostty and iTerm2 keep running after the window closes, so the caller waits for this.
        open(args.results + ".done", "w").close()


def report(path):
    rows = [json.loads(line) for line in open(path)]
    spread = lambda vs: f"{statistics.median(vs)} ({min(vs)} to {max(vs)})" if vs else "-"
    names = list(dict.fromkeys(r["case"] for r in rows))
    print("window", rows[0].get("window"), "pixels;", "median of each case's runs, range in parentheses")
    for name in names:
        rs = [r for r in rows if r["case"] == name and "error" not in r]
        errors = [r["error"] for r in rows if r["case"] == name and "error" in r]
        print(f"\n{name}: {len(rs)} runs, elements {[r.get('elements') for r in rs]}" + (f", errors {errors}" if errors else ""))
        for label, get in [
            ("drag move to frame, ms", lambda r: r["drag"]["ms"]),
            ("frames a second at 120 moves a second", lambda r: r["fps"]),
            ("CPU while dragging, %", lambda r: r["cpu"]),
            ("context menu, ms", lambda r: r["menu"]["ms"]),
            ("help dialog wheel tick, ms", lambda r: r["help_wheel"]["ms"]),
            ("memory after opening, MB", lambda r: r["memory_open"]),
            ("memory average while dragging, MB", lambda r: r["memory_drag"]),
            ("memory peak while dragging, MB", lambda r: r["memory_peak"]),
        ]:
            print(f"  {label:40} {spread([v for v in map(get, rs) if v is not None])}")
        missed = [(r["drag"]["missed"], r["menu"]["missed"], r["help_wheel"]["missed"]) for r in rs]
        print(f"  {'inputs that drew no frame (drag, menu, wheel)':40} {missed}")
        if rs:
            print(f"  {'peak footprint by process, last run, MB':40} {rs[-1]['memory_by_process']}")


def launch(terminal, inner, work, done):
    # A window of the terminal's own, run as the user runs it.
    if terminal == "kitty":
        # A remote control socket, so terminal-browser can ask kitty about the window.
        subprocess.run(
            ["kitty", "--title", "bench-terminal", "-o", "confirm_os_window_close=0", "-o", "allow_remote_control=socket-only",
             "-o", "macos_quit_when_last_window_closed=yes", "--listen-on", f"unix:{work}/kitty.sock", *inner],
            check=True,
        )
        return
    if terminal == "wezterm":
        subprocess.run(["wezterm", "start", "--always-new-process", "--", *inner], check=True)
        return
    # Ghostty and iTerm2 start the command without the shell's PATH, where node is.
    inner = ["/usr/bin/env", f"PATH={os.environ['PATH']}", *inner]
    if terminal == "ghostty":
        window = subprocess.Popen(["/Applications/Ghostty.app/Contents/MacOS/ghostty", "-e", *inner])
    else:
        command = " ".join(shlex.quote(part) for part in inner)
        script = f'tell application "iTerm" to create window with default profile command {json.dumps(command)}'
        subprocess.run(["osascript", "-e", script], check=True, capture_output=True)
        window = None
    while not os.path.exists(done):
        time.sleep(1)
    if window:
        window.terminate()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--terminal", choices=["kitty", "ghostty", "wezterm", "iterm"], default="kitty")
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--cases", default="tui,tui-60,tui-nocap,tui-bun,tb-excalidraw.com,tb-localhost")
    parser.add_argument("--results", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.results:
        return inside(args)
    work = tempfile.mkdtemp(prefix="bench-terminal-")
    results = os.path.join(work, "results.jsonl")
    inner = [sys.executable, os.path.abspath(__file__), "--rounds", str(args.rounds), "--cases", args.cases, "--results", results]
    launch(args.terminal, inner, work, results + ".done")
    print("terminal", args.terminal)
    report(results)
    shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
