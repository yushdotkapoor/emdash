/** @vitest-environment jsdom */
import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptEditorModel } from './prompt-editor-model';

let model: PromptEditorModel;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
});

afterEach(() => {
  model.dispose();
  vi.useRealTimers();
});

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** Types one key at a time at the caret; `<` is Backspace. */
function type(editor: Editor, keys: string) {
  for (const key of keys) {
    const { head } = editor.state.selection;
    if (key === '<') editor.commands.deleteRange({ from: head - 1, to: head });
    else editor.commands.insertContent(key);
    wait(100);
  }
}

/** A model with a view, so the test can type and move the caret as the user does. */
function open(text = ''): Editor {
  model = new PromptEditorModel({ text });
  const { editor } = model.attach(document.createElement('div'));
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return editor;
}

describe('live text', () => {
  it('replaces its own text in place', () => {
    open();
    const live = model.openLiveText(() => {});
    expect(live.set('Look at the worker office')).toBe(true);
    expect(model.getText()).toBe('Look at the worker office');
    expect(live.set('Look at the worker archive, and')).toBe(true);
    expect(model.getText()).toBe('Look at the worker archive, and');
    expect(live.set('Look')).toBe(true);
    expect(model.getText()).toBe('Look');
  });

  it('works in a draft that is not on screen', () => {
    model = new PromptEditorModel({ text: '' });
    const live = model.openLiveText(() => {});
    live.set('one');
    live.set('one two');
    live.finish();
    expect(model.getText()).toBe('one two ');
  });

  it('goes on when the draft leaves the screen and comes back', () => {
    model = new PromptEditorModel({ text: 'Hi' });
    const view = model.attach(document.createElement('div'));
    view.editor.commands.setTextSelection(3);
    const live = model.openLiveText(() => {});
    live.set('one');
    view.detach();
    live.set('one two');
    expect(model.getText()).toBe('Hi one two');
    model.attach(document.createElement('div'));
    live.set('one two three');
    live.finish();
    expect(model.getText()).toBe('Hi one two three ');
  });

  it('puts a space after the word it follows, and only there', () => {
    open('Hello');
    const live = model.openLiveText(() => {});
    live.set('there');
    live.set('there you');
    expect(model.getText()).toBe('Hello there you');
    live.finish();
    model.openLiveText(() => {}).set('are');
    expect(model.getText()).toBe('Hello there you are');
  });

  it('starts at the cursor and leaves what the user types elsewhere alone', () => {
    const editor = open('ab');
    editor.commands.setTextSelection(2);
    const live = model.openLiveText(() => {});
    live.set('one');
    expect(model.getText()).toBe('a one b');
    editor.commands.insertContentAt(1, 'X');
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, 'Y');
    expect(live.set('one two')).toBe(true);
    expect(model.getText()).toBe('Xa one two bY');
  });

  it('hands over text the user edits and goes on after it', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('fix the worker office');
    editor.commands.insertContentAt({ from: 16, to: 22 }, 'archive');
    expect(model.getText()).toBe('fix the worker archive');
    expect(live.set('fix the worker office and')).toBe(false);
    expect(model.getText()).toBe('fix the worker archive');
    expect(live.set('and then')).toBe(true);
    expect(live.set('and then test')).toBe(true);
    expect(model.getText()).toBe('fix the worker archive and then test');
  });

  it('goes on after a line break the user adds at the end', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('First point.');
    editor.commands.setHardBreak();
    expect(live.set('First point. Second')).toBe(false);
    live.set('Second');
    expect(model.getText()).toBe('First point.\nSecond');
  });

  it('follows words the user types before anything was said', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    editor.commands.insertContent('Note:');
    expect(live.set('hello')).toBe(true);
    expect(model.getText()).toBe('Note: hello');
  });

  it('keeps a caret in the part that did not change', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('look at the side');
    editor.commands.setTextSelection(5);
    live.set('look at the sidebar');
    expect(editor.state.selection.head).toBe(5);
    live.finish();
    expect(editor.state.selection.head).toBe(5);
  });

  it('keeps a caret at the end at the end', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('look at the office');
    live.set('look at the archive now');
    live.finish();
    editor.commands.insertContent('!');
    expect(model.getText()).toBe('look at the archive now !');
  });

  it('replaces the selection, and brings it back when discarded', () => {
    const editor = open('keep this part');
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const live = model.openLiveText(() => {});
    expect(model.getText()).toBe('keep this part');
    live.set('that');
    live.set('that other');
    expect(model.getText()).toBe('keep that other part');
    live.discard();
    expect(model.getText()).toBe('keep this part');
    expect(live.set('late')).toBe(true);
    expect(model.getText()).toBe('keep this part');
  });

  it.each(['finish', 'discard'] as const)(
    'brings back the selection when no text is left: %s',
    (end) => {
      const editor = open('keep this part');
      editor.commands.setTextSelection({ from: 6, to: 10 });
      const live = model.openLiveText(() => {});
      live.set('um');
      live.set('');
      live[end]();
      expect(model.getText()).toBe('keep this part');
    }
  );

  it('brings back a selection over several lines', () => {
    const editor = open('one\ntwo\nthree');
    editor.commands.setTextSelection({ from: 2, to: 12 });
    const live = model.openLiveText(() => {});
    live.set('x');
    live.discard();
    expect(model.getText()).toBe('one\ntwo\nthree');
  });

  it('keeps text that looks like HTML', () => {
    open();
    const live = model.openLiveText(() => {});
    live.set('use a <Button> here');
    live.finish();
    expect(model.getText()).toBe('use a <Button> here ');
  });

  it('is one undo step, which brings back a replaced selection', () => {
    const editor = open('keep this part');
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const live = model.openLiveText(() => {});
    live.set('that');
    live.set('that other');
    live.finish();
    expect(model.getText()).toBe('keep that other part');
    editor.commands.undo();
    expect(model.getText()).toBe('keep this part');
    editor.commands.redo();
    expect(model.getText()).toBe('keep that other part');
  });

  it('keeps a word whole that the user is typing at the end', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('Look at the');
    type(editor, ' archi');
    expect(live.set('Look at the file')).toBe(false);
    live.set('file and then');
    type(editor, 've');
    live.set('file and then the store');
    expect(model.getText()).toBe('Look at the archive file and then the store');
  });

  it('lets the user delete a wrong word at the end while new words arrive', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('fix the wrong');
    type(editor, '<<');
    live.set('fix the wrong file');
    live.set('file now');
    type(editor, '<<<');
    type(editor, 'right');
    live.set('file now please');
    expect(model.getText()).toBe('fix the right file now please');
  });

  it('takes the caret along again once the user stops typing', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('First point.');
    editor.commands.setHardBreak();
    live.set('First point. Second');
    live.set('Second');
    wait(3_000);
    live.set('Second point.');
    editor.commands.setHardBreak();
    editor.commands.insertContent('-');
    expect(model.getText()).toBe('First point.\nSecond point.\n-');
  });

  it('puts the caret after the last words when it ends while the user types', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('one');
    type(editor, '!');
    live.set('one two');
    live.set('two');
    live.finish();
    editor.commands.insertContent('end');
    expect(model.getText()).toBe('one! two end');
  });

  it('leaves the caret where the user puts it, also right before the new words', () => {
    const editor = open();
    const live = model.openLiveText(() => {});
    live.set('one');
    type(editor, '!');
    live.set('one two');
    live.set('two');
    editor.commands.setTextSelection(1);
    editor.commands.setTextSelection(5);
    wait(3_000);
    live.set('two three');
    live.finish();
    expect(editor.state.selection.head).toBe(5);
  });

  it('replaces everything after Select all, and brings it back', () => {
    const editor = open('old draft\ntext');
    editor.commands.selectAll();
    const live = model.openLiveText(() => {});
    live.set('Please fix');
    // Still selected, it would be gone with the next key.
    expect(editor.state.selection.empty).toBe(true);
    live.set('Please fix the sidebar');
    live.set('Please fix the store');
    expect(model.getText()).toBe('Please fix the store');
    live.discard();
    expect(model.getText()).toBe('old draft\ntext');
  });

  it('starts over when the user selects all and deletes', () => {
    const editor = open('draft ');
    const live = model.openLiveText(() => {});
    live.set('fix the');
    editor.commands.selectAll();
    editor.commands.deleteSelection();
    expect(live.set('fix the side')).toBe(false);
    live.set('Please');
    live.set('Please fix it');
    live.set('Please fix it now');
    live.finish();
    expect(model.getText()).toBe('Please fix it now ');
  });

  it('stands apart from the words around it, while live and when finished', () => {
    const editor = open('Hello world');
    editor.commands.setTextSelection(7);
    const live = model.openLiveText(() => {});
    live.set('dear');
    live.set('dear old');
    expect(model.getText()).toBe('Hello dear old world');
    live.finish();
    expect(model.getText()).toBe('Hello dear old world');
  });

  it('puts no space before a mark that follows it', () => {
    const editor = open('Hello, world');
    editor.commands.setTextSelection(6);
    const live = model.openLiveText(() => {});
    live.set('there');
    live.finish();
    expect(model.getText()).toBe('Hello there, world');
  });

  it('can be brought back with undo after it was discarded', () => {
    const editor = open('keep this part');
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const live = model.openLiveText(() => {});
    live.set('that');
    live.set('that other');
    live.discard();
    editor.commands.undo();
    expect(model.getText()).toBe('keep that other part');
    editor.commands.undo();
    expect(model.getText()).toBe('keep this part');
  });

  it('undoes step by step when the user corrected it, back to the replaced selection', () => {
    const editor = open('Intro. Old part.');
    editor.commands.setTextSelection({ from: 8, to: 17 });
    const live = model.openLiveText(() => {});
    live.set('New');
    live.set('New pert');
    editor.commands.insertContentAt({ from: 13, to: 14 }, 'a');
    live.set('New pert here');
    live.set('here');
    live.finish();
    expect(model.getText()).toBe('Intro. New part here ');
    const seen = [];
    for (let i = 0; i < 3; i++) {
      editor.commands.undo();
      seen.push(model.getText());
    }
    expect(seen).toEqual(['Intro. New part', 'Intro. New pert', 'Intro. Old part.']);
  });

  it('does not join what the user typed just before or after into its undo step', () => {
    const editor = open();
    type(editor, 'Hi');
    const live = model.openLiveText(() => {});
    live.set('there');
    live.finish();
    type(editor, 'x');
    editor.commands.undo();
    expect(model.getText()).toBe('Hi there ');
    editor.commands.undo();
    expect(model.getText()).toBe('Hi');
  });

  it.each([
    ['clear', () => model.clear(), ''],
    ['setText', () => model.setText('restored'), 'restored'],
  ])('ends when the model replaces everything: %s', (_name, replace, left) => {
    open();
    const ended = vi.fn();
    const live = model.openLiveText(ended);
    live.set('sent words');
    replace();
    expect(ended).toHaveBeenCalledOnce();
    live.set('late words');
    live.finish();
    live.discard();
    expect(model.getText()).toBe(left);
    replace();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('ends when the draft is disposed', () => {
    open();
    const ended = vi.fn();
    const live = model.openLiveText(ended);
    live.set('words');
    model.dispose();
    expect(ended).toHaveBeenCalledOnce();
    expect(() => live.set('late')).not.toThrow();
  });

  it('does not call back for an end it was asked for', () => {
    open();
    const ended = vi.fn();
    const live = model.openLiveText(ended);
    live.set('words');
    live.finish();
    model.clear();
    expect(ended).not.toHaveBeenCalled();
  });
});
