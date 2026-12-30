"""VS Code bridge for explicitly reviewed local SDKs. One JSON request per process."""

import hashlib
import json
import sys
from dataclasses import asdict
from pathlib import Path

try:
    from siasun_spf_compiler import (
        CompileError,
        ExecutionError,
        HostRuntime,
        LibraryCallResult,
        Op,
        VirtualRobot,
        compile_plus_program,
        library_imports,
        load_libraries,
        run,
    )
    from siasun_spf_compiler.hosts import HostError
    from tree_sitter_siasun.plus import (
        LibrarySignature,
        LibraryType,
        PlusError,
        compile_hosted,
    )
    from tree_sitter_siasun.profile import ControllerProfile
except ImportError:
    print(
        json.dumps(
            {
                "error": "Install tree-sitter-siasun and siasun-spf-compiler from spf-libraries-phase10-v1."
            }
        )
    )
    sys.exit(0)


def catalog(sdk):
    # Only portable signature data goes to language features and guidance.
    return {
        name: {
            "language": lib.language,
            "link": lib.link,
            "functions": {
                symbol: {
                    key: value
                    for key, value in asdict(api).items()
                    if key in {"parameters", "input_types", "result_type"}
                }
                for symbol, api in lib.functions.items()
            },
        }
        for name, lib in sdk.libraries.items()
    }


def signatures(libraries):
    """Restore only inert signature objects for checking a generated edit."""

    def declared(data):
        return LibraryType(
            data["kind"],
            data["name"],
            tuple(tuple(pair) for pair in data["fields"]),
            data["length"],
        )

    def signature(api):
        parameters = tuple(api["parameters"])
        if api["result_type"] is None:
            if api["input_types"]:
                raise ValueError("Invalid untyped API.")
            return parameters
        return LibrarySignature(
            parameters,
            tuple(map(declared, api["input_types"])),
            declared(api["result_type"]),
        )

    return {
        name: {key: signature(api) for key, api in lib["functions"].items()}
        for name, lib in libraries.items()
    }


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def snapshot(request, manifest, sdk, metadata):
    # Bind a review to the actual source, options, selected headers and binaries.
    # Transitive dependencies and the local compiler must still be trusted.
    files, directories = {manifest}, set()
    for lib in sdk.libraries.values():
        files.update((lib.header, lib.binary))
        if lib.import_library:
            files.add(lib.import_library)
        directories.update(lib.include_dirs)
    inputs = {
        "request": {
            key: request.get(key)
            for key in ("source", "dialect", "profile", "scratch", "link", "manifest")
        },
        "catalog": metadata,
        "hashes": {str(path): digest(path) for path in files},
    }
    raw = json.dumps(inputs, sort_keys=True, allow_nan=False).encode()
    return hashlib.sha256(raw).hexdigest(), sorted(map(str, files | directories)), inputs["hashes"]


def authorize(source, request):
    imports = library_imports(source)
    allowed = request.get("allow")
    if (
        not imports
        or not isinstance(allowed, list)
        or not all(isinstance(name, str) for name in allowed)
        or len(allowed) != len(imports)
        or set(allowed) != set(imports)
    ):
        raise ValueError("Approve exactly the imported libraries before running.")
    if not request.get("fingerprint"):
        raise ValueError("Inspect these libraries before running.")


def trace_value(value):
    if isinstance(value, tuple):
        return list(value)
    if type(value) in (int, float):
        return value
    return "<handle>"


def trace_arguments(function, args):
    """Show one value per declared parameter, even for flattened VM inputs."""
    if function.result_type is None:
        return [trace_value(v) for v in args]
    values = []
    offset = 0
    for t in function.input_types:
        width = len(t.fields) if t.kind == "STRUCT" else t.length or 1
        lanes = args[offset:offset + width]
        offset += width
        if t.kind == "STRING":
            values.append(bytes(map(int, lanes)).rstrip(b"\0").decode("utf-8"))
        elif t.kind == "STRUCT":
            values.append({field[0]: v for field, v in zip(t.fields, lanes, strict=True)})
        elif t.kind in ("ARRAY", "BUFFER", "INOUT"):
            values.append(list(lanes))
        else:
            values.append(trace_value(lanes[0]))
    return values


def simulate(program, sdk):
    samples = []

    class RecordingRuntime(HostRuntime):
        def call(self, function, args):
            if len(samples) >= 64:
                raise HostError("Editor run exceeded 64 library calls.")
            result = super().call(function, args)
            sample = {"arguments": trace_arguments(function, args)}
            if isinstance(result, LibraryCallResult):
                sample.update(result=trace_value(result.value), inout=result.inout)
            else:
                sample["result"] = trace_value(result)
            samples.append(sample)
            return result

    with RecordingRuntime(libraries=sdk) as hosts:
        result = run(program, trace=True, hosts=hosts, robot=VirtualRobot())
    reached = (
        program.code[pc] for pc in result.trace if program.code[pc].op == Op.HOST_CALL
    )
    return {
        "registers": result.registers,
        "steps": result.steps,
        "trace": [
            {
                "name": ins.operand,
                "line": ins.line,
                "destination": ins.dest,
                **sample,
            }
            for ins, sample in zip(reached, samples, strict=True)
        ],
    }


def execute(request, report):
    source, mode, dialect = request["source"], request["mode"], request["dialect"]
    settings = dict(request.get("profile", {}))
    if settings.get("dialect", dialect) != dialect:
        raise ValueError("Controller profile dialect mismatch.")
    settings.pop("frames", None)
    settings["dialect"] = dialect
    options = {
        "scratch": request.get("scratch", ()),
        "profile": ControllerProfile(**settings),
    }
    if mode == "check-libraries":
        # No SDK path or native code is used when validating a proposed edit.
        compile_hosted(
            source, dialect, libraries=signatures(request["libraries"]), **options
        )
        report["imports"] = list(library_imports(source))
        return
    if mode not in ("inspect-sdk", "inspect-libraries", "run-libraries"):
        raise ValueError("Unknown library command.")
    running = mode == "run-libraries"
    if running:
        authorize(source, request)
    manifest = Path(request["manifest"])
    if not manifest.is_absolute():
        raise ValueError("Choose an absolute SDK manifest path.")
    sdk = load_libraries(manifest, link=request.get("link"))
    metadata = catalog(sdk)
    stamp, files, hashes = snapshot(request, manifest, sdk, metadata)
    if running and stamp != request["fingerprint"]:
        raise ValueError(
            "Source, settings or SDK changed. Inspect the libraries again."
        )
    report.update(libraries=metadata, files=files, fingerprint=stamp)
    if mode == "inspect-sdk":
        report["hashes"] = hashes
        return
    report["imports"] = list(library_imports(source))
    program = compile_plus_program(source, dialect, libraries=sdk, **options)
    if running:
        for fn in program.hosts.values():
            if fn.language != "library":
                raise CompileError(
                    fn.line - 1, "A library approval cannot run inline HOST code."
                )
        report.update(simulate(program, sdk))


def main():
    report = {}
    try:
        execute(json.load(sys.stdin), report)
    except (CompileError, ExecutionError, PlusError) as exc:
        report.update(error=str(exc)[:1000], line=exc.line)
        if getattr(exc, "column", None) is not None:
            report["column"] = exc.column
    except (AttributeError, KeyError, OSError, TypeError, ValueError, HostError) as exc:
        report["error"] = str(exc)[:1000]
    print(json.dumps(report, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
