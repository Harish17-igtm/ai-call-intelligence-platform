/**
 * Minimal interactive terminal prompts for one-time operator tools
 * (C4: src/scripts/provision-company-admin.ts).
 *
 * - askVisible(question): one line, echoed while it is typed.
 * - askHidden(question): one line that is NOT echoed at all (not even '*'), so neither the
 *   secret nor its length appears on the screen.
 *
 * Both read key presses in raw mode: Enter finishes; Backspace deletes the last character;
 * Ctrl+C or Ctrl+D cancels with PromptCancelledError; other control keys and escape sequences
 * (arrow keys, function keys) are ignored. Raw mode is always restored to its previous value and
 * the input is paused again afterwards.
 *
 * Secrets must never come from a pipe, a file or redirected input: callers check
 * isInteractiveTerminal() first and refuse to run otherwise. Nothing typed is logged, and the
 * typed characters are dropped as soon as the prompt has finished.
 */

/** The parts of process.stdin that the prompts use (structural, so tests can pass a fake). */
export interface PromptInput {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode(mode: boolean): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  removeListener(event: 'data', listener: (chunk: string) => void): unknown;
}

/** The parts of process.stdout that the prompts use. */
export interface PromptOutput {
  readonly isTTY?: boolean;
  write(text: string): unknown;
}

export interface TerminalPrompter {
  /** Reads one line, echoing what is typed. */
  askVisible(question: string): Promise<string>;
  /** Reads one line without echoing anything. */
  askHidden(question: string): Promise<string>;
}

/** The person cancelled the prompt with Ctrl+C or Ctrl+D. Contains no input. */
export class PromptCancelledError extends Error {
  constructor() {
    super('The prompt was cancelled.');
    this.name = 'PromptCancelledError';
  }
}

/** True only when both the input and the output are an interactive terminal (no pipe, no file). */
export function isInteractiveTerminal(input: { readonly isTTY?: boolean }, output: { readonly isTTY?: boolean }): boolean {
  return input.isTTY === true && output.isTTY === true;
}

const ENTER: ReadonlySet<string> = new Set(['\r', '\n']);
const CANCEL: ReadonlySet<string> = new Set(['\u0003', '\u0004']); // Ctrl+C, Ctrl+D
const BACKSPACE: ReadonlySet<string> = new Set(['\u007f', '\b']);
const ESCAPE = '\u001b';
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

/** Where the reader is inside an escape sequence (ESC [ ... final, ESC O x, or ESC x). */
type EscapeState = 'none' | 'escape' | 'csi' | 'single';

export function createTerminalPrompter(input: PromptInput, output: PromptOutput): TerminalPrompter {
  let active = false;

  const readLine = (question: string, echo: boolean): Promise<string> => {
    if (active) {
      return Promise.reject(new Error('Only one prompt can be active at a time.'));
    }
    active = true;

    return new Promise<string>((resolve, reject) => {
      const typed: string[] = [];
      const previousRawMode = input.isRaw === true;
      let escapeState: EscapeState = 'none';

      const finish = (error: Error | null): void => {
        input.removeListener('data', onData);
        input.setRawMode(previousRawMode);
        input.pause();
        output.write('\n');
        active = false;
        const line = typed.join('');
        typed.length = 0;
        if (error === null) {
          resolve(line);
        } else {
          reject(error);
        }
      };

      const onData = (chunk: string): void => {
        // for...of walks Unicode code points, so characters outside the BMP stay whole.
        for (const character of chunk) {
          if (escapeState === 'escape') {
            escapeState = character === '[' ? 'csi' : character === 'O' ? 'single' : 'none';
            continue;
          }
          if (escapeState === 'csi') {
            // A control sequence ends with a final character in the range @ to ~.
            if (character >= '@' && character <= '~') {
              escapeState = 'none';
            }
            continue;
          }
          if (escapeState === 'single') {
            escapeState = 'none';
            continue;
          }
          if (ENTER.has(character)) {
            finish(null);
            return; // anything after Enter in the same chunk is discarded
          }
          if (CANCEL.has(character)) {
            finish(new PromptCancelledError());
            return;
          }
          if (character === ESCAPE) {
            escapeState = 'escape';
            continue;
          }
          if (BACKSPACE.has(character)) {
            if (typed.length > 0) {
              typed.pop();
              if (echo) {
                output.write('\b \b');
              }
            }
            continue;
          }
          if (CONTROL_CHARACTER.test(character)) {
            continue;
          }
          typed.push(character);
          if (echo) {
            output.write(character);
          }
        }
      };

      output.write(question);
      input.setEncoding('utf8');
      input.setRawMode(true);
      input.on('data', onData);
      input.resume();
    });
  };

  return {
    askVisible: (question) => readLine(question, true),
    askHidden: (question) => readLine(question, false),
  };
}
