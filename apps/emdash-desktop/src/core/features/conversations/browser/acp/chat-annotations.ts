import { makeAutoObservable } from 'mobx';

/** Who wrote the text an annotation quotes. */
export type AnnotationAuthor = 'user' | 'agent';

/** A comment the user drafted on a passage of the chat. */
export type ChatAnnotation = {
  id: string;
  /** The passage, as it was selected. */
  quote: string;
  author: AnnotationAuthor;
  comment: string;
};

/** Longest passage kept with an annotation; a longer selection is cut and marked. */
export const ANNOTATION_QUOTE_MAX = 2_000;

/** A selection as an annotation quotes it: trimmed, and cut when it is very long. */
export function normalizeQuote(selected: string): string {
  const text = selected.replace(/\r\n?/g, '\n').trim();
  return text.length > ANNOTATION_QUOTE_MAX ? `${text.slice(0, ANNOTATION_QUOTE_MAX)}…` : text;
}

function quoteBlock(quote: string): string {
  return quote
    .split('\n')
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n');
}

/**
 * The prompt that carries the drafted annotations: each passage as a quote, said whose it
 * is, with the user's comment under it, then whatever the user typed. An annotation without
 * a comment is still sent, as a bare quote, so a passage can simply be pointed at.
 */
export function formatAnnotatedPrompt(
  annotations: readonly ChatAnnotation[],
  message: string
): string {
  const typed = message.trim();
  if (annotations.length === 0) return message;
  const blocks = annotations.map((annotation) => {
    const lead = annotation.author === 'user' ? 'I wrote:' : 'You wrote:';
    const comment = annotation.comment.trim();
    return [lead, quoteBlock(annotation.quote), ...(comment ? ['', comment] : [])].join('\n');
  });
  return [...blocks, ...(typed ? [typed] : [])].join('\n\n');
}

/** The annotations drafted on one conversation, until they are sent. */
export class ChatAnnotationsStore {
  annotations: ChatAnnotation[] = [];

  constructor() {
    makeAutoObservable(this);
  }

  get count(): number {
    return this.annotations.length;
  }

  add(quote: string, author: AnnotationAuthor, comment: string): ChatAnnotation | null {
    const normalized = normalizeQuote(quote);
    if (normalized === '') return null;
    const annotation: ChatAnnotation = {
      id: crypto.randomUUID(),
      quote: normalized,
      author,
      comment,
    };
    this.annotations.push(annotation);
    return annotation;
  }

  setComment(id: string, comment: string): void {
    const annotation = this.annotations.find((entry) => entry.id === id);
    if (annotation) annotation.comment = comment;
  }

  remove(id: string): void {
    this.annotations = this.annotations.filter((entry) => entry.id !== id);
  }

  /** Empties the draft and returns what was in it, for sending. */
  take(): ChatAnnotation[] {
    const taken = this.annotations;
    this.annotations = [];
    return taken;
  }

  clear(): void {
    this.annotations = [];
  }
}

const stores = new Map<string, ChatAnnotationsStore>();

/** The annotation draft of a conversation; it lives as long as the window does. */
export function chatAnnotationsFor(conversationId: string): ChatAnnotationsStore {
  let store = stores.get(conversationId);
  if (!store) {
    store = new ChatAnnotationsStore();
    stores.set(conversationId, store);
  }
  return store;
}
