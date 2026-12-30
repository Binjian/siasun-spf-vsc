"""Local JSON bridge. Only an explicitly authorized run may execute embedded code."""

import json
import re
import sys

try:
    from tree_sitter_siasun.jobs import parse_job
    from tree_sitter_siasun.plus import PlusError, compile_plus
    from tree_sitter_siasun.semantics import ControllerProfile, analyze
except ImportError:
    print(json.dumps({"error": "Install tree-sitter-siasun with the jobs and plus modules in the configured Python environment."}))
    sys.exit(0)


def check_job(text, profile, frames):
    job = parse_job(text, profile.dialect, frames=frames)
    issues = [(d, 0) for d in job.diagnostics]
    if job.syntax_valid:
        issues.extend((d, job.instruction_start_byte) for d in analyze(job.instructions, profile).diagnostics)
    # Python nodes use UTF-8 bytes. Walk the unique boundaries once in order
    # to publish absolute UTF-16 offsets, including the job header and BOM.
    issues = issues[:100]
    raw = text.encode()
    offsets = {}
    cursor = units = 0
    for end in sorted({base + pos for d, base in issues for pos in (d.start_byte, d.end_byte)}):
        units += len(raw[cursor:end].decode().encode("utf-16-le")) // 2
        cursor = end
        offsets[end] = units
    return {"diagnostics": [
        {"start": offsets[base + d.start_byte], "end": offsets[base + d.end_byte],
         "code": d.code, "message": d.message, "severity": d.severity}
        for d, base in issues
    ]}


def runtime_diagnostic(error, functions):
    """Prefer a mapped guest line, retaining the caller without echoing a traceback."""
    prefix, _, message = error.message.partition(": ")
    language, _, name = prefix.partition(" ")
    function = functions.get(name)
    if not function or language != function.language:
        return {"error": str(error)[:1000], "line": error.line}

    # Worker wrappers align their line numbers with the original SPF+ body.
    # Reject wrapper frames outside it, including Python's return-type check.
    if language == "python":
        frames = re.findall(r'File "([^"\n]+\.py)", line ([0-9]{1,8})', message)
        # Nested library frames may have overlapping line numbers.
        lines = (n for filename, n in reversed(frames) if filename == frames[0][0])
        detail = message.splitlines()[-1]
    else:
        lines = re.findall(r"host\.(?:rs|spfplus):([0-9]{1,8}):", message)
        detail = next((s for s in message.splitlines() if "error" in s), message.splitlines()[0])
    first = function.line
    last = first + function.body.count("\n")
    line = next((int(n) for n in lines if first <= int(n) < last), error.line)
    return {"error": f"SPF line {error.line}: {prefix}: {detail}"[:1000], "line": line}


def hosted(request, profile):
    # Keep ordinary check/compile usable with just the parser installed.
    try:
        from siasun_spf_compiler import (
            CompileError, ExecutionError, HostRuntime, Op, VirtualRobot, compile_plus_program, run,
        )
        from siasun_spf_compiler.hosts import HostError
    except ImportError:
        raise ValueError("Install siasun-spf-compiler and tree-sitter-siasun with SPF+ HOST support.")

    try:
        program = compile_plus_program(
            request["source"], profile.dialect, hosted=True, profile=profile,
            scratch=request.get("scratch", ()), max_steps=10_000,
        )
    except CompileError as exc:
        result = {"error": str(exc), "line": exc.line}
        if exc.column is not None:
            result["column"] = exc.column
        return result

    # Never serialize guest bodies or intermediate CALL listings as native jobs.
    report = {
        "functions": [
            {"name": f.name, "language": f.language, "parameters": f.parameters, "line": f.line}
            for f in program.hosts.values()
        ],
        "calls": [
            {"name": i.operand, "line": i.line, "job": i.job, "destination": i.dest,
             "arguments": [token.value for token in i.expr]}
            for i in program.code if i.op == Op.HOST_CALL
        ],
        "scratch_used": program.scratch_used,
    }
    if request["mode"] != "run-hosts":
        return report

    allow = request.get("allow")
    if not program.hosts:
        raise ValueError("Declare at least one HOST function before running.")
    if not isinstance(allow, list) or not all(isinstance(tag, str) for tag in allow):
        raise ValueError("Running HOST functions requires explicit language approval.")
    # Check the entire document before any compiler or worker can start.
    for function in program.hosts.values():
        if function.language not in allow:
            return {"error": f"Missing approval for {function.language}.", "line": function.line - 1}

    samples = []

    class RecordingRuntime(HostRuntime):
        def call(self, function, args):
            if len(samples) >= 64:
                raise HostError("Editor run exceeded 64 host calls.")
            value = super().call(function, args)
            samples.append((args, value))
            return value

    robot = VirtualRobot()
    try:
        with RecordingRuntime(allow=allow) as hosts:
            result = run(program, trace=True, hosts=hosts, robot=robot)
    except ExecutionError as exc:
        return runtime_diagnostic(exc, program.hosts)

    # VM trace entries are PCs. Pair just the reached host instructions with
    # their concrete inputs and outputs, including repeated calls in loops.
    reached = (program.code[pc] for pc in result.trace if program.code[pc].op == Op.HOST_CALL)
    report.update(
        registers=result.registers, steps=result.steps, event_count=len(robot.events),
        trace=[
            {"name": i.operand, "language": program.hosts[i.operand].language, "line": i.line,
             "job": i.job, "destination": i.dest, "arguments": args, "result": value}
            for i, (args, value) in zip(reached, samples, strict=True)
        ],
    )
    return report


def execute(request):
    text = request["source"]
    dialect = request["dialect"]
    settings = request.get("profile", {})
    if not isinstance(settings, dict) or settings.get("dialect", dialect) != dialect:
        raise ValueError("Check the controller profile for the selected dialect.")
    frames = settings.pop("frames", None)
    settings["dialect"] = dialect
    profile = ControllerProfile(**settings)
    if request["mode"] in ("inspect-hosts", "run-hosts"):
        return hosted(request, profile)
    if request["mode"] == "check":
        return check_job(text, profile, frames)
    if request["mode"] != "compile":
        raise ValueError("Unknown editor command.")
    output = compile_plus(text, dialect, profile=profile, scratch=request.get("scratch", ()))
    return {"main": output.main, "jobs": output.jobs, "scratch": output.scratch_used}


try:
    print(json.dumps(execute(json.load(sys.stdin)), ensure_ascii=False))
except PlusError as exc:
    print(json.dumps({"error": str(exc), "line": exc.line, "column": exc.column}))
except (KeyError, OSError, TypeError, ValueError) as exc:
    print(json.dumps({"error": str(exc)}))
