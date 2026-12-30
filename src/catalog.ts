export type Dialect = 'rc4' | 'rc5';

export interface Entry {
  label: string;
  description: string;
  snippet?: string;
}

// Keep placeholder values editable. The controller profile and taught points
// determine which registers, speeds and frames are appropriate for a cell.
const common: Entry[] = [
  { label: 'FDSL', description: 'Linear flow-drill fastening with a compact application point.',
    snippet: 'FDSL P${1:1} VL=${2:100} ACC=${3:100} CNT=${4:0} ET=${5:1} GUN=${6:1} TYPEID=${7:1} PROGNo=${8:1}' },
  { label: 'SPRJ', description: 'Joint self-piercing riveting with the current and next program numbers.',
    snippet: 'SPRJ P${1:1} VJ=${2:10} ACC=${3:100} CNT=${4:0} GUN=${5:1} RCNo=${6:1} PROGNo=${7:1} NEXTPROGNo=${8:2} GUNOPEN=${9:20}' },
  { label: 'PROGRAM', description: 'Start an empty SPF instruction section.',
    snippet: 'NOP\n${1:// Add instructions here}\nEND' },
  { label: 'NOP', description: 'Start the instruction section.', snippet: 'NOP' },
  { label: 'END', description: 'End the instruction section.', snippet: 'END' },
  { label: 'RET', description: 'Return from a called job. Place before END in RC5.', snippet: 'RET' },
  { label: 'ELSE', description: 'Run the alternative branch of an IF block.', snippet: 'ELSE' },
  { label: 'ENDIF', description: 'Close a block IF.', snippet: 'ENDIF' },
  { label: 'ACC', description: 'Motion acceleration as a percentage.' },
  { label: 'CNT', description: 'Blending level for the transition to the next motion.' },
  { label: 'P', description: 'Local position in the current job.' },
  { label: 'PR', description: 'Global position register.' },
  { label: 'I', description: 'Integer register.' },
  { label: 'R', description: 'Real number register.' },
  { label: 'B', description: 'Byte register.' },
  { label: 'S', description: 'String register.' },
];

const rc5: Entry[] = [
  ...common,
  { label: 'SETP', description: 'Set position configuration (CFG), joint turns (TN) or external tool (FRAME ET).',
    snippet: 'SETP ${1:P[1]} CFG ${2:FUT}' },
  { label: 'MLRPMON', description: 'Start recording a root pass.', snippet: 'MLRPMON RPM[${1:1}]' },
  { label: 'MLRPMOFF', description: 'Stop recording the root pass.', snippet: 'MLRPMOFF' },
  { label: 'SET', description: 'Copy a value into a register. Scalar expressions also support direct assignment.',
    snippet: 'SET ${1:I[1]} ${2:0}' },
  { label: 'MOVJ', description: 'Joint motion to a position. V is a percentage. End with FINE or CNT.',
    snippet: 'MOVJ ${1:P[1]} V = ${2:20} ACC = ${3:50} ${4:FINE}' },
  { label: 'MOVL', description: 'Linear motion to a position. V is in mm/s. End with FINE or CNT.',
    snippet: 'MOVL ${1:P[1]} V = ${2:50} ACC = ${3:50} ${4:FINE}' },
  { label: 'MOVC', description: 'Specify a position on a circular path.',
    snippet: 'MOVC ${1:P[1]} V = ${2:50} ACC = ${3:50} ${4:CNT = 0}' },
  { label: 'MOVS', description: 'Specify a position on a spline path.',
    snippet: 'MOVS ${1:P[1]} V = ${2:50} ACC = ${3:50} ${4:CNT = 0}' },
  { label: 'SETFRAME', description: 'Select a tool (TF), user (UF) or external tool (ET) frame.',
    snippet: 'SETFRAME ${1:TF} ${2:1}' },
  { label: 'IN', description: 'Read a digital port into a numeric register.',
    snippet: 'IN ${1:I[1]} = ${2:DI[1]}' },
  { label: 'OUT', description: 'Write a numeric value to a digital or group output.',
    snippet: 'OUT ${1:DO[1]} ${2:0}' },
  { label: 'WAIT', description: 'Wait for a port value with timeout T. A timeout of -1 waits indefinitely.',
    snippet: 'WAIT ${1:DI[1]} = ${2:1} T = ${3:1}' },
  { label: 'DELAY', description: 'Dwell for the specified interval T.', snippet: 'DELAY T = ${1:1}' },
  { label: 'IF', description: 'Run a conditional block. A single action can follow a colon on the IF line.',
    snippet: 'IF ${1:I[1] == 1}\n\t${2:// Add instructions here}\nENDIF' },
  { label: 'FOR', description: 'Repeat a block using an integer counter, continuation test and step.',
    snippet: 'FOR I[${1:1}] = ${2:1} I[$1] <= ${3:3} STEP ${4:1}\n\t${5:// Add instructions here}\nENDFOR' },
  { label: 'ENDFOR', description: 'Close a counted loop.', snippet: 'ENDFOR' },
  { label: 'WHILE', description: 'Repeat the block while the condition holds.',
    snippet: 'WHILE I[${1:1}] < ${2:3}\n\tI[$1] = I[$1] + ${3:1}\nENDWHILE' },
  { label: 'ENDWHILE', description: 'Close a WHILE loop.', snippet: 'ENDWHILE' },
  { label: 'LABEL', description: 'Define a quoted jump target in this job.', snippet: 'LABEL "${1:ready}"' },
  { label: 'GOTO', description: 'Jump to a quoted label in this job.', snippet: 'GOTO "${1:ready}"' },
  { label: 'CALL', description: 'Call a job by file name.', snippet: 'CALL ${1:job.spf}' },
  { label: 'PAUSE', description: 'Pause job execution.', snippet: 'PAUSE' },
  { label: 'V', description: 'Motion speed. MOVJ uses a percentage and MOVL uses mm/s.' },
  { label: 'FINE', description: 'Stop at the target position before continuing.' },
  { label: 'DI', description: 'Digital input port.' },
  { label: 'DO', description: 'Digital output port.' },
  { label: 'TF', description: 'Tool frame.' },
  { label: 'UF', description: 'User frame.' },
  { label: 'ET', description: 'External tool frame.' },
];

const rc4: Entry[] = [
  ...common,
  { label: 'AND', description: 'Store the bytewise AND in the first register.', snippet: 'AND ${1:B1} ${2:B2}' },
  { label: 'OR', description: 'Store the bytewise OR in the first register.', snippet: 'OR ${1:B1} ${2:B2}' },
  { label: 'NOT', description: 'Complement the second byte into the first.', snippet: 'NOT ${1:B1} ${2:B2}' },
  { label: 'ARCC', description: 'Circular arc welding motion with one target and circular speed.',
    snippet: 'ARCC ${1:P1} VC=${2:20} ACC=${3:100} CNT=${4:0}' },
  { label: 'SET', description: 'Assign a value to a compact register.', snippet: 'SET ${1:I1} ${2:0}' },
  { label: 'ADD', description: 'Add a value to a register.', snippet: 'ADD ${1:I1} ${2:1}' },
  { label: 'SUB', description: 'Subtract a value from a register.', snippet: 'SUB ${1:I1} ${2:1}' },
  { label: 'MOVJ', description: 'Joint motion to a position. VJ is a percentage.',
    snippet: 'MOVJ ${1:P1} VJ=${2:20} ACC=${3:50} CNT=${4:0}' },
  { label: 'MOVL', description: 'Linear motion to a position. VL is in mm/s.',
    snippet: 'MOVL ${1:P1} VL=${2:50} ACC=${3:50} CNT=${4:0}' },
  { label: 'MOVC', description: 'Circular motion through a via point to a destination.',
    snippet: 'MOVC ${1:P1} ${2:P2} VC=${3:50} ACC=${4:50} CNT=${5:0}' },
  { label: 'TF', description: 'Select a tool frame by number.', snippet: 'TF #${1:1}' },
  { label: 'UF', description: 'Select a user frame by number.', snippet: 'UF #${1:1}' },
  { label: 'OUT', description: 'Set a digital output to ON or OFF.', snippet: 'OUT OT#${1:1}=${2:OFF}' },
  { label: 'WAIT', description: 'Wait for a condition with timeout T in seconds. Use -1 to wait indefinitely.',
    snippet: 'WAIT IN#${1:1}=${2:ON} T=${3:1}' },
  { label: 'DELAY', description: 'Dwell for T seconds.', snippet: 'DELAY T=${1:1}' },
  { label: 'IF', description: 'Open an IF THEN block. A short branch uses IF IN#1=ON L10.',
    snippet: 'IF THEN ${1:I1=1}\n\t${2:// Add instructions here}\nENDIF' },
  { label: 'WHILE', description: 'Branch to a label while the condition holds.',
    snippet: 'WHILE ${1:I1<3} L${2:10}' },
  { label: 'LABEL', description: 'Define a numeric jump target using the short L form.', snippet: 'L${1:10}' },
  { label: 'GOTO', description: 'Jump to a local label.', snippet: 'GOTO L${1:10}' },
  { label: 'CALL', description: 'Call a job by its identifier.', snippet: 'CALL ${1:job}' },
  { label: 'VJ', description: 'Joint speed as a percentage.' },
  { label: 'VL', description: 'Linear speed in mm/s.' },
  { label: 'VC', description: 'Circular motion speed.' },
  { label: 'IN', description: 'Digital input port, written as IN# followed by a number.' },
  { label: 'OT', description: 'Digital output port, written as OT# followed by a number.' },
];

export function catalog(dialect: Dialect): readonly Entry[] {
  return dialect === 'rc4' ? rc4 : rc5;
}

// Snippet clients expand tabs using the editor settings. Plain text and
// hover examples use the SPF default of four spaces per level.
export function snippetExample(snippet: string): string {
  const defaults = new Map<string, string>();
  return snippet.replace(/\$\{(\d+):([^}]+)\}|\$(\d+)/g, (_, index, value, mirror) => {
    if (mirror) return defaults.get(mirror) ?? '';
    defaults.set(index, value);
    return value;
  }).replaceAll('\t', '    ');
}
