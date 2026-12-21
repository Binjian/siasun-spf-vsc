# Building and publishing SPF Assistant

The subproject builds independently. Normal builds need Node.js 22 or newer and npm. The checked-in WebAssembly parsers let a clean checkout build without Python, a controller, the llm-backend service or other vendor checkouts.

## Build and test

From the repository root, run the following commands.

```sh
cd vendors/siasun-spf
npm ci
npm test
npm run package
```

The last command uses the pinned VS Code Extension Manager (`vsce`) to compile TypeScript and create `siasun-spf-0.1.0.vsix` for version 0.1.0. The VSIX is a build output ignored by Git. The allowlist in `.vscodeignore` includes the extension, runtime, grammars, parser licenses and Marketplace readme. Tests and project documentation stay in the checkout.

To develop interactively, open this folder as a workspace and press **F5**. Try both files in [examples](../examples). Select the matching dialect in the status bar. Run `npm run watch` while editing TypeScript, then reload the development window after a change.

The automated editor tests use temporary profiles and a temporary workspace. Run them with a desktop VS Code installation. Set `CODE_EXECUTABLE` to the editor binary and `CODE_CLI` to its CLI if they are outside the standard Linux location and PATH. On headless Linux, prefix each test command with `xvfb-run -a`.

```sh
npm run test:host
npm run test:vsix
```

The first command tests the source build. The second installs the previously built VSIX in a temporary directory and runs the same tests against its contents. To keep the extension in your regular editor, install the package separately.

```sh
code --install-extension ./siasun-spf-0.1.0.vsix
```

## Test the optional backend

The unit suite uses simulated responses. For a deployment check, start the configured server with `uv run llm-backend` from the parent repository root, or use an approved existing deployment. Follow the [extension setup](../README.md#optional-online-assistance). The default local service address is `http://127.0.0.1:40000`. The server needs its normal knowledge base, model and validation dependencies.

1. Ask how to increment an integer register. Verify the result opens in a separate plain-text editor. The client sends `POST /iqav1`.
2. Draft a three-iteration counter without motion or I/O. Verify a new untitled file opens under the selected dialect. The client creates a session at `POST /coding/sessions`, then consumes `POST /coding_generic/sessions/{session_id}/stream`. It uses the last corrected source and matching successful validation.
3. Repeat with the other dialect. Check that cancelling, rejecting consent or presenting a bad key leaves the original unchanged. Clear the test credential before changing URLs.

## Update the parsers

The bundled parsers come from `tree-sitter-siasun` revision `8b45ebbc72f85858725706ec61709f1e16badcf4` under `../treesitter4robotcode/vendors/tree-sitter-siasun`. Both use ABI 14. The [parser license](../parsers/LICENSE) and the web-tree-sitter runtime license ship with the VSIX.

Only maintainers updating the grammars need that checkout and Clang with WebAssembly support and LLD. Run `npm run build:parsers` from this folder. The script uses the generated C sources and was tested with Clang 19. Set `CLANG` to choose another executable. Update the revision above, verify the fixtures and snippets, and review both WASM files before committing a grammar change.

## Publish to Visual Studio Marketplace

The local package uses the placeholder publisher `spf-tools-local`. An extension's identity combines publisher and name. Choose both before the first public release. A different publisher creates a separate installation, so remove the local test build if you later install a public build under another ID.

1. Follow Microsoft's [publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) to register a publisher you control and configure authentication. Check that the name is available.
2. Set `publisher` in `package.json` to that ID. Add a public repository URL if available. The extension source currently has no distribution license (`UNLICENSED`). Choose the terms you intend to offer, update the manifest, and add the license file to the VSIX allowlist. Preserve the two third-party notices. The npm `private` flag prevents accidental publication to the npm registry.
3. Set a new version for each update with `npm version patch --no-git-tag-version`, update the changelog and rebuild. Run the tests, inspect the package with `npx vsce ls`, and install-test that exact VSIX.
4. Authenticate with `npx vsce login YOUR_PUBLISHER_ID` or a supported CI credential. Keep Marketplace credentials separate from the backend key. Publish the reviewed package with the command below, replacing the filename if the version changed.

```sh
npm run publish:marketplace -- --packagePath ./siasun-spf-0.1.0.vsix
```

Packaging and testing never publish the extension.
