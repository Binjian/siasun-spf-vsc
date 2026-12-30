# Building and publishing SPF Assistant

The subproject builds independently. Normal builds need Node.js 22 or newer and npm. The checked-in WebAssembly parsers let a clean checkout build without Python, a controller, the llm-backend service or other vendor checkouts.

## Build and test

In a standalone `siasun-spf-vsc` clone, run the following commands from its root.
In an `llm-backend` checkout, first run `cd vendors/siasun-spf-vsc`.

```sh
npm ci
npm test
npm run package
```

`npm test` runs at most two test files at a time. Starting many WebAssembly
parsers at once can exhaust the editor's 150 ms parsing deadline on a busy
machine. The tests use the same deadline as the editor.

Set `SPF_TEST_PYTHON` to an interpreter with the matching parser wheel before running
`npm test` to exercise the four optional Python checks. They invoke the same isolated
script used by the editor. No Python installation is needed for the WebAssembly or LSP tests.

Set `SPF_GUIDANCE_TEST_PYTHON` to a Python environment containing the guidance
package and its dependencies to exercise offline generation and compilation.
Set `SPF_GUIDANCE_LEAN_TEST_PYTHON` to an environment that also has the optional
Lean checker and native executable to check RC4 and RC5 proposals. Both tests
launch Python in isolated mode, so install the packages in the environment.
The mock tests cover consent, mismatches and missing evidence without Lean.

Set `SPF_HOST_TEST_PYTHON` to an isolated Python 3.12+ interpreter with the
host-enabled parser and compiler to include real worker tests in `npm test`.
Install Rust 2021, C11 and C++17 toolchains on PATH or set `SPF_RUSTC`,
`SPF_CC` and `SPF_CXX`. These tests execute the checked-in guest code with
your local permissions. Both targets cover [the example](../examples/hosts.spfplus),
body and call diagnostics, trace values, skipped calls, scratch allocation,
missing permissions and execution limits. Mock command tests always run.
The desktop and installed VSIX suites check registrations and editor providers.

For the native library tests, use the parser and compiler from `spf-libraries-phase10-v1`
and Clang in addition to the toolchains above. Build a trusted copy of the
[demo SDKs](https://gitlab.com/siasunx1/spf-library-demo/-/tree/spf-libraries-phase10-v1).
From this project with the Python environment active and the demo next to it, run

```sh
python ../spf-library-demo/typed_demo.py --build-only --build-dir ../typed-sdk
python ../spf-library-demo/parameters_demo.py --build-only --build-dir ../parameter-sdk
export SPF_LIBRARY_DEMO_SDK="$(cd ../typed-sdk && pwd)/spf-libraries.toml"
export SPF_PARAMETER_DEMO_SDK="$(cd ../parameter-sdk && pwd)/spf-libraries.toml"
export SPF_TEST_PYTHON="$(command -v python)"
npm test
```

The two SDK variables opt into independent suites. Use absolute manifest paths.
The tests read `program.spfplus` next to each manifest and `buffers.spfplus` next
to the parameter manifest. They execute C, C++ and Rust code with your account
privileges. They cover both linkage modes on RC4 and RC5, including completion,
diagnostics, execution approval, UTF-8 and byte inputs, enum results and
per-call `INOUT` updates.
Set `SPF_GUIDANCE_TEST_PYTHON` as well to check generated SPF+ against the
inspected signatures. JSON plans use bracketed register names such as `R[1]`
on both controllers.

Set `SPF_NOTEBOOK_TEST_PYTHON` to an absolute Python executable with `siasun-spf-jupyter` 0.4.0 installed to include the [local notebook integration](jupyter-integration.md). With `SPF_PARAMETER_DEMO_SDK` set, also install the matching `siasun-spf-guidance` in that environment. The native suites start real kernels, run trusted guest code, test static and dynamic SDKs on both dialects and check offline guidance. To exercise the desktop guidance draft workflow set `SPF_GUIDANCE_TEST_PYTHON` to the same Python. The editor suites use a fresh user profile and supply test dialog responses without storing permissions in the notebook. When Python is omitted the desktop suites still exercise the built-in notebook serializer, passive language services and source conversion.

`npm run package` uses the VS Code Extension Manager (`vsce`) to compile TypeScript and create `siasun-spf-0.10.0.vsix`. Git ignores the VSIX. Check that the package includes the extension client, the Node.js language server, their runtime dependencies, all four WASM parsers, all three TextMate grammars, the Python bridges, licenses and Marketplace readme. Tests and project documentation stay in the checkout.

To develop interactively, open this folder as a workspace and press **F5**. Open both counters in [examples](../examples) and check that the status bar detects each dialect. Use a copy to test switching dialects and undoing the rewrite. Run `npm run watch` while editing TypeScript, then reload the development window after a change.

The automated editor tests use temporary profiles and a temporary workspace. Run them with a desktop VS Code installation. Set `CODE_EXECUTABLE` to the editor binary and `CODE_CLI` to its CLI if they are outside the standard Linux location and PATH. On headless Linux, prefix each test command with `xvfb-run -a`.

```sh
npm run test:host
npm run test:vsix
```

The first command tests the source build. The second installs the previously built VSIX in a temporary directory and runs the same tests against its contents. On Windows, set `CODE_EXECUTABLE` to the full path to `Code.exe` and `CODE_CLI` to the full path to `resources\app\out\cli.js` referenced by that installation's `bin\code.cmd`. The test runner can then launch both processes without a command shell.

To keep the extension in your regular editor, install the package separately.

```sh
code --install-extension ./siasun-spf-0.10.0.vsix
```

See the [language tooling plan](language-tooling-plan.md) for the client and server responsibilities and release checks. From the backend root, run `uv run pytest --only-siasun-spf-vsc` to verify that the recursive runner also runs the extension's unit suite.

### Editor logs and Linux file watchers

The temporary profile disables VS Code's built-in chat and remote agent
discovery. Both commands print the installer and editor logs on failure.
To stream the logs during a run, append `-- --verbose`, for example
`npm run test:vsix -- --verbose`.

A passing run can still warn that VS Code could not start file watchers
(`EMFILE`). On Linux, check whether a fresh process can start one watcher
and inspect the per-user limit on inotify instances.

```sh
node -e "require('node:fs').watch('.').close()"
sysctl fs.inotify.max_user_instances
```

If the probe also reports `EMFILE`, close unused editor windows or other
watcher-heavy applications and retry. On a host with a limit of 128, an
administrator can raise it to 512 for all users until reboot with
`sudo sysctl -w fs.inotify.max_user_instances=512`. The separate
`fs.inotify.max_user_watches` setting controls how many paths can be watched.

## Standalone language server

Build on the target OS and architecture. This step requires `tar` and a
Node.js distribution with the [single-executable virtual file system](https://nodejs.org/api/single-executable-applications.html#virtual-file-system-vfs-for-assets)
available since Node.js 26.9. Use the official Node.js distribution or set
`NODE_LICENSE_FILE` to its matching full license file if it is installed
outside the usual location. The VS Code build still supports Node.js 22.

From the extension directory on Linux x86-64, run the following commands.

```sh
npm ci
npm test
npm run package:lsp
cd dist
./siasun-spf-lsp --version
sha256sum -c siasun-spf-lsp-0.10.0-linux-x64.tar.gz.sha256
tar -tzf siasun-spf-lsp-0.10.0-linux-x64.tar.gz
```

`npm run build:lsp` embeds the compiled server, runtime dependencies, WASM
parsers and notices. `npm run test:lsp` runs the protocol suite against a copy
in an empty directory with an empty executable search path. `npm run package:lsp`
runs both steps and creates the archive and checksum. Git ignores `dist/`.
Distribute the archive and checksum together. The archive contains the
[Emacs](emacs.md) and [Neovim](neovim.md) guides and sample configurations.

The Linux x86-64 build uses glibc 2.28 or newer and requires the system
`libstdc++`, `libgcc_s` and `libatomic.so.1` libraries. End users only need
the executable and their editor. Use `--licenses` for the embedded notices.

## Test the optional backend

Unit tests use simulated HTTP responses. To exercise the compiled client
against the FastAPI routes with synthetic model responses, first compile the
extension. In an initialized parent checkout, run the following from the
`llm-backend` root.

```sh
npm run compile --prefix vendors/siasun-spf-vsc
RUN_VSCODE_AI_REPLAY=1 uv run pytest -q tests/test_vscode_streams.py
```

The replay uses a temporary loopback listener, an in-memory database and
the real RC4 and RC5 validators. The backend test environment needs the
normal parser and checker dependencies. The replay creates and deletes its
own sessions. It never contacts a model provider.

### Staging checks

Follow the [implementation plan](public-ai-implementation-plan.md) and
[extension setup](../README.md#optional-online-assistance). On an approved
staging deployment, supply `SPF_AI_TEST_URL` and `SPF_AI_TEST_TOKEN` through
the environment. Keep the token out of source files and shell history.
Run `npm run test:ai` from the extension directory.

A URL ending in `/vscode/v1` uses a dedicated personal test account. Allow
eight generations to check all four tabs on RC4 and RC5, even with
`ENABLE_LEGACY_FAQ=false`. If `/me` lists the `ask` capability, the script
also tests **Ask once** on each dialect, bringing the total to ten generations.
It checks saved turns against the streamed results and requests deletion
of the test sessions, including on failure. A legacy URL uses the private
service key and exercises Ask and Draft. Providers may retain inputs.
Remove the environment credentials after testing.

Check source and installed builds with the sidebar offline, in Restricted
Mode and in a trusted workspace. Verify the account, explicit consent,
references, stop, history and deletion. For both dialects, try a minimal
`NOP` and `END` program. Check that the original editor remains unchanged
on cancellation, failed validation and read-only comparison. Rotate the
test token and confirm that the old credential is rejected.

## Update the parsers

The bundled SPF+ parser comes from `tree-sitter-siasun` revision `ac6661f871442949e553c1fb895e68c42ce41f86` (`spf-libraries-phase10-v1`) under `../treesitter4robotcode/vendors/tree-sitter-siasun`. RC4, RC5 and job grammars are unchanged from `d028a51`. All four grammars use ABI 14. The [parser license](../parsers/LICENSE) and the web-tree-sitter runtime license ship with the VSIX.

Only maintainers updating the grammars need that checkout and Clang with WebAssembly support and LLD. Run `npm run build:parsers` from this folder. The script uses the generated C sources and was tested with Clang 19. Set `CLANG` to choose another executable. Update the revision above, verify the fixtures and snippets, and review all four WASM files before committing a grammar change.

Check that the grammar checkout includes `spf-libraries-phase10-v1` before rebuilding. A parent checkout may still pin an earlier parser. The checked-in WASM is sufficient for the normal build and editor tests.

## Publish to Visual Studio Marketplace

Follow the [step-by-step Marketplace publishing tutorial](publishing.md) for a first release or an update. It covers the publisher ID, distribution license, VSIX inspection, browser and CLI publishing, and verification in a fresh VS Code profile.

Packaging and testing never publish the extension. The current manifest uses publisher `robot-tools` and refers to `LICENSE.txt`. Verify both against the intended listing before public distribution.
