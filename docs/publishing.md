# Publish SPF Assistant for SIASUN to the VS Code Marketplace

## Automatic releases

The [release workflow](../.github/workflows/release.yml) runs on pushes to
`arch-migrate` or `master` in `Binjian/siasun-spf-vsc`. To release a new
version, update `package.json` and `package-lock.json` together with
`npm version patch --no-git-tag-version`, update the changelog, then commit
and push. The first successful build for that version creates a GitHub
Release tagged `vX.Y.Z` at the tested commit. It includes the VSIX, Linux
x64 language server archive and their SHA-256 checksums.

In [Marketplace publisher management](https://marketplace.visualstudio.com/manage),
select `robot-tools` and create a [Trusted Publishing policy](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing).

| Field | Value |
| --- | --- |
| Policy name | Release workflow |
| Provider | GitHub Actions |
| Repository owner | `Binjian` |
| Repository | `siasun-spf-vsc` |
| Workflow | `release.yml` |
| Environment | Leave blank |

Only the Marketplace job can request an OIDC token. It downloads the released
VSIX, checks the checksum and extension identity, then runs `vsce publish --oidc`.
No personal access token is needed. If the policy is missing or incorrect,
fix it and rerun the failed job in GitHub Actions. Repeated pushes reuse the
existing release and skip any version already on the Marketplace.

## Manual fallback

Use the following steps only when publishing manually. Step 6 submits the
tested package to the [Visual Studio Marketplace](https://marketplace.visualstudio.com/vscode).

> The current build uses publisher `robot-tools` and includes `LICENSE.txt`.
> Confirm the publisher and license in steps 2 and 3 before distribution.

## 1. Set up the release terminal

Use Node.js 22 or newer, npm, desktop VS Code 1.96 or newer, and `unzip`.
The commands below use Bash or Zsh. Start in the root of your `siasun-spf-vsc`
clone. In an `llm-backend` checkout, run `cd vendors/siasun-spf-vsc` first.
Keep the same terminal open throughout. If the terminal sets
[`NODE_TLS_REJECT_UNAUTHORIZED` to `0`](https://nodejs.org/api/cli.html#node_tls_reject_unauthorizedvalue),
run `unset NODE_TLS_REJECT_UNAUTHORIZED` to restore certificate checks before
installing packages or signing in.

```sh
node --version
npm --version
code --version
npm ci
npx --no-install vsce --version
```

The lockfile pins `@vscode/vsce`. The RC4 and RC5 parsers are already
in [parsers](../parsers). The tests need no robot, backend server or API key.

## 2. Choose the Marketplace publisher

1. Sign in to [Manage publishers & extensions](https://marketplace.visualstudio.com/manage)
   with the Microsoft account that will publish the extension.
2. If your team already has a publisher, select it and confirm that your
   account can publish for it. Otherwise choose **Create publisher**, enter
   the public name and a unique ID, review the agreement and select **Create**.
3. Copy the **publisher ID**. The display name can contain spaces. The ID
   is permanent and forms part of the extension ID.
4. Search the Marketplace for `siasun-spf` and `SPF Assistant for SIASUN`.
   If your publisher already owns the listing, use its existing ID and
   follow the update path in step 6.

For example, publisher ID `example-tools` would give the extension ID
`example-tools.siasun-spf`. Use your actual ID in the next step.
See Microsoft's [publisher setup](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#create-a-publisher).

## 3. Prepare the public files

1. In [package.json](../package.json), check that `publisher` matches the ID
   from step 2. If the ID changes, update the formatter ID in the README
   and editor tests. Keep `name` as `siasun-spf` if
   available. Keep `private: true` to prevent accidental npm publication.
   Marketplace publication uses `vsce`.
2. Verify that `LICENSE.txt` contains the approved distribution terms and
   the manifest refers to it. Keep the extension, parser and runtime dependency
   licenses in the [.vscodeignore](../.vscodeignore) allowlist.
3. Check the [listing README](../README.md), [PNG icon](../media/icon.png),
   description and [changelog](../CHANGELOG.md). Update the install instructions
   to show the public ID. Explain that the backend is optional and what data
   it receives. Use public HTTPS links for support and images. Add a
   `repository` URL if the source is public.
4. Check that the manifest version is unused and higher than any existing
   release. Add a matching changelog entry. For a patch release, run the
   following **once** if the version still needs to be incremented.

   ```sh
   npm version patch --no-git-tag-version
   ```

Refresh the lockfile after manifest edits and check the release identity.

```sh
npm install --package-lock-only --ignore-scripts
npm pkg get publisher name displayName version license
git status --short -- .
```

Review the changes, including the license. The [extension manifest
reference](https://code.visualstudio.com/api/references/extension-manifest)
explains how these fields appear in the listing.

## 4. Build and test the VSIX

Run each command in order. Stop and fix any failure before continuing.

```sh
npm test
npm run test:host
npx --no-install vsce ls
npm run package
npm run test:vsix
```

`npm test` compiles TypeScript and runs the unit tests. The two editor tests
use temporary profiles. The first runs the source build. The second installs
the VSIX named by [the test runner](../scripts/test-host.js) from the manifest's
name and version. Look for **VS Code smoke tests passed** after each.

On headless Linux, run the two editor commands with `xvfb-run -a` in front,
for example `xvfb-run -a npm run test:vsix`. If VS Code is installed in a
custom location, see [editor test setup](development.md#build-and-test).

## 5. Inspect the exact file to upload

Derive the filename and extension ID from the release manifest to avoid
selecting an older build.

```sh
PUBLISHER=$(node -p "require('./package.json').publisher")
NAME=$(node -p "require('./package.json').name")
VERSION=$(node -p "require('./package.json').version")
VSIX="./$NAME-$VERSION.vsix"
EXTENSION_ID="$PUBLISHER.$NAME"
printf '%s\n' "$EXTENSION_ID" "$VSIX"
unzip -Z1 "$VSIX"
unzip -p "$VSIX" extension/package.json
```

Check the archive itself before uploading.

| Check | What to look for inside the VSIX |
| --- | --- |
| Identity | `extension/package.json` has the intended publisher, name, version and license. |
| Listing | `extension/readme.md`, `extension/changelog.md` and `extension/media/icon.png` are present. |
| Offline editing | Under `extension/`, find `out/extension.js`, `syntaxes/spf.tmLanguage.json`, `language-configuration.json`, `parsers/rc4.wasm` and `parsers/rc5.wasm`. |
| Language server | Check for `out/server.js`, `out/service.js`, `out/formatter.js`, `out/inference.js`, `out/rewrite.js`, `out/intellisense.js`, `out/labels.js`, `out/sections.js` and the client and server runtime dependencies in `node_modules/`. |
| AI assistant | Check for `out/assistant.js`, `out/backend.js`, `out/sidebar.js`, `out/transport.js`, `out/workspaces.js` and the four `media/sidebar.*` files. Verify that `siasunSpf.backendUrl` defaults to an empty string. |
| Parser runtime | `extension/node_modules/web-tree-sitter/` contains `tree-sitter.cjs`, `tree-sitter.wasm` and `package.json`. |
| Licenses | Under `extension/`, find `LICENSE.txt`, `parsers/LICENSE` and `node_modules/web-tree-sitter/LICENSE`. |
| Private material | No credentials, `.env` files, private job files, internal docs or test fixtures appear. |

If anything changes, repeat steps 4 and 5. The publisher and version are
embedded in the VSIX. Renaming the file cannot change them.

## 6. Publish once

Choose **one** of the following methods. The browser is the simplest route
for a first release and requires no command-line token.

### Option A. Upload in the browser

1. Open [Marketplace publisher management](https://marketplace.visualstudio.com/manage)
   and select the publisher whose ID appears in the VSIX.
2. For a **first release**, choose **New extension → Visual Studio Code**.
   For an **update**, open the existing extension's **…** menu and choose
   **Update**.
3. Select the VSIX printed in step 5. Check the publisher, extension name
   and version in the upload dialog before confirming the upload.
4. Follow the validation status on the management page. If validation fails,
   read the reported error, fix the source and rebuild before retrying.

### Option B. Use the project CLI with Microsoft Entra ID

For an authorized Entra account, use the step 5 terminal with the
[Azure CLI](https://learn.microsoft.com/en-us/cli/azure/authenticate-azure-cli-interactively)
installed. Check that `VSCE_PAT` and Azure service credentials are unset so
they cannot override the intended account. The `verify-pat` command also
supports Entra credentials. It takes the publisher ID alone.

```sh
az login
az account show --query user.name --output tsv
npx --no-install vsce verify-pat --azure-credential "$PUBLISHER"
```

The check can also succeed for a reader. Confirm that the account has
permission to publish, for example as a Contributor or Owner.
**The next command publishes the tested VSIX.**

```sh
npm run publish:marketplace -- --azure-credential --packagePath "$VSIX"
```

The first `--` passes options through npm. `--packagePath` selects the tested
archive. Omit any version bump here. Never use the extension's backend API key
for Marketplace access. For CI, see Microsoft's [federated publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace).

If an existing release process uses `vsce login`, Microsoft has scheduled
[retirement of global Azure DevOps personal access tokens](https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/)
for January 27, 2027. The browser and Entra routes above avoid that dependency.

## 7. Verify the public release

1. Wait for validation to finish. Print the listing URL, open it in a browser
   and check the publisher, version, icon and README.

   ```sh
   printf 'https://marketplace.visualstudio.com/items?itemName=%s\n' "$EXTENSION_ID"
   ```

2. Install by Marketplace ID into a fresh VS Code profile. The
   [VS Code CLI](https://code.visualstudio.com/docs/configure/command-line)
   should list the expected `publisher.siasun-spf@version`.

   ```sh
   PROFILE="SPF release check $VERSION"
   code --profile "$PROFILE" --install-extension "$EXTENSION_ID"
   code --profile "$PROFILE" --list-extensions --show-versions
   code --profile "$PROFILE" examples/counter-rc5.spf examples/counter-rc4.spf
   ```

3. Confirm that the examples automatically show **SPF RC5** and **SPF RC4**
   respectively and both parse cleanly. Try **Ctrl+Space** for completions
   and hover over an instruction. On a copy, switch dialects in the status
   bar and verify that one **Undo** restores the original instructions and dialect.
4. Record the listing URL, version and source commit. Keep the tested VSIX
   with your release artifacts. Git ignores `*.vsix` in this project.

## Troubleshooting and future updates

| Symptom | Action |
| --- | --- |
| Access denied or publisher mismatch | Check the signed-in identity, publisher membership and the ID inside the archive. Rebuild after correcting the manifest. |
| Version already exists | Check the live listing first. For a new build, increase the version, update the changelog and repeat steps 4–7. |
| Missing parser or license | Check the `!` entries in `.vscodeignore`, rerun `npm ci`, then rebuild and inspect the archive. |
| Two copies of SPF Assistant | Disable the local `spf-tools-local.siasun-spf` build in the affected profile. A different publisher gives the public release a separate ID. |
| A released version has a defect | Restore the working code and publish a higher patch version. [Removing an extension](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#removing-extensions) permanently reserves its name. |
