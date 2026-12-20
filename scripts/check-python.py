"""Compile and exercise only the bundled Python fixtures, outside the model loop.

Run with python -I -B scripts/check-python.py (Python 3.9+). No report, patch,
path or command is accepted as input. Hidden cases stay out of model prompts.
"""

import io
import json
import subprocess
import sys
from contextlib import contextmanager
from functools import cache
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
# Covers every original and all allowed Python repairs. Review source changes
# before updating this pin. The source manifest does not include model output.
APPROVED = "747a9cdbfd5e7517d38a489c4701de404f197ba24cf659c2e14eaae50715374a"


def catalog():
    # Use the grader's trusted catalog, including spelling alternatives that
    # aren't stored in the dataset. Pin the complete result before compiling.
    script = """
    const {variantsFor}=require('./src/projects.cjs');
    const tasks={};
    for (const group of ['code','tools','repair']) {
      for (const q of require('./datasets/harness-'+group+'.json')) {
        const files=Object.fromEntries(Object.entries(q.files).filter(([p])=>p.endsWith('.py')));
        if (!Object.keys(files).length) continue;
        let variants=[files];
        for (const path of new Set((q.edits||[]).map(e=>e.path))) {
          if (!Object.hasOwn(files,path)) continue;
          const choices=variantsFor(q,path);
          if (!choices.length) throw Error('Missing Python variant: '+path);
          variants=variants.flatMap(v=>choices.map(text=>({...v,[path]:text})));
        }
        tasks[Number(q.id.slice(-2))]=q.edits?[files,...variants]:[files];
      }
    }
    process.stdout.write(JSON.stringify(tasks));
    """
    data = subprocess.check_output(["node", "-e", script], cwd=ROOT, timeout=30)
    return {int(n): revisions for n, revisions in json.loads(data).items()}


@cache
def compiled(path, source):
    return compile(source, path, "exec", dont_inherit=True)


# Each entry pairs a positional argument tuple with the required result.
CASES = {
    25: ("serialize", [((0,), {"ttft_s": 0.0}), ((1,), {"ttft_s": 0.001}),
                       ((2250.5,), {"ttft_s": 2.2505})]),
    28: ("to_report", [
        (({"model": "L", "sample_count": 0, "total": 5},), {"name": "L", "samples": 0}),
        (({"model": "量化", "sample_count": 17},), {"name": "量化", "samples": 17}),
    ]),
    30: ("delay", [((1,), 250), ((3,), 1000), ((4,), 2000), ((5,), 3000), ((70,), 3000)]),
    32: ("classify", [((40,), "normal"), ((75,), "warm"), ((82,), "warm"),
                      ((85,), "critical"), ((99,), "critical")]),
    33: ("input_budget", [((4096, 500, 100), 3464), ((64, 16, 16), 0),
                          ((64, 16, 15), 1), ((128, 127, 1), 0)]),
    53: ("batches", [((0, 7), 0), ((1, 1), 1), ((14, 7), 2), ((15, 7), 3),
                     ((2**60 + 1, 8), 2**57 + 1)]),
    54: ("path", [(("台式", 0), "reports/台式/round-000.json"),
                  (("lab", 99), "reports/lab/round-099.json"),
                  (("gpu", 1234), "reports/gpu/round-1234.json")]),
    56: ("pending", [
        ((["C", "B", "A", "D"], {"B", "A"}, {"A"}), ["C", "D"]),
        ((["x", "y"], set(), {"x", "y"}), []), (([], set(), set()), []),
    ]),
    60: ("mean", [(([None, 0],), 0.0), (([20, 0, None, 1],), 7.0),
                  (([None, None],), None), (([],), None), (([0.25, 0.75],), 0.5)]),
}


def checks(number, files):
    # Minimal substitutes for the Flask decorator and queue. No network I/O.
    routes = []

    def route(method):
        def register(path):
            routes.append((method, path))
            return lambda handler: handler
        return register

    app = SimpleNamespace(delete=route("DELETE"), post=route("POST"))
    api = SimpleNamespace(app=app, queue=SimpleNamespace(cancel=lambda job: ("cancelled", job)))
    env = {"__name__": "_fixture.cancel", "__package__": "_fixture"}
    with patch.dict(sys.modules, {"_fixture": api}):
        for path, text in files.items():
            exec(compiled(path, text), env)

    if number in CASES:
        name, pairs = CASES[number]
        for args, expected in pairs:
            yield env[name](*args), expected
    elif number == 26:
        rows = [SimpleNamespace(id=i, t=t) for i, t in enumerate((9, 10, 10, 19, 20))]
        for lo, hi, ids in [(10, 20, [1, 2, 3]), (20, 21, [4]), (10, 10, [])]:
            yield env["select"](rows, lo, hi), ids
    elif number == 29:
        for argv, expected in [([], True), (["--resume"], True), (["--no-resume"], False),
                               (["--no-resume", "--resume"], True)]:
            yield env["parser"].parse_args(argv).resume, expected
    elif number == 31:
        yield routes, [("DELETE", "/v3/jobs/<job_id>")]
        for job in ("0", "batch-023"):
            yield env["cancel"](job), ("cancelled", job)
    elif number == 35:
        # Exercise real newline, BOM and CSV handling on an in-memory byte stream.
        data = io.BytesIO()

        @contextmanager
        def open_csv(path, mode="r", **options):
            data.seek(0)
            if mode == "w":
                data.truncate()
            stream = io.TextIOWrapper(data, **options)
            try:
                yield stream
            finally:
                stream.detach()

        env["open"] = open_csv
        rows = [["卡", "备注"], ["A", 'x;"y"'], ["B", "两\n行"], ["C", ""]]
        env["dump"]("data.csv", rows)
        yield data.getvalue().startswith("卡;备注\r\n".encode("utf-8-sig")), True
        yield env["load"]("data.csv"), rows
        data.seek(0)
        data.truncate()
        yield env["load"]("empty.csv"), []
    elif number == 45:
        # Read-only diagnosis. Confirm the original unit bug and decoy function.
        yield env["normalize_bytes"](3072), 3.0
        for us, ms in [(0, 0.0), (125, 0.125), (2_500_000, 2500.0)]:
            yield env["normalize_latency"](us) * 1000, ms
    elif number == 52:
        key = env["cache_key"]
        row = {"model": " x ", "quant": "q4", "ctx": 2048}
        other = {**row, "ctx": "2048"}
        yield key(row), (" x ", "q4", 2048)
        store = {key(row): 1, key(other): 2}
        yield len(store), 2
        env["purge"](store, {**row, "quant": "Q4"})
        yield len(store), 2
        env["purge"](store, row)
        yield store, {(" x ", "q4", "2048"): 2}
    else:
        raise ValueError(f"Missing Python checks for task {number}")


def main():
    if len(sys.argv) != 1:
        raise SystemExit("This bundled test accepts no arguments")
    tasks = catalog()
    if sha256(json.dumps(tasks, sort_keys=True).encode("ascii")).hexdigest() != APPROVED:
        raise SystemExit("Unreviewed Python fixtures. Refusing to execute.")

    count = cases = controls = variants = 0
    for number, revisions in tasks.items():
        for index, files in enumerate(revisions):
            original = len(revisions) > 1 and index == 0
            for case, (actual, expected) in enumerate(checks(number, files), 1):
                if actual != expected or type(actual) is not type(expected):
                    if original:
                        controls += 1
                        break
                    raise AssertionError(f"Harness {number}, variant {index}, test {case} failed")
            else:
                if original:
                    raise AssertionError(f"Harness {number} failed to detect original bug")
                cases += case
                count += case if index <= 1 else 0
                variants += int(index > 0)
    print(json.dumps({
        "tasks": len(tasks), "files": sum(len(revs[0]) for revs in tasks.values()),
        "compiled": compiled.cache_info().currsize, "corrected_variants": variants,
        "hidden_cases": count, "passed_including_alternatives": cases,
        "original_bugs_detected": controls,
    }))


if __name__ == "__main__":
    main()
