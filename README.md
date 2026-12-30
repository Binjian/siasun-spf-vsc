# SPF Assistant for SIASUN

**简体中文** | [English](#english)

使用 **新松 SPF 编程助手**，在桌面版 VS Code 中编写新松（SIASUN）RC4 和 RC5 机器人程序。扩展内置语言服务器和四套语法解析器，支持离线语法检查、指令补全、悬停帮助、标签跳转和原生代码格式化。这些功能在受限模式下也能使用。

AI 功能默认关闭。连接兼容的 `llm-backend` 服务后，可以查询指令用法、生成程序草稿或分析现有源码。

## 在 Jupyter 中运行 SPF

安装 `siasun-spf-jupyter` 0.4.0 后，将 `siasunSpf.pythonPath` 指向该环境的 Python。打开 `.ipynb` 文件，或从源文件运行 **Create Notebook from SPF or SPF+ Source**。选择 **SIASUN SPF RC4 (local)** 或 **SIASUN SPF RC5 (local)**，在受信任的工作区中运行单元格。编辑和检查语法无需启动内核。

使用 **Show Live Notebook Registers** 查看寄存器，用 **Next Recorded SPF Step** 浏览已执行的指令。运行内嵌代码或本机库前，请通过 **Review Notebook SDK and HOST Permissions** 审核本次会话的权限。代码以当前用户权限运行。重启会清除授权和寄存器。详见[配置和用法](docs/jupyter-integration.md)。

## 编写第一个程序

1. 在 VS Code 1.96 或更高版本中安装 **SPF Assistant for SIASUN**，也可以在终端运行 `code --install-extension robot-tools.siasun-spf`。要离线安装，请从 [GitHub Releases](https://github.com/Binjian/siasun-spf-vsc/releases) 下载 VSIX 文件，再选择 **扩展 → … → 从 VSIX 安装…**。
2. 打开 `.spf` 或 `.txt` 文件，或在命令面板中运行 **SIASUN SPF: New Program**。新程序包含 `NOP`、一行可编辑的注释和 `END`。
3. 查看状态栏中的 **SPF RC4** 或 **SPF RC5**。如果无法确定版本，扩展会采用 RC5 并显示 **SPF RC5 (assumed)**。悬停可查看提示。点击此处切换版本时，扩展默认会改写当前文件的指令。
4. 在行首输入指令名，按 **Ctrl+Space** 查看补全建议。插入代码片段后，按 **Tab** 在操作数之间切换。将鼠标悬停在指令上可查看用法。在跳转目标上按 **F12** 可转到标签定义，也可以在“大纲”中浏览标签。

扩展会把 `.spf`、`.SPF`、`.txt` 和 `.TXT` 文件都识别为 SPF 程序。如果打开的是普通文本文件，请点击状态栏中的语言模式，选择 **纯文本（Plain Text）**。

将下面的示例复制到一个新的 RC5 文件中。程序用整数寄存器 `I[1]` 从 0 计数到 3，不包含运动或输出指令。

```text
NOP
I[1] = 0
LABEL "count"
    I[1] = I[1] + 1
    IF I[1] < 3 : GOTO "count"
END
```

试着只把 `GOTO "count"` 改成 `GOTO "other"`，保留原来的 `LABEL "count"`。“问题”面板会提示找不到对应的标签。

## 补全指令和重命名标签

撤销上面的修改，然后将光标放在 `"count"` 上。按 **Shift+F12** 查看当前程序中的引用，按 **F2** 输入新名称，例如 `loop`，无需输入引号。扩展会同步更新定义和跳转目标，并保留注释和其他字符串。RC4 的 `L10` 可改为 `20` 或 `L20`。如果标签有冲突，或程序存在语法错误，请先解决问题。

输入指令和空格后，按 **Ctrl+Space** 可查看当前位置的操作数建议。按 **Ctrl+Shift+Space** 可查看参数提示。

| 输入 | 补全内容 |
| --- | --- |
| `MOVJ` | 当前程序中使用的点位和位置寄存器，以及后续的速度、加速度和停止方式 |
| `GOTO` | 当前程序的标签，包括后面定义的标签 |
| `CALL` | 工作区当前文件夹中匹配的文件名，RC4 省略扩展名 |
| `OUT`、`SETFRAME` | 当前版本支持的输出端口或坐标系 |

补全 `CALL` 时，VS Code 最多查找 500 个匹配的 `.spf` 和 `.txt` 文件路径，不读取文件内容。请确认控制器上存在对应的程序。独立语言服务器仅使用其他已打开的 SPF 文档名。

在完整的 RC4 `IF THEN` 或 RC5 `IF`、`WHILE`、`FOR`、`SWITCH` 块头后按回车，扩展会补上缺少的结束指令，并将光标放在缩进后的空行中。将 `siasunSpf.autoCloseBlocks` 设为 `false` 可关闭此功能。

## 识别和切换控制器版本

在 VS Code 中以 **SIASUN SPF** 模式打开 `.spf` 或 `.txt` 文件时，扩展根据指令推断版本。识别结果仅对当前文件生效，关闭文件后失效。选择 **Use configured default** 可让当前文件跟随 `siasunSpf.dialect`。更改该设置不会批量改写已打开的文件。使用独立语言服务器时，仍由客户端指定版本。

以下两项设置默认为 `true`，可分别在用户或工作区设置中改为 `false`。

- `siasunSpf.autoFormatOnOpen` 在打开文件时按识别出的版本格式化一次。关闭此项后仍会识别版本。
- `siasunSpf.autoRewriteOnDialectChange` 在手动切换当前文件的 RC4 和 RC5 版本时转换指令。只想临时切换语法检查和补全时，请选择 **Use RC4 without rewriting** 或 **Use RC5 without rewriting**。

若想先复核改动，可点击状态栏选择预览，或运行 **SIASUN SPF: Preview Dialect Conversion**。在只读对比视图中点击右上角的对勾 **Apply Dialect Conversion** 即可应用。关闭对比视图可取消操作。如果原文或版本已变更，请重新预览。关闭自动转换后仍可手动预览和应用。

每次自动编辑都可以一次撤销。扩展不会主动保存文件，VS Code 的自动保存设置仍然生效。转换支持常见的赋值、算术、数字 I/O、条件跳转和基本运动指令。转为 RC4 时，扩展会为带引号的标签分配数字编号，并同步更新跳转目标。下表中 `MOVJ` 和 `MOVL` 的 `CNT=0` 对应 `FINE`。

| 操作 | RC4 | RC5 |
| --- | --- | --- |
| 初始化计数器 | `SET I1 0` | `I[1] = 0` |
| 计数器加 1 | `ADD I1 1` | `I[1] = I[1] + 1` |
| 定义标签 | `L10` | `LABEL "L10"` |
| 满足条件时跳转 | `IF I1<3 L10` | `IF I[1] < 3 : GOTO "L10"` |
| 关节运动 | `MOVJ P1 VJ=20 ACC=50 CNT=0` | `MOVJ P[1] V = 20 ACC = 50 FINE` |
| 直线运动 | `MOVL PR2 VL=50 ACC=50 CNT=0` | `MOVL PR[2] V = 50 ACC = 50 FINE` |

撤销或重做转换时，编辑器会同步切换版本。在文件保持打开且转换结果未改动的情况下直接切回原版本，可以恢复原文和标签名。标签重新编号或运动停止方式发生转换时，扩展会提示复核。

遇到不支持的指令、语法错误、重复标签或找不到跳转目标时，扩展仍会切换版本，但会发出警告并保留全部原文。点击 **Show Source** 可定位到问题行。**使用前请复核转换结果。** 语法和标签检查无法确认两个控制器上的执行效果相同。

## 本地检查

“问题”面板会显示语法错误。语法解析成功后，扩展还会检查标签是否重复定义，以及每个跳转目标是否都有对应的标签。

- 扩展按选定的 RC4 或 RC5 语法解析 `#INST` 段。对于可识别的完整作业，还会检查 `#PARAM` 中重复、缺失或未使用的示教点、轴数和坐标系格式。在点位上按 **F12** 可跳转到定义，按 **F2** 可修改当前作业中的点位编号。对直接 `CALL` 目标按 **F12** 可查找工作区内的作业。
- 新建 `.spfplus` 或 `.spf+` 文件可使用独立的 SPF+ 模式，支持常量、别名、过程和结构化循环。原生 SPF 格式化和方言转换不会改写 SPF+ 源码。
- 支持在 SPF+ 中嵌入 Python、Rust、C 和 C++。在受信任的工作区中，用 **Inspect SPF+ Hosts** 查看调用位置，或用 **Run SPF+ Hosts Offline** 选择 RC4 或 RC5 并确认本次运行。运行需要支持 HOST 的解析器、编译器和对应的本机工具链。机器人在虚拟机中模拟，嵌入代码以当前用户权限运行，可以访问文件和网络。请先审阅完整源码。[示例和配置](#embedded-host-functions)
- 在受信任的工作区中，可通过 **Compile SPF+ to New Editor** 选择 RC4 或 RC5，并将生成的主程序或过程打开到新的编辑器。**Check Full Job and Controller Profile** 可执行完整作业和控制器配置检查。这两条命令要求安装支持 SPF+ 的 `tree-sitter-siasun` Python 包。用 `siasunSpf.pythonPath` 指定解释器，用 `siasunSpf.scratchRegisters` 显式预留临时 I 寄存器。请参阅下方 [SPF+ 示例](#spf-authoring)。
- RC5 程序须以 `NOP` 开头、以 `END` 结尾，中间不能留空行。普通运动指令和特定应用的运动指令使用不同的语法。RC4 还支持检查程序片段。
- 每个文件最多显示 100 条问题。文件长度超过 100 万个 UTF-16 代码单元时，扩展会跳过本地分析。解析超时会显示警告。

要关闭“问题”面板中的 SPF 诊断，请将 `siasunSpf.diagnostics` 设为 `false`。

## 在 SPF+ 中使用 C、C++ 和 Rust 库

在受信任的工作区中，将 `siasunSpf.pythonPath` 指向安装了 `spf-libraries-phase10-v1` 版解析器和编译器的 Python 3.12 或更高版本环境。参考[示例 SDK](https://gitlab.com/siasunx1/spf-library-demo/-/tree/spf-libraries-phase10-v1)，在示例仓库执行 `python typed_demo.py --build-only --build-dir sdk`，然后打开 `sdk/program.spfplus`。

1. 选择 **Inspect SPF+ Libraries**，指定 RC4 或 RC5、`sdk/spf-libraries.toml` 和静态或动态链接方式。确认后，Clang 会读取头文件。请先核对清单、头文件和本地工具链。
2. 在 `R[1] = geometry.` 后按 **Ctrl+Space** 查看可用函数。在调用中输入 `$target.` 查看结构体字段。编辑时仅使用当前文档的内存签名。**Check SPF+ Calls Against Inspected Libraries** 使用这些签名和本地解析器检查完整程序。
3. 选择 **Run SPF+ Libraries Offline** 重新检查 SDK。请核对导入列表和所选文件，确认后仅运行一次。输出面板 **SIASUN SPF+ Libraries** 显示调用位置、结果和最终寄存器。原生程序具有当前用户的系统权限，执行环境不会连接机器人。
4. **Forget SPF+ Library Signatures** 清除当前文档的签名。切换链接方式、修改 SDK 或更换目标版本后，请重新检查。

要试用字符串、枚举、字节缓冲区和寄存器回写，请执行 `python parameters_demo.py --build-only --build-dir params`。分别打开 `params/program.spfplus` 和 `params/buffers.spfplus`，检查 `params/spf-libraries.toml`。两份程序均支持 RC4、RC5 以及静态和动态链接。

- 字符串使用 JSON 双引号和转义规则。示例上限为 16 个 UTF-8 字节，`"关节"` 占 6 个字节，不允许内嵌 NUL。
- 在枚举参数处按 **Ctrl+Space** 选择 `"Idle"` 或 `"Run"`。也可传入已声明的整数值或存有该值的 I 寄存器。字节缓冲区的每个值必须在 0 到 255 之间。
- `INOUT` 数组中的寄存器须已初始化、互不重复，并且不能与返回值目标重叠。整数、布尔值和字节用 I 寄存器，浮点数用 R 寄存器。运行前请核对补全提供的寄存器。输出面板按调用显示输入快照、返回值和各参数的回写值。

使用受约束代码块生成和修复命令时，可以选择将已检查的库签名提供给模型。请在确认窗口中核对要发送给提供方的签名。扩展会在预览差异前，根据本地缓存的签名检查建议代码。生成和修复过程不会执行库函数。

## 生成和修复选中的代码块（可选）

在受信任的工作区中，将 `siasunSpf.pythonPath` 设为安装了 `siasun-spf-guidance`、`siasun-spf-compiler` 和支持 SPF+ 的 `tree-sitter-siasun` 的 Python 解释器。[安装命令和示例配置](#constrained-block-proposals)见下文。默认的 `siasunSpf.guidanceProvider` 是 `offline`，使用本地规则和 JSON 计划，无需模型或聊天服务。

1. 在 SPF 或 SPF+ 编辑器中选中要替换的整行，右键选择 **Generate Constrained Block**。也可以将光标放在单独一行的注释上，用注释内容预填提示词。离线模式可试用 `Set I[1] to 0`。若需循环计数，先在 `siasunSpf.scratchRegisters` 中预留空闲的临时整数寄存器。
2. 若自动转换不支持某个指令块，先在副本中选择目标版本并保留源码。选中该块，使用 **Repair Block with Guidance** 提交原文，或用生成命令描述目标行为。部分诊断也提供修复建议入口。离线修复限于少数错误，例如跳转标签拼写错误。
3. 核对目标、提示词或修复源码及约束后，点击 **Generate Preview**。扩展在本地检查修改后的完整文档。复核警告和只读差异后，点击 **Apply Guidance Proposal** 才会修改原文。若文档、版本或相关设置已变更，请重新生成预览。迁移后仍需独立验证执行效果。

如需在预览前比对 Lean 与 SPF 虚拟机的结果，请在同一 Python 环境中安装带有原生验证器的 `robot-language-lean-checker`，并在用户设置中启用 `siasunSpf.guidanceLean`（默认关闭）。可先试用 `Set I[1] to 7`。两者会对提议的代码块单独执行一次整数逻辑检查，初始寄存器为空。比对一致时，差异视图标题会显示 Lean 检查的状态数。结论仅适用于此次执行。检查不可用、指令不受支持或结果不一致时，扩展会阻止预览。若有反例，错误消息会显示寄存器差异及可用的 Jupyter 回归断言。

选择模型服务并启用 Lean 后，确认一次最多允许两次请求。修复时会先检查可运行的原始代码，首次请求可能附带检查结果。重试可能向同一服务发送草稿、诊断和执行轨迹。两次请求的反馈都可能包含用例编号及最多八个寄存器的虚拟机与 Lean 差异值。完整报告和重放数据保留在本地。

`siasunSpf.profiles` 按版本指定寄存器范围、作业和点位。`siasunSpf.guidanceInventory` 中的 `registers` 默认允许 1 至 10 号整数寄存器，并排除越界和预留项。输出端口 `outputs`、完整运动参数 `moves` 及 SPF+ 直接生成时的无参过程名 `procedures` 均须显式指定。运动点必须在配置中登记。

只有选择 `ollama` 或 `llamacpp` 并确认请求后，才会向指定模型服务发送数据。请为扩展宿主设置 `SPF_GUIDANCE_URL`。Ollama 还需 `SPF_GUIDANCE_MODEL`，llama.cpp 需启用 llguidance。请勿提交敏感内容。

## 代码格式化

确认状态栏里的控制器版本后，运行 **格式化文档（Format Document）**，或选中几行代码并运行 **格式化选定内容（Format Selection）**。

VS Code 默认对 SPF 文件使用**每级四个空格**，关闭自动检测缩进。即使原文件混用了制表符和空格，格式化和代码片段也会使用相同的缩进设置。若项目有其他约定，可在 `[siasun-spf]` 中调整 `editor.tabSize` 和 `editor.insertSpaces`。

格式化会清理指令行尾的空格，统一运算符、括号和下标的间距。例如，RC5 中的 `I [ 1 ]=( I[2]+1 )*-2` 会变为 `I[1] = (I[2] + 1) * -2`。RC4 运动参数保留 `VJ=20` 这样的紧凑写法。

RC5 程序中，第一个 `LABEL` 之前的初始化语句、顶层标签和 `END` 都顶格书写。标签下的指令和注释缩进一级，直到同一代码块中的下一个标签或该块结束。单行 `IF … : GOTO` 不增加缩进。

格式化会保留注释、字符串、换行符和指令段以外的作业数据。如果文件有语法错误、超出分析长度限制、解析超时，或格式化前后的解析结果不同，扩展会保留原文。

如需在保存 SPF 文件时自动格式化，请将以下配置合并到 VS Code 的 `settings.json` 中。

```json
{
  "[siasun-spf]": {
    "editor.defaultFormatter": "robot-tools.siasun-spf",
    "editor.formatOnSave": true
  }
}
```

## 在线 AI 助手（可选）

本地编辑、语法检查和格式化无需账号和网络连接，也无需单独安装语言服务器。

### 连接 llm-backend

1. 向服务管理员获取完整的 HTTPS 地址和个人令牌。此 API 与小程序共用 FastAPI 服务，使用独立账号，需要管理员先开通。
2. 打开受信任的工作区。在命令面板中运行 **SIASUN SPF: Open AI Assistant**，或点击活动栏中的 **SPF Assistant**。选择 **服务地址**，在用户设置中填写 `siasunSpf.backendUrl`。请把示例中的主机名替换为管理员提供的主机名。

   ```json
   {
     "siasunSpf.backendUrl": "https://ai.example.org/vscode/v1",
     "siasunSpf.dialect": "rc5"
   }
   ```

3. 点击 **设置令牌**，粘贴令牌，然后点击 **连接**。展开账号名称可查看有效期、可用功能和请求限额。也可以运行 **SIASUN SPF: Test AI Connection** 检查账号，此命令不会发送提示词。
4. 在输入框上方选择标签页，再选择 RC4 或 RC5。输入问题或编程需求，点击发送箭头或按 **Ctrl+Enter**（macOS 上为 **Cmd+Enter**），核对目标地址和发送内容后再确认。

VS Code 使用 SecretStorage 按服务地址分别保存凭据。切换服务器前，如需移除当前凭据，请点击 **清除令牌** 或运行 **SIASUN SPF: Clear Backend API Key**。清空服务地址即可恢复离线使用。令牌丢失时可联系管理员撤销。在本地清除令牌不会删除服务器上保存的会话。

### 使用四个对话标签页

离线时可以切换标签页，预览各项功能。连接后，账号未开通的标签页会变灰。标签页获得焦点后，可用左右方向键切换。

每个标签页分别保留当前会话、草稿和控制器版本。切换后，已确认的请求会在原标签页继续运行，圆点表示正在生成回复。回到该页点击 **停止** 即可单独取消。重新连接、更换令牌或服务地址会取消所有请求并清空本地草稿。

| 模式 | 用法 |
| --- | --- |
| 知识库（Knowledge） | 例如，提问“`MOVJ` 指令有什么作用？”展开 **参考资料** 可查看相关的手册摘录。每次提问时请提供完整的上下文。 |
| 通用编程（Coding） | 描述任务，例如“用整数寄存器循环计数三次，不使用运动或 I/O 指令”。检查修正后的程序草稿和校验警告。 |
| 模板编程（Template） | 根据所选控制器版本选择模板类别。分别检查模板和通过校验的展开程序。 |
| 程序解析（Analysis） | 点击 **分析源码**，选择 **Send Selection** 发送选中内容，或选择 **Send Active File** 发送当前文件。点击 **对比注释**，在只读视图中对比提交时的源码和带注释的版本。 |

点击左上角的时钟图标可查看当前标签页的历史对话。选择会话继续对话，点击 **加载更多** 查看更早的记录，或点击 **删除** 并确认删除。点击右上角的 **＋** 可在当前页开始新对话。未完成的回复也可能保存在历史记录中。

侧边栏实时显示的内容尚未校验。只有在草稿生成完毕并通过所选控制器版本的校验后，才能点击 **在未保存的 SPF 文件中打开**。打开草稿不会修改当前文档。

### 单次问答与程序生成

命令面板和编辑器右键菜单还提供两条命令。

- **Ask About SPF** 在当前文件旁以纯文本显示单次回答。个人 API 不会将这次问答保存为会话。
- **Draft Program** 新建编程会话，并在新的未保存文件中打开通过校验的最终程序。点击 **Show Warnings** 可查看警告。

### 旧版服务和本地服务

连接旧版私有服务时，请填写服务根地址（例如 `http://127.0.0.1:40000`），再运行 **SIASUN SPF: Set Backend API Key**，输入管理员提供的旧版密钥。此模式仅支持单次问答和程序生成。请妥善保管共享密钥。

连接本地个人 API 时，请在服务根地址后加上 `/vscode/v1`，并使用个人令牌。只有回环地址允许使用 HTTP。在远程开发环境中，回环地址指向运行扩展宿主的机器。

### 数据共享与程序复核

- **Send Prompt Only** 仅发送提示词和生成设置。选择 **Include Selection** 还会发送 SPF 编辑器中主选区的内容。
- 源码分析只在确认后发送选中的文本或当前 SPF 文件的全部内容。文件名和路径保留在本地。单次输入上限为 32,000 个字符。
- 后端会保存会话内容，也可能调用外部模型服务。请勿提交敏感信息。取消请求不会撤回已发送的数据。遇到配额限制时，请按提示等待后再试。

**使用程序前必须由工程人员复核。** 请核对控制器版本、已安装的选件、示教点、坐标系、速度、I/O 分配及联锁条件。扩展无法验证现场安全性，也不能运行作业或将作业上传到控制器。

有关服务配置和令牌管理，请参阅[管理员指南](https://gitlab.com/siasunx1/llm-backend/-/blob/arch-migrate/deploy/VSCODE_AI.md)。[实施计划](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/public-ai-implementation-plan.md)介绍了 API 约定和发布前的检查步骤。

## 在 Emacs 和 Neovim 中使用

独立语言服务器 `siasun-spf-lsp` 通过标准输入输出为两款编辑器提供相同的离线语言功能，只需安装一次。Linux x86-64 压缩包包含运行时、四套解析器、编辑器配置和示例。AI 和 Python 命令仅在 VS Code 中可用。

- [配置 Emacs 和 Eglot](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/emacs.md)
- [配置 Neovim 内置 LSP 客户端](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/neovim.md)

要从源码构建独立语言服务器，请使用 Node.js 26.9 或更高版本，依次运行 `npm ci` 和 `npm run package:lsp`。发行包检查步骤见 `docs/development.md`。

## 从源码构建 VS Code 扩展

使用 Node.js 22 或更高版本，在扩展目录中依次运行 `npm ci`、`npm test` 和 `npm run package`。有关隔离环境测试、更新解析器和发布到扩展市场的说明，请参阅 `docs/development.md`。通用编程助手的产品需求见 `docs/PRD.md`。

---

## English

[简体中文](#spf-assistant-for-siasun) | **English**

Write SIASUN Script Language programs in desktop VS Code. The extension starts a bundled language server with separate RC4 and RC5 parsers. Linting, completions, hover help, label navigation and formatting work offline, including in Restricted Mode. You can also connect a compatible llm-backend for questions, program drafts and source analysis.

The extension treats `.txt` and `.TXT` files as SPF source, just like `.spf` and `.SPF`. For ordinary text files, click the language mode in the status bar and select **Plain Text**.

### Run an SPF notebook

Install `siasun-spf-jupyter` 0.4.0 and set `siasunSpf.pythonPath` to its Python executable. Open an `.ipynb` file or use **Create Notebook from SPF or SPF+ Source**. Choose **SIASUN SPF RC4 (local)** or **SIASUN SPF RC5 (local)**. Run a cell in a trusted workspace. Editing and diagnostics work without starting Python.

Use **Show Live Notebook Registers** and **Next Recorded SPF Step** to inspect the results. **Review Notebook SDK and HOST Permissions** grants access for the current session. Approved code runs with your account privileges. Restart clears permissions and registers. See the [notebook setup and walkthrough](docs/jupyter-integration.md).

### First program

1. In VS Code 1.96 or later, run `code --install-extension robot-tools.siasun-spf` or download the VSIX from [GitHub Releases](https://github.com/Binjian/siasun-spf-vsc/releases) and choose **Extensions → … → Install from VSIX…**.
2. Open a `.spf` or `.txt` file. To start from scratch, run **SIASUN SPF: New Program** from the Command Palette. The starter contains only `NOP`, an editable comment and `END`.
3. Check **SPF RC4** or **SPF RC5** in the status bar. If detection is inconclusive, the extension uses RC5 and shows **SPF RC5 (assumed)**. Hover for an explanation. Clicking the indicator to switch dialects rewrites the current file's instructions by default.
4. Type an instruction at the start of a line, press **Ctrl+Space** and use **Tab** to move through its operands. Hover over an instruction for help. Press **F12** on a jump target to find its label, or browse labels in Outline.

Try this RC5 counter in a scratch file. It uses an integer register and contains no motion or output commands.

```text
NOP
I[1] = 0
LABEL "count"
    I[1] = I[1] + 1
    IF I[1] < 3 : GOTO "count"
END
```

Change `GOTO "count"` to `GOTO "other"` and leave `LABEL "count"` unchanged. The Problems panel will warn you that the target has no matching label.

### Completing instructions and renaming labels

Undo the last change and place the cursor on `"count"`. Press **Shift+F12** to find references in the current program. Press **F2** and enter `loop` without quotes. The definition and jump change together. Comments and unrelated strings stay intact. For RC4, rename `L10` by entering `20` or `L20`. Resolve syntax errors or conflicting labels before renaming.

Type an instruction followed by a space. Press **Ctrl+Space** for suggestions at the cursor or **Ctrl+Shift+Space** to see which parameter comes next.

| Instruction | Suggestions |
| --- | --- |
| `MOVJ` | Points and position registers used in this file, followed by speed, acceleration and stop options |
| `GOTO` | Labels in this program, including later definitions |
| `CALL` | Matching file names from this workspace folder, without the extension for RC4 |
| `OUT`, `SETFRAME` | Output ports or frame types supported by the current dialect |

For `CALL`, VS Code looks at up to 500 matching `.spf` and `.txt` paths without reading their contents. Confirm that the job exists on your controller. Standalone language server clients get names from other open SPF documents.

Press Enter after a complete RC4 `IF THEN` or RC5 `IF`, `WHILE`, `FOR` or `SWITCH` header to insert the missing terminator and place the cursor inside the block. Set `siasunSpf.autoCloseBlocks` to `false` to disable this feature.

### Detecting and switching dialects

When you open a `.spf` or `.txt` file in **SIASUN SPF** mode, the VS Code extension detects the dialect from its instructions and keeps it until you close the file. Choose **Use configured default** to follow `siasunSpf.dialect` instead. Changing that setting leaves the text of open files unchanged. Standalone language server clients still supply the dialect.

Both settings below default to `true`. Set either to `false` in user or workspace settings to turn it off.

- `siasunSpf.autoFormatOnOpen` formats the file once on open. Detection still runs when this setting is off.
- `siasunSpf.autoRewriteOnDialectChange` converts instructions when you explicitly switch the file between RC4 and RC5. Choose **Use RC4 without rewriting** or **Use RC5 without rewriting** to change language features just this once.

To review changes first, choose the preview option in the status bar or run **SIASUN SPF: Preview Dialect Conversion**. In the read-only diff, click the **Apply Dialect Conversion** check mark to apply the changes or close the tab to cancel. If the source or dialect changes, open a fresh preview. You can preview and apply a conversion even when automatic rewriting is off.

You can undo each automatic edit in one step. The extension does not save the file itself. VS Code's Auto Save settings still apply.

Conversion covers common assignments, arithmetic, digital I/O, branches and basic motion instructions. When converting to RC4, the extension assigns numbers to quoted labels and updates jumps to match. For ordinary `MOVJ` and `MOVL` commands, the converter maps `CNT=0` to `FINE` and vice versa.

| Operation | RC4 | RC5 |
| --- | --- | --- |
| Initialize a counter | `SET I1 0` | `I[1] = 0` |
| Increment it | `ADD I1 1` | `I[1] = I[1] + 1` |
| Define a label | `L10` | `LABEL "L10"` |
| Branch to it | `IF I1<3 L10` | `IF I[1] < 3 : GOTO "L10"` |
| Joint move | `MOVJ P1 VJ=20 ACC=50 CNT=0` | `MOVJ P[1] V = 20 ACC = 50 FINE` |
| Linear move | `MOVL PR2 VL=50 ACC=50 CNT=0` | `MOVL PR[2] V = 50 ACC = 50 FINE` |

Undo and Redo restore the file's dialect with its text. Switch back while the converted file is still open and unchanged to restore the original text and label names. The extension flags changes to label numbering and motion stops for review.

If an instruction is unsupported, syntax is invalid or labels are duplicate or unresolved, the extension switches dialects, warns you and leaves the entire source unchanged. Choose **Show Source** to jump to the problem line. **Review conversions before use.** Syntax and label checks cannot confirm equivalent behavior on the two controllers.

### Local checks

The Problems panel shows syntax errors and, after successful parsing, duplicate or unresolved labels. The RC5 grammar expects `NOP` through `END` without internal blank lines. RC4 also accepts fragments. The native parsers now include RC4 byte logic and `ARCC`, RC5 `SETP` and root-pass recording, and `FDSL` and `SPRJ` for both dialects.

The editor checks the selected native dialect inside `#INST`. When the job envelope parses, it also checks missing, duplicate and unused taught points, axis counts and frame-pair syntax. On a direct position, press **F12** to find the definition, **Shift+F12** to list references or **F2** to change the index in this job. Renaming requires one definition, an unused target and no indirect reference in the same bank. A global `PR` rename affects only the current document. **F12** on a direct `CALL` lists matching workspace jobs. Standalone clients can navigate to open jobs.

Legacy exports with unrecognized metadata retain instruction-only editing. For strict checks use **Check Full Job and Controller Profile**. This command also checks register bounds, units and inventories supplied in `siasunSpf.profiles.rc4` or `siasunSpf.profiles.rc5`. Each entry accepts the parser's `ControllerProfile` fields and an optional `frames` object such as `{"TF":[1],"UF":[0]}`. Results in Problems are cleared on edits.

Set `siasunSpf.diagnostics` to `false` to disable Problems entries. Local analysis skips files above one million UTF-16 units and reports a warning if parsing times out. Up to 100 issues appear per file.

### SPF+ authoring

Open a `.spfplus` or `.spf+` file to use the **SIASUN SPF+** language mode. The editor provides highlighting, diagnostics, snippets and navigation for aliases, constants, procedure calls and parameters. It leaves the source out of automatic native formatting and conversion. For example, save the following as `counter.spfplus`.

```text
CONST BATCH = 3
ALIAS count = I[1]
PROC bump(dst)
    dst += 1
ENDPROC
count = 0
REPEAT BATCH
    CALL bump(count)
ENDREPEAT
```

**Compile SPF+ to New Editor** and **Check Full Job and Controller Profile** run only on explicit request in a trusted workspace. Install the [parser's Python binding](https://gitlab.com/siasunx1/tree-sitter-siasun) from revision `d028a51` or a compatible build in a Python 3.12+ virtual environment. In the parent checkout, run `python -m pip install ./vendors/treesitter4robotcode/vendors/tree-sitter-siasun` from the repository root. Set `siasunSpf.pythonPath` to the environment's interpreter. The extension runs it in isolated mode and sends the active document through standard input.

For the example, reserve a free integer register in `siasunSpf.scratchRegisters`, such as `[80]` if I80 is unused by the project. The default is empty. Choose RC4 or RC5, then select the main program or a generated procedure. Each selection opens in an untitled editor. Run the command again to open another job. Supply any external job names through the selected profile's `jobs` inventory. Check the generated names, taught positions and register allocation before use. These commands never execute programs or contact a controller.

### Precompiled C, C++ and Rust libraries

Opening or editing SPF+ uses the bundled parser. A trusted workspace and an explicit command are required to inspect headers or execute a program. Set `siasunSpf.pythonPath` to Python 3.12+ with the [parser](https://gitlab.com/siasunx1/tree-sitter-siasun/-/tree/spf-libraries-phase10-v1) and [compiler](https://gitlab.com/siasunx1/siasun-spf-compiler/-/tree/spf-libraries-phase10-v1) from `spf-libraries-phase10-v1`. Install the matching SDK toolchain described in the [demo](https://gitlab.com/siasunx1/spf-library-demo/-/tree/spf-libraries-phase10-v1).

From that demo directory, run `python typed_demo.py --build-only --build-dir sdk` and open `sdk/program.spfplus`. The following excerpt uses the C library.

```text
IMPORT LIBRARY geometry
R[1] = geometry.c_gain(1.25, TRUE)
$target = geometry.c_shift({x: -0.5, y: 3.25}, R[1])
R[2] = geometry.c_total([$target.x, $target.y, $target.x])
```

1. **Inspect SPF+ Libraries** asks for RC4 or RC5, a manifest such as `sdk/spf-libraries.toml`, and static or dynamic linkage. Review the files before allowing Clang to parse all declared SDK headers. The output lists the signatures. You can inspect an unfinished buffer to get completion while fixing the source.
2. Type `geometry.` on the right of an assignment for functions compatible with that destination. Use **Ctrl+Space** for imported calls, hover for parameter types, and try `$target.` inside a library call for fields. Local diagnostics flag unknown imports, arity, register banks, record fields, array lengths and handle ownership. **Check SPF+ Calls Against Inspected Libraries** invokes the local SPF+ parser on the current buffer with the cached signatures and selected profile, without reading the SDK again.
3. **Run SPF+ Libraries Offline** always starts a new inspection. Review the exact imports and SDK files before choosing **Run Once**. The extension checks the source, settings and direct SDK files against the reviewed snapshot. The **SIASUN SPF+ Libraries** output lists the reached calls, their source lines, arguments and results, and the final registers. Managed pointers appear as `<handle>`. Runs allow up to 64 library calls. A library approval never authorizes inline HOST blocks.
4. **Forget SPF+ Library Signatures** clears the document's in-memory catalog. Closing the document, changing SPF settings or observed SDK file changes also invalidate the catalog. Inspect again after changing SDKs, transitive dependencies, toolchains, linkage or dialect. Ordinary edits do not start Python or Clang.

Only run trusted libraries. Native code can access files, launch processes and use the network with your account privileges. The offline VM simulates robot operations. A matching header cannot establish that an arbitrary binary implements the declared ABI.

When generating or repairing a constrained block, choose which inspected library names to include. Review the inert signature data in the confirmation dialog before sharing it with the configured provider. The extension checks the proposed source against the local signatures before offering a diff. Guidance never executes library functions.

#### Strings, enums, bytes and writable arguments

Run `python parameters_demo.py --build-only --build-dir params` in the demo checkout. Open `params/program.spfplus` or `params/buffers.spfplus` and inspect `params/spf-libraries.toml`. Both examples work with RC4 and RC5 under static and dynamic linkage. Try this shorter program with the same SDK.

```text
IMPORT LIBRARY geometry
IMPORT LIBRARY filtering
I[1] = 1
I[2] = 2
I[3] = 3
I[4] = geometry.c_adjust("轴", [I[1], I[2], I[3]])
I[5] = filtering.rust_transform("Run", [0, 128, 255], [I[1], I[2], I[3]])
```

The trace shows the inputs before each call and the updated `INOUT` values by parameter name. The first call adds three to each register because `"轴"` takes three UTF-8 bytes. It returns 15 and writes back `[4, 5, 6]`. The second call reads those values and returns 0, the value of `Idle`.

- Use double-quoted JSON strings. The byte limit applies after decoding escapes. This SDK accepts up to 16 bytes and forbids embedded NULs.
- Press **Ctrl+Space** in an enum argument for member names. You can also pass a declared numeric value or an I register holding one. Store the result in an I register.
- A `BUFFER BYTE[3]` takes exactly three values in the range 0–255. Read-only inputs can share registers with writable arguments.
- Each `INOUT` array requires initialized, distinct writable registers. Use I for integers, Booleans and bytes, or R for real and double values. Review the suggested registers before running. The result destination and all writable arguments must be disjoint, including aliases.

### Embedded host functions

Open [hosts.spfplus](https://gitlab.com/siasunx1/siasun-spf-vsc/-/blob/master/examples/hosts.spfplus) for a four-language example, or try the following in a new SPF+ document.

```text
HOST PYTHON twice(x: INT) -> INT
    return x * 2
ENDHOST
I[1] = twice(21)
```

Use **Ctrl+Space** for declarations, guest keywords and parameter names. Use **F12** on a call to open the definition. The language server checks the SPF+ call and signature as you type. TextMate delegates body coloring to the installed language grammars. Editing a file never starts guest tools.

For inspection or execution, choose a trusted workspace and set `siasunSpf.pythonPath` to a Python 3.12+ environment with the [parser](https://gitlab.com/siasunx1/tree-sitter-siasun/-/tree/spf-hosts-v1) and [compiler](https://gitlab.com/siasunx1/siasun-spf-compiler/-/tree/spf-hosts-v1) at `spf-hosts-v1` or compatible revisions. Use a fresh environment or reinstall both if older builds share the same package versions. From the parent checkout, run the following in the active environment.

```sh
python -m pip install --force-reinstall ./vendors/siasun-spf-jupyter/third_party/tree_sitter_siasun-0.1.0.tar.gz ./vendors/siasun-spf-jupyter/third_party/siasun_spf_compiler-0.2.0.tar.gz
```

These archives ship with [siasun-spf-jupyter 0.3.0](https://gitlab.com/siasunx1/siasun-spf-jupyter/-/tree/spf-hosts-phase4-v1/third_party). Check that revision if the parent checkout still pins older dependencies.

1. Choose **Inspect SPF+ Hosts**, then RC4 or RC5. The **SIASUN SPF+ Hosts** output channel lists signatures, body lines, calls and scratch use. Inspection links the current buffer without compiling or running guest bodies.
2. Review the entire file. **Run SPF+ Hosts Offline** checks the current buffer, target and profile, then requests **Run Once** for the listed languages. The robot is simulated. Workers and compilers run **unsandboxed with your account privileges**, inherit the environment and can access files and the network. Cancellation cannot undo external effects.
3. The output shows register values, VM steps, symbolic event count and the actual calls. Select **Show Trace** to jump to a call. The Python example returns 42 in `I1` on RC4 and `I[1]` on RC5. The four-language example ends at 51 in the fifth integer register. Look in **Problems** for mapped errors.

Declare `HOST PYTHON`, `HOST RUST`, `HOST C` or `HOST CPP` (`C++` also works). Indent the body and put `ENDHOST` in column one. The call must occupy the entire right side of an integer register assignment. Arguments and results are signed 32-bit integers. Configure `siasunSpf.scratchRegisters` for computed arguments. Use standard-library Python, Rust 2021, C11 or C++17. Set `SPF_RUSTC`, `SPF_CC` or `SPF_CXX` in the editor environment to override compiler discovery.

Each run begins with fresh VM state. Only reached functions build or run. The editor limits runs to 10,000 VM steps and 64 host calls. Native SPF export cannot include host functions. See the [compiler guide](https://gitlab.com/siasunx1/siasun-spf-compiler/-/blob/master/docs/hosts.md) for the full contract and worker limits.

### Constrained block proposals

In a trusted workspace, point `siasunSpf.pythonPath` to a Python 3.12+ environment with the three packages below. From the parent repository root, install them together or supply matching wheels.

```sh
python -m pip install ./vendors/treesitter4robotcode/vendors/tree-sitter-siasun ./vendors/siasun-spf-compiler ./vendors/siasun-spf-guidance
```

The default `siasunSpf.guidanceProvider` is `offline`. It accepts a small set of English prompts and JSON plans without a model or chat account. To try a counter, reserve an unused scratch register and limit the permitted registers in your settings. This example assumes I[80] is free.

```json
{
  "siasunSpf.scratchRegisters": [80],
  "siasunSpf.profiles": { "rc5": { "register_bounds": { "I": [1, 99] } } },
  "siasunSpf.guidanceInventory": { "rc5": { "registers": [1, 2] } }
}
```

1. Select whole lines in an SPF or SPF+ editor and choose **Generate Constrained Block**. Try `Count 3 times by 2 in I[1]`. A standalone comment prefills the prompt. A cursor on an instruction inserts above it.
2. For a block that automatic dialect conversion cannot translate, work on a copy with the target dialect selected without rewriting. Select the block and use **Repair Block with Guidance** to submit its source, or use the generation command to describe the desired behavior. A Quick Fix is also available on SIASUN diagnostics. Offline repairs cover a few cases such as an unambiguous misspelled jump target.
3. Check the destination, prompt or repair source and constraints before choosing **Generate Preview**. Python checks the complete edited document locally. Review warnings and the read-only diff, then choose **Apply Guidance Proposal** to change the source. Regenerate if the document, dialect or relevant settings change. Verify migrated behavior independently.

Set `profiles` per dialect for register bounds, jobs and positions. The default integer indices are 1–10, excluding out-of-range and reserved registers. In each `guidanceInventory` entry, explicitly list any approved `outputs`, reviewed `moves` (name, op, point, v, acc and cnt), and zero-argument `procedures` for direct SPF+ generation. Each motion point must appear in the profile. Native fragment jumps can use local labels.

To enable model requests, choose `ollama` or `llamacpp` and set `SPF_GUIDANCE_URL` in the extension host environment to an HTTPS or loopback HTTP base URL. Ollama also needs `SPF_GUIDANCE_MODEL`. Direct source generation requires a llama.cpp server built with llguidance. Each preview requires confirmation. The service may retain prompts, repair text and constraints. Keep sensitive material local.

#### Require a Lean comparison before preview

Install a platform wheel of `robot-language-lean-checker` including its native verifier in the same environment as the Lean-enabled guidance package. Enable `siasunSpf.guidanceLean` in your user settings. It defaults to `false`. Try `Set I[1] to 7` in an RC5 editor.

The checker and the SPF VM compare final integer registers for the proposed block in isolation, with no initial register values. SPF+ proposals use the generated native instructions. The diff title shows the number of Lean states checked. The result covers this one execution only. Python still checks the merged document separately. Review interactions with surrounding code before applying.

A missing checker, unsupported operation, inconclusive result or disagreement blocks the preview. Use self-contained integer logic. For a disagreement, inspect the reported differences and any suggested Jupyter `%assert` before adding it to a regression test. The extension never runs the assertion.

Offline mode makes one local attempt. With Lean enabled and a model provider selected, the confirmation covers up to two requests. For repairs, Lean checks runnable source before the first request and that request can include the findings. A retry may send the draft, diagnostics and trace to the same service. Either request can include the case index when applicable and the differing VM and Lean values for up to eight registers. Full register maps and replay objects stay local.

### Formatting

Check the dialect in the status bar, then run **Format Document** or select lines and run **Format Selection**.

SPF files default to **four spaces per level** in VS Code. Automatic indentation detection is off so that formatting and snippets use the same settings even in files with mixed indentation. To use a different width or tabs, set `editor.tabSize` and `editor.insertSpaces` under `[siasun-spf]`.

The formatter trims trailing whitespace on instructions and normalizes spacing around operators, parentheses and subscripts. For example, RC5 `I [ 1 ]=( I[2]+1 )*-2` becomes `I[1] = (I[2] + 1) * -2`. RC4 motion parameters keep their compact form, such as `VJ=20`.

In RC5, setup lines before the first `LABEL` stay flush left. Instructions and comments under a label indent one level until the next label in the same block or the end of the block. Top-level labels and `END` stay flush left. A single-line `IF … : GOTO` adds no extra indentation.

The formatter preserves comments, strings, line endings and job data outside the instruction section. It skips files with syntax errors, files over the analysis limit and jobs that time out. It also skips edits if the revised instructions parse differently.

To opt into formatting on save for SPF files, add these entries to your VS Code `settings.json`.

```json
{
  "[siasun-spf]": {
    "editor.defaultFormatter": "robot-tools.siasun-spf",
    "editor.formatOnSave": true
  }
}
```

### Optional online assistance

AI is off by default. Local editing, linting and formatting require no account,
network access or separate language server installation.

#### Connect to llm-backend

1. Obtain the full HTTPS URL and a personal token from your service operator.
   The public API shares the mini-program's FastAPI service and uses a separate
   account. The operator must enable it first.
2. Open a trusted workspace. Choose **SIASUN SPF: Open AI Assistant** or click
   **SPF Assistant** in the Activity Bar. Use **Backend URL** to set
   `siasunSpf.backendUrl` in your user settings. Replace the example hostname
   with the one approved by your operator.

   ```json
   {
     "siasunSpf.backendUrl": "https://ai.example.org/vscode/v1",
     "siasunSpf.dialect": "rc5"
   }
   ```

3. Choose **Set token**, paste the token and select **Connect**. Expand the
   account name to check expiry, supported features and request limits.
   **SIASUN SPF: Test AI Connection** also checks the account without sending
   a prompt.
4. Choose a tab above the message box and select RC4 or RC5. Enter a prompt
   and click the send arrow or press
   **Ctrl+Enter** (**Cmd+Enter** on macOS), then review the destination and
   content before confirming.

VS Code SecretStorage keeps credentials separate for each URL. Use **Clear
token** or **SIASUN SPF: Clear Backend API Key** before changing servers to
remove the current credential. Clear the URL to return to offline use. An
operator can revoke a lost token. Clearing it locally leaves saved sessions
on the server.

#### Using the four chat tabs

You can preview each tab offline. After you connect, tabs outside your
account's permissions are disabled. Use the left and right arrow keys to
switch when a tab has focus.

Each tab keeps its own conversation, draft and controller choice. A dot
marks a reply still in progress. You can switch away while it runs and
return to press **Stop** to cancel just that reply. Reconnecting or changing
the token or backend URL cancels all requests and clears local drafts.

| Mode | What you can do |
| --- | --- |
| Knowledge | Ask the knowledge base a question such as “What does MOVJ do?” and expand **References** for available manual excerpts. Each question should include enough context to stand alone. |
| Coding | Describe a program, for example “Count three iterations using an integer register without motion or I/O.” Review the corrected draft and validation warnings. |
| Template | Choose a category for the selected dialect. Review the template and any validated expansions separately. |
| Analysis | Choose **Analyze source**, then **Send Selection** or **Send Active File**. Use **Compare annotations** to inspect a read-only diff against the submitted snapshot. |

The **History** clock icon opens saved sessions for the current tab. Choose one to continue,
use **Load more** for older sessions or confirm **Delete** to remove a session.
The **+** button starts a new conversation in the current tab. Incomplete responses may remain in
history as partial turns.

The sidebar presents streamed text as unverified. **Open as unsaved SPF** is
available only for completed drafts with successful validation for the chosen
dialect. Opening a draft leaves your active document unchanged.

#### Ask About SPF and Draft Program

The Command Palette and the editor context menu also offer **Ask About SPF**
and **Draft Program**. Ask opens the one-shot answer as plain text beside
your file. The personal API does not save this question as a conversation.
Draft starts a fresh coding session and opens the final validated program in
a new unsaved editor. Choose **Show Warnings** to review advisories.

#### Legacy and local servers

For a legacy private deployment use its base URL, for example
`http://127.0.0.1:40000`, and **SIASUN SPF: Set Backend API Key** with the
operator-provided legacy key. Only Ask and Draft work in this mode. Keep
shared service keys private. For a local personal API append `/vscode/v1`
and use a personal token. HTTP is allowed only on loopback, which refers
to the extension host in Remote Development.

#### Data sharing and review

**Send Prompt Only** sends your prompt and generation settings. **Include
Selection** adds the primary SPF selection. Source analysis sends the selected
text or the entire active SPF file only after confirmation. File paths stay
local. The input limit is 32,000 characters. The backend stores conversation
content and may use external providers. Omit sensitive material. Cancellation
does not erase previously submitted data. For a quota error, wait for the
indicated retry interval.

**Engineering review is required.** Verify controller version, installed
options, taught points, frames, speeds, I/O assignments and interlocks before
use. The extension cannot verify physical safety, run jobs or upload them
to a controller.

See the [operator guide](https://gitlab.com/siasunx1/llm-backend/-/blob/arch-migrate/deploy/VSCODE_AI.md)
for setup and token management. The [implementation plan](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/public-ai-implementation-plan.md)
covers the API contract and release checks.

### Emacs and Neovim

The standalone `siasun-spf-lsp` executable provides the same offline language
features over stdio. One installation serves both editors. The Linux x86-64
archive includes the runtime, four parsers, editor configurations and examples.
The optional AI commands remain in VS Code.

- [Install with Emacs and Eglot](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/emacs.md)
- [Install with Neovim's built-in LSP client](https://github.com/Binjian/siasun-spf-vsc/blob/master/docs/neovim.md)

In a source checkout, run `npm ci` and `npm run package:lsp` with Node.js
26.9 or newer. See `docs/development.md` for the distribution checks.

### Building from source

In the extension folder, run `npm ci`, `npm test` and `npm run package` with Node.js 22 or newer. See `docs/development.md` for isolated editor tests, parser updates and Marketplace publishing. The general code assistant product requirements are in `docs/PRD.md`.
