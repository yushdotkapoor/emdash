/** @vitest-environment jsdom */
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptEditorModel } from './prompt-editor-model';

let model: PromptEditorModel;

afterEach(() => model.dispose());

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
    expect(model.getText()).toBe('a oneb');
    editor.commands.insertContentAt(1, 'X');
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, 'Y');
    expect(live.set('one two')).toBe(true);
    expect(model.getText()).toBe('Xa one twobY');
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
    expect(model.getText()).toBe('keep that other  part');
    editor.commands.undo();
    expect(model.getText()).toBe('keep this part');
    editor.commands.redo();
    expect(model.getText()).toBe('keep that other  part');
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
