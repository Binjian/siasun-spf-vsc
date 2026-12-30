# SPF notebooks in VS Code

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
