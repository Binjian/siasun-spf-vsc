"""Local JSON bridge for explicit editor commands. Never open source-supplied paths."""

import json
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


def execute(request):
    text = request["source"]
    dialect = request["dialect"]
    settings = request.get("profile", {})
    if not isinstance(settings, dict) or settings.get("dialect", dialect) != dialect:
        raise ValueError("Check the controller profile for the selected dialect.")
    frames = settings.pop("frames", None)
    settings["dialect"] = dialect
    profile = ControllerProfile(**settings)
    if request["mode"] == "check":
        return check_job(text, profile, frames)
    output = compile_plus(text, dialect, profile=profile, scratch=request.get("scratch", ()))
    return {"main": output.main, "jobs": output.jobs, "scratch": output.scratch_used}


try:
    print(json.dumps(execute(json.load(sys.stdin)), ensure_ascii=False))
except PlusError as exc:
    print(json.dumps({"error": str(exc), "line": exc.line, "column": exc.column}))
except (TypeError, ValueError) as exc:
    print(json.dumps({"error": str(exc)}))
