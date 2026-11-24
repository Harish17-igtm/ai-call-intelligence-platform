/**
 * Unit tests for src/common/terminal-prompt.ts (C4 first-administrator tool).
 *
 * The terminal is a fake: an EventEmitter that receives 'data' chunks the way process.stdin does
 * in raw mode, and an output that records everything written. Every typed value is fabricated.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  PromptCancelledError,
  createTerminalPrompter,
  isInteractiveTerminal,
} from '../../src/common/terminal-prompt.js';

class FakeInput extends EventEmitter {
  readonly isTTY = true;
  isRaw = false;
  readonly rawModeChanges: boolean[] = [];
  readonly setRawMode = vi.fn((mode: boolean) => {
    this.isRaw = mode;
    this.rawModeChanges.push(mode);
    return this;
  });
  readonly setEncoding = vi.fn(() => this);
  readonly resume = vi.fn(() => this);
  readonly pause = vi.fn(() => this);
}

class FakeOutput {
  readonly isTTY = true;
  readonly written: string[] = [];
  readonly write = vi.fn((text: string) => {
    this.written.push(text);
    return true;
  });
  text(): string {
    return this.written.join('');
  }
}

function setup() {
  const input = new FakeInput();
  const output = new FakeOutput();
  const prompter = createTerminalPrompter(input, output);
  /** Sends key presses once the prompt is listening. */
  const type = (...chunks: string[]): void => {
    for (const chunk of chunks) {
      input.emit('data', chunk);
    }
  };
  return { input, output, prompter, type };
}

const SECRET = 'FAKE-hidden-value-0001';

describe('askHidden', () => {
  it('returns what was typed and never echoes it, not even as asterisks', async () => {
    const { input, output, prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type(SECRET, '\r');

    await expect(answer).resolves.toBe(SECRET);
    expect(output.text()).toBe('Password: \n');
    expect(output.text()).not.toContain('*');
    expect(input.setEncoding).toHaveBeenCalledWith('utf8');
  });

  it('turns raw mode on while reading and restores the previous mode, then pauses the input', async () => {
    const { input, prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    expect(input.isRaw).toBe(true);
    type('abc\r');
    await answer;

    expect(input.rawModeChanges).toEqual([true, false]);
    expect(input.pause).toHaveBeenCalled();
    expect(input.listenerCount('data')).toBe(0);
  });

  it('Backspace removes the last character without writing anything', async () => {
    const { output, prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type('abcx', '\u007f', 'd', '\b', 'e\r');

    await expect(answer).resolves.toBe('abce');
    expect(output.text()).toBe('Password: \n');
  });

  it.each([
    ['Ctrl+C', '\u0003'],
    ['Ctrl+D', '\u0004'],
  ])('%s cancels with PromptCancelledError and restores raw mode', async (_label, key) => {
    const { input, prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type('partly typed', key);

    await expect(answer).rejects.toBeInstanceOf(PromptCancelledError);
    expect(input.rawModeChanges).toEqual([true, false]);
    expect(input.listenerCount('data')).toBe(0);
  });

  it('ignores arrow keys, function keys and other control characters', async () => {
    const { prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type('a', '\u001b[A', 'b', '\u001b[1;5C', 'c', '\u001bOP', 'd', '\t', 'e\r');

    await expect(answer).resolves.toBe('abcde');
  });

  it('keeps characters outside the Basic Multilingual Plane whole', async () => {
    const { prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type('ke\u{1F511}yé\r');

    await expect(answer).resolves.toBe('ke\u{1F511}yé');
  });

  it('stops at Enter and discards anything after it in the same chunk', async () => {
    const { prompter, type } = setup();

    const answer = prompter.askHidden('Password: ');
    type('first\rsecond-line');

    await expect(answer).resolves.toBe('first');
  });
});

describe('askVisible', () => {
  it('echoes typed characters and erases them on Backspace', async () => {
    const { output, prompter, type } = setup();

    const answer = prompter.askVisible('Email: ');
    type('ab', '\u007f', 'c\r');

    await expect(answer).resolves.toBe('ac');
    expect(output.text()).toBe('Email: ab\b \bc\n');
  });

  it('allows the next prompt only after the previous one has finished', async () => {
    const { prompter, type } = setup();

    const first = prompter.askVisible('Name: ');
    await expect(prompter.askHidden('Password: ')).rejects.toThrow('Only one prompt can be active at a time.');
    type('Fake Name\r');
    await expect(first).resolves.toBe('Fake Name');

    const second = prompter.askHidden('Password: ');
    type(`${SECRET}\r`);
    await expect(second).resolves.toBe(SECRET);
  });
});

describe('isInteractiveTerminal', () => {
  it('is true only when both input and output are terminals', () => {
    expect(isInteractiveTerminal({ isTTY: true }, { isTTY: true })).toBe(true);
    expect(isInteractiveTerminal({ isTTY: false }, { isTTY: true })).toBe(false);
    expect(isInteractiveTerminal({ isTTY: true }, { isTTY: false })).toBe(false);
    expect(isInteractiveTerminal({}, {})).toBe(false);
  });
});
