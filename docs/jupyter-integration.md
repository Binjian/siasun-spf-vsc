# SPF notebooks in VS Code

## Use the integration in SPF Assistant 0.10.0

The six steps below are implemented. The extension uses VS Code’s built-in Jupyter notebook editor and the separately installed `siasun-spf-jupyter` 0.4.0 bridge. Microsoft’s Jupyter extension can coexist with these local controllers. Its sessions are independent.

### Set up a local kernel

1. Install the VSIX in desktop VS Code with the built-in `.ipynb` support enabled.
2. In a checkout of `siasun-spf-jupyter`, run `uv sync --locked` with Python 3.12 or newer. This installs the project and its pinned parser and compiler. Building those native dependencies from source requires a C toolchain. On Windows, install the MSVC C++ build tools and Windows SDK headers, or use matching prebuilt dependencies. For offline guidance, install the matching `siasun-spf-guidance` package in the same environment.
3. Set the user setting `siasunSpf.pythonPath` to the absolute path to `.venv/Scripts/python.exe` on Windows or `.venv/bin/python` on Linux. **Discover Local Jupyter Kernels** checks the environment. **Register RC4 and RC5 Jupyter Kernels** optionally installs both specs under that Python prefix for other Jupyter clients. It preserves conflicting installations.
4. Open an SPF `.ipynb` file or run **Create Notebook from SPF or SPF+ Source** in a source editor. Use the kernel picker to choose **SIASUN SPF RC4 (local)** or **SIASUN SPF RC5 (local)**. Use **SIASUN SPF Notebook** as the cell language. Existing SPF kernel metadata suggests a dialect. The selected local controller takes precedence.
5. Run a cell in a trusted workspace. The first run starts a local kernel using the configured interpreter. Discovery never executes a command from a saved kernelspec. Each notebook has separate registers, simulated I/O, jobs, history and execution permissions.

### Inspect a run

Enter each column below as a sequence of separate cells in the indicated dialect.

| Cell | RC4 | RC5 |
| --- | --- | --- |
| 1 | `SET I1 5` | `I[1] = 5` |
| 2 | `INC I1` | `I[1] = I[1] + 1` |
| 3 | `%registers` | `%registers` |
| 4 | `%trace` | `%trace` |

The register should contain 6. Hover over a register to see the live value. **Show Live Notebook Registers** and **Show Recorded Notebook Trace** write to the SPF Notebook output channel. These queries use kernel requests, so execution counts can have gaps. Use **Next Recorded SPF Step** and **Previous Recorded SPF Step** to walk recorded instructions without re-running functions. The extension selects the original cell when its source is still available and unchanged. Synthetic steps have no source location. Traces are bounded by the kernel. Live breakpoints and stepping into guest binaries are outside this protocol.

The toolbar’s interrupt action cancels the current batch. An execution error stops subsequent cells in that batch. A failed program preserves previously committed SPF register state. External side effects of native code cannot be rolled back. **Restart SPF Notebook and Clear Permissions** discards the kernel. Changing its interpreter, changing controllers or closing the notebook also ends the session.

### Move between source files and notebooks

- **Send Source or Selection to SPF Notebook** offers open local sessions of the source dialect. Select **Append for review** or **Append and run**. Bare fragments share state. Complete jobs use `%%program` and run in isolation. SPF+ cells use `%%plus`.
- **Open Notebook Cells as SPF or SPF+ Drafts** copies eligible code to untitled editors. Markdown is omitted. Multiple cells remain separate. Separate native and SPF+ cells before exporting. Notebook-only commands, jobs and unsupported cell tags require manual review. Inspect warnings about linkage and scratch registers before exporting.
- Drafts are source copies. Use the kernel package’s tagged export and verification workflow for deployment. Never send unreviewed notebook output directly to a controller.

### Review libraries, embedded code and guidance

**Review Notebook SDK and HOST Permissions** lets you browse for a trusted SDK or reuse the manifest and linkage from a matching open SPF+ file review. The extension reinspects headers with local Clang and pins either static or dynamic linkage. Leave all library names unchecked for inspection only. Independently select any trusted inline languages from Python, Rust, C and C++ (`cpp`). Check the file list and permission summary before starting a fresh session. Only the selected names and languages are enabled for that notebook. Permissions apply to all its cells, including cells run by **Run All**.

Use `%hosts` and `%libraries` to inspect the active session. Try `%%compile --hosted` or `%%compile --libraries` before `%%plus --hosted` or `%%plus --libraries`. These flags request a feature and cannot grant access. The extension monitors the SDK and verifies the manifest, selected headers and binary hashes before execution. A mismatch invalidates the session. Treat the compiler, toolchains, SDK tree and transitive dependencies as trusted. A file check does not sandbox native code.

**Insert Offline Guidance Prompt** adds an editable prompt. Run it to generate a preview. For example, use `%%generate` on the first line followed by `Set I[1] to 2` on RC5. Library prompts can select approved SDK signatures. **Copy Latest Guidance Draft to New Cell** inserts the generated source without executing it. Provider prompts are disabled in local SPF controllers. No SDK paths, access grants or provider credentials are stored in notebook metadata. Source and displayed results are ordinary notebook content, so inspect them before sharing.

See [development and verification](development.md) for the desktop and VSIX test setup.

## Assessment at SPF Assistant 0.9.0

The two projects already share the SPF parser, compiler and offline execution model. The Jupyter package supplies SIASUN SPF RC4 and SIASUN SPF RC5 kernels. With Microsoft’s Jupyter extension and the kernels installed separately, a user can select a kernel to run a notebook. SPF Assistant itself does not yet manage that notebook session.

| Capability | Starting point |
| --- | --- |
| RC4 and RC5 kernels | Available in siasun-spf-jupyter |
| Embedded Python, Rust, C and C++ | Available in both projects |
| Static and shared C, C++ and Rust libraries | Available in both projects |
| Notebook cell highlighting and diagnostics | No automatic integration |
| Completion for %trace, %%plus and other kernel commands | Available in the kernel, absent from the extension’s language service |
| Kernel setup and lifecycle controls | Managed outside SPF Assistant |
| Editor selections, notebook state and trace inspection | Separate workflows |

The kernel and saved notebooks use the language name `spf`. The extension registers `siasun-spf` and `siasun-spf-plus` for source files. A notebook can also contain Markdown, kernel commands and several code dialects. Treating every cell as a complete source file would produce incorrect diagnostics and could trigger file formatting during editing.

## Phase 11 implementation plan

Use VS Code’s existing Jupyter notebook editor and standard `.ipynb` metadata. Keep the Python kernel package separately installable. Offer local SPF controllers alongside other notebook providers and keep ordinary file editing independent of Python.

| Step | Work | Acceptance checks |
| --- | --- | --- |
| 1. Kernel integration | Recognize both SPF kernels, offer discovery and registration from the configured Python environment, and connect a separate kernel to each selected notebook. | Open existing SPF notebooks, select either dialect, start only on explicit use, interrupt or restart, and close without orphaning workers. |
| 2. Cell language services | Map `spf` cells to their notebook dialect. Support fragments, magic commands, SPF+ and embedded HOST language regions. Keep diagnostics and completion positions relative to the original cell. | Check both dialects, incomplete code, mixed cells, completions, hover and syntax highlighting. Preserve other notebook languages and file behavior. |
| 3. Interactive execution and debugging | Execute cells in order with persistent registers, errors and rich results. Inspect live registers and navigate recorded trace steps without replaying side effects. Send editor code to an explicitly chosen notebook. | Confirm isolation, state changes, rollback, cancellation, restart, and repeatable inspection. Debugging uses recorded steps. A live native debugger is outside the kernel’s current protocol. |
| 4. Conversion | Create an SPF notebook from a source editor and export suitable code cells to a new SPF or SPF+ editor. Preserve dialect, source and cell boundaries. | Round-trip complete programs and fragments. Warn about unsupported or mixed cells and never silently promote notebook-only commands into deployable source. |
| 5. Libraries and guidance | Share the selected Python environment and reviewed SDK information with notebook workflows. Keep execution grants explicit, local and separate from inspection. Offer guidance drafts for review. | Verify inspection without execution, denied grants, approved static and dynamic calls, guidance previews and invalidation. No permissions, credentials or machine paths in notebook metadata. |
| 6. End-to-end verification | Exercise real notebooks under a temporary VS Code profile with the local kernel package, and repeat with the packaged VSIX. Document setup and limitations. | Run RC4 and RC5, inspect outputs and traces, test conversions and cell providers, and cover embedded functions and C/C++/Rust SDKs with automated tests. |

## Delivery and review

Commit this assessment first. Follow it with reviewable changes for the kernel connection, language services, session controls, conversion, library and guidance integration, and tests. Record any required companion changes in the Jupyter repository and update the parent submodule pins. Keep publication separate from this local implementation.

A notebook is executable input. Opening, highlighting or converting a file must not launch a kernel or import an SDK. Require a trusted workspace for execution. A grant for inline HOST functions is independent of a grant for an imported library. Native code runs with the user’s privileges. Use a new session when the Python environment, controller or permissions change.
