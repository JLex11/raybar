"""Compare GJS and local native workers against the same temporary history on Linux."""
import json
import os
import shutil
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path


def session(program, database, seed=False):
    started = time.perf_counter()
    process = subprocess.Popen(
        [str(program)] if program.name == "spotlight-worker" else ["gjs", "-m", str(program)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, text=True, env=dict(os.environ, XDG_DATA_HOME=str(database.parent)),
    )
    sequence = 0

    def request(op, **params):
        nonlocal sequence
        sequence += 1
        print(json.dumps(dict(id=sequence, op=op, params=params)), file=process.stdin, flush=True)
        response = json.loads(process.stdout.readline())
        if response["id"] != sequence or not response["ok"]:
            raise RuntimeError(response)
        return response["result"]

    def usage():
        proc = Path("/proc") / str(process.pid)
        fields = (proc / "stat").read_text().split()
        ticks = int(fields[13]) + int(fields[14])
        rss = int((proc / "statm").read_text().split()[1])
        return ticks / os.sysconf("SC_CLK_TCK"), rss * os.sysconf("SC_PAGE_SIZE") / 1048576

    try:
        if json.loads(process.stdout.readline()).get("event") != "ready":
            raise RuntimeError("Worker not ready")
        start = time.perf_counter()
        entries = request("db.init", path=str(database))["entries"]
        metrics = {"ready_ms": (start - started) * 1000, "open_ms": (time.perf_counter() - start) * 1000}
        if seed:
            request("db.close")
            return
        if len(entries) != 10000:
            raise RuntimeError("Unexpected history length")
        samples = {}
        for label, op, args in [
            ("fts", "db.search", dict(query="informe", pinned=False, excludePinned=False,
                                     tag=None, excludeTagged=False, type=None)),
            ("emoji", "emoji.query", dict(mode="emoji", query="perro", category="recent", skinTone=0, limit=12)),
            ("kaomoji", "emoji.query", dict(mode="kaomoji", query="", category="recent", skinTone=0, limit=12)),
        ]:
            durations = []
            for i in range(110):
                start = time.perf_counter()
                result = request(op, **args)
                if i >= 10:
                    durations.append((time.perf_counter() - start) * 1000)
            samples[label] = result["ids" if label == "fts" else "items"]
            if not samples[label] or (label == "fts" and len(samples[label]) != 100):
                raise RuntimeError(f"Unexpected {label} results")
            metrics[label + "_p50_ms"] = statistics.median(durations)
            metrics[label + "_p95_ms"] = sorted(durations)[94]
        cpu, metrics["rss_mib"] = usage()
        time.sleep(1)
        metrics["idle_cpu_ms"] = (usage()[0] - cpu) * 1000
        request("db.close")
        return samples, metrics
    finally:
        process.stdin.close()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
        process.stdout.close()


def compare(folder, programs):
    seed = folder / "seed.db"
    session(programs[0], seed, seed=True)
    with closing(sqlite3.connect(seed)) as db, db:
        db.executemany(
            "INSERT INTO clipboard(type, content, pinned, datetime) VALUES ('Text', ?, 0, CURRENT_TIMESTAMP)",
            [(f"{'informe' if i % 100 == 0 else 'sample'} {i} " + "clipboard " * 20,) for i in range(10000)],
        )
    baseline = None
    runs = [[], []]
    for iteration in range(4):
        for index in (0, 1) if iteration % 2 == 0 else (1, 0):
            path = folder / f"run-{iteration}-{index}.db"
            shutil.copyfile(seed, path)
            samples, metrics = session(programs[index], path)
            if baseline is None:
                baseline = samples
            elif samples != baseline:
                raise RuntimeError("Different search results")
            runs[index].append(metrics)
    for label, results in zip(("reference", "integrated"), runs):
        print(label, {k: round(statistics.median(row[k] for row in results), 3) for k in results[0]})


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Pass the reference and integrated worker paths")
    with tempfile.TemporaryDirectory() as directory:
        compare(Path(directory), [Path(arg).resolve(strict=True) for arg in sys.argv[1:]])
