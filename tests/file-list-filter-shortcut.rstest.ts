/**
 * Diff file list filters: ⌥N unread / ⌥M commented (toggle actions).
 */
import { describe, expect, test } from '@rstest/core';
import {
  FILE_LIST_FILTER_SHORTCUT,
  resolveModalShortcutAction,
} from '../src/modal/lib/shortcut-policy';
import { describeShortcutAction } from '../src/modal/lib/shortcut-monitor';

describe('resolveModalShortcutAction — file list filters', () => {
  const base = {
    alt: true,
    mod: false,
    shift: false,
    ctrl: false,
    editableTarget: false,
    layoutMode: 'diff',
  };

  test('⌥N / ⌥M toggle the unread / commented filters on Diff (code-based, macOS dead keys)', () => {
    expect(resolveModalShortcutAction({ ...base, key: '˜', code: 'KeyN' })).toBe(
      FILE_LIST_FILTER_SHORTCUT.unread.action
    );
    expect(resolveModalShortcutAction({ ...base, key: 'µ', code: 'KeyM' })).toBe(
      FILE_LIST_FILTER_SHORTCUT.commented.action
    );
  });

  test('not on Conversation, not while typing, not with Shift', () => {
    expect(resolveModalShortcutAction({ ...base, key: 'n', code: 'KeyN', layoutMode: 'conversation' })).toBeNull();
    expect(resolveModalShortcutAction({ ...base, key: 'n', code: 'KeyN', editableTarget: true })).toBeNull();
    expect(resolveModalShortcutAction({ ...base, key: 'm', code: 'KeyM', shift: true })).not.toBe(
      FILE_LIST_FILTER_SHORTCUT.commented.action
    );
  });
});

describe('shortcut monitor toast', () => {
  test('labels and localized titles for both filters', () => {
    const en = describeShortcutAction('toggleFileUnreadOnly', true, 'en');
    expect(en.shortcut).toBe('⌥N');
    expect(en.title).toBe('Toggle unread files filter');
    expect(describeShortcutAction('toggleFileCommentedOnly', false, 'ko')).toEqual({
      shortcut: 'Alt+M',
      title: '댓글이 있는 파일 필터 전환',
    });
  });
});
