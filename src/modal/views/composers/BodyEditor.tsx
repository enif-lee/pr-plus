import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@common/Button';
import { MarkdownComposer } from '@common/MarkdownComposer';
import { ShortcutHint } from '@common/ShortcutHint';
import { ACTION_BUSY, isActionLoading } from '@lib/action-busy';
import { COMPOSER_CONTEXT_SHORTCUT } from '@lib/shortcut-policy';
import { useT } from '@lib/locale-context';
import { useBusyKey, useModalStore } from '../../store/modal-store';

/** Keep in-progress edits when host patches settle `value` after open. */
export function adoptIncomingBodyDraft(
  prevValue: string,
  draft: string,
  nextValue: string
): string {
  return draft === prevValue ? nextValue : draft;
}

/**
 * In-progress edits by `draftKey`, so an editor unmounted by virtual-list
 * scrolling comes back with the user's text. `base` is the body the draft
 * started from: once the saved body changes (successful save, remote edit)
 * the stale draft is ignored.
 */
const bodyDraftMemory = new Map<string, { base: string; draft: string }>();

function isStillEditing(st: any, key: string): boolean {
  return String(key).startsWith('body:')
    ? Boolean(st.editingBody)
    : Boolean(
        st.editingComment && `${st.editingComment.kind}:${st.editingComment.id}` === key
      );
}

/**
 * Editing can end (Esc, editing another comment) while the editor is scrolled
 * out of the virtual list and unmounted — drop those drafts as soon as the
 * store says so, not only on unmount.
 */
let draftMemoryWatch = false;
function watchDraftMemory() {
  if (draftMemoryWatch) return;
  draftMemoryWatch = true;
  useModalStore.subscribe((st: any) => {
    if (!bodyDraftMemory.size) return;
    for (const key of [...bodyDraftMemory.keys()]) {
      if (!isStillEditing(st, key)) bodyDraftMemory.delete(key);
    }
  });
}

export function BodyEditor({
  value,
  onSave,
  onCancel,
  actionBusy,
  onRegisterSave,
  onUploadFile,
  linkCtx,
  mentionCandidates = [],
  rows = 10,
  compact = false,
  placeholder = 'Write a description…',
  /** Stable id of the edited body (e.g. `issue:123`); keeps the draft across remounts. */
  draftKey = null,
}: any) {
  const t = useT();
  const busyKey = useBusyKey();
  const rootRef = useRef<HTMLDivElement | null>(null);
  if (draftKey) watchDraftMemory();
  const [draft, setDraftState] = useState<string>(() => {
    const saved = draftKey ? bodyDraftMemory.get(draftKey) : null;
    if (saved && saved.base === (value || '')) return saved.draft;
    if (draftKey) bodyDraftMemory.delete(draftKey);
    return value || '';
  });
  const setDraft = (next: string) => {
    setDraftState(next);
    if (draftKey) bodyDraftMemory.set(draftKey, { base: valueRef.current, draft: next });
  };
  const valueRef = useRef<string>(value || '');
  const submitKbd = `${COMPOSER_CONTEXT_SHORTCUT.submit.labelMac} · ${COMPOSER_CONTEXT_SHORTCUT.submitModEnter.labelMac}`;
  useEffect(() => {
    const next = value || '';
    const prev = valueRef.current;
    valueRef.current = next;
    setDraftState((d) => {
      const adopted = adoptIncomingBodyDraft(prev, d, next);
      if (draftKey && bodyDraftMemory.has(draftKey)) {
        bodyDraftMemory.set(draftKey, { base: next, draft: adopted });
      }
      return adopted;
    });
  }, [value]);
  // Unmounted while still editing (virtual list scrolled it away) → keep the
  // draft; editing ended (save / cancel / Esc) → drop it.
  useEffect(
    () => () => {
      if (!draftKey) return;
      if (!isStillEditing(useModalStore.getState(), draftKey)) {
        bodyDraftMemory.delete(draftKey);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  // Register current draft saver so global mod+Enter can save without leaving a review.
  useEffect(() => {
    if (typeof onRegisterSave !== 'function') return undefined;
    onRegisterSave(() => onSave?.(draft));
    return () => onRegisterSave(null);
  }, [draft, onSave, onRegisterSave]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ta = root.querySelector(
      '[data-prp-composer-input], textarea'
    ) as HTMLTextAreaElement | null;
    if (!ta) return;
    try {
      ta.focus({ preventScroll: true });
    } catch {
      ta.focus();
    }
    try {
      const len = String(ta.value || '').length;
      ta.setSelectionRange?.(len, len);
    } catch {
      /* ignore */
    }
  }, []);
  const save = () => onSave?.(draft);
  return (
    <div
      ref={rootRef}
      className={`prp-body-editor${compact ? ' prp-body-editor--compact' : ''}`}
      data-prp-composer-root="1"
      data-prp-composer-kind="body"
      data-prp-unsaved-draft={draft}
      data-prp-unsaved-saved={value || ''}
    >
      <MarkdownComposer
        value={draft}
        onChange={setDraft}
        placeholder={placeholder}
        forceOpen
        compact={compact}
        rows={rows}
        disabled={actionBusy}
        showTabs
        onUploadFile={onUploadFile}
        linkCtx={linkCtx}
        mentionCandidates={mentionCandidates}
        className="prp-body-editor__wysi"
        onSubmitRequest={save}
      />
      <div className="prp-composer__row">
        <span className="inline-flex prp-opt-hint-host">
          <ShortcutHint label={submitKbd} preferredPlacement="top" />
          <Button
            size="sm"
            variant="primary"
            disabled={actionBusy}
            loading={isActionLoading(busyKey, ACTION_BUSY.saveBody)}
            onClick={save}
            title={`${t('cta_save')} (${submitKbd})`}
            data-prp-composer-submit="1"
          >
            {isActionLoading(busyKey, ACTION_BUSY.saveBody)
              ? t('cta_submitting')
              : t('cta_save')}
          </Button>
        </span>
        <Button size="sm" disabled={actionBusy} onClick={onCancel}>
          {t('cta_cancel')}
        </Button>
      </div>
    </div>
  );
}

export default BodyEditor;
